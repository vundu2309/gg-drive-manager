import { Readable } from "stream";
import { google, drive_v3 } from "googleapis";
import {
  getAuthenticatedOAuthClient,
  getAuthenticatedOAuthClientForUser,
  getSessionUser,
  getUserHistoryKey,
} from "@/lib/auth";
import { demoStore, FOLDER_MIME_TYPE } from "@/lib/demo-store";
import { buildGifStoryboardJpeg } from "@/lib/gif-storyboard";
import type {
  BreadcrumbItem,
  DriveItem,
  DriveView,
  SortDirection,
  SortField,
  StorageQuota,
} from "@/types/drive";

const DRIVE_FIELDS =
  "id, name, mimeType, size, modifiedTime, createdTime, parents, starred, trashed, webViewLink, webContentLink, thumbnailLink, owners(displayName, emailAddress, photoLink), description";

const SEARCHABLE_FILES_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes on warm serverless instances
const MAX_SEARCHABLE_CACHE_ENTRIES = 50;
const searchableFilesCache = new Map<
  string,
  { files: DriveItem[]; expiresAt: number }
>();

function invalidateSearchableFilesCacheForUser(userEmail?: string) {
  if (!userEmail) {
    searchableFilesCache.clear();
    return;
  }
  searchableFilesCache.delete(`${userEmail}:false`);
  searchableFilesCache.delete(`${userEmail}:true`);
}

function mapGoogleFile(f: drive_v3.Schema$File): DriveItem {
  const mimeType = f.mimeType || "application/octet-stream";
  return {
    id: f.id || "",
    name: f.name || "Untitled",
    mimeType,
    isFolder: mimeType === FOLDER_MIME_TYPE,
    size: f.size ? Number(f.size) : 0,
    modifiedTime: f.modifiedTime || new Date().toISOString(),
    createdTime: f.createdTime || f.modifiedTime || new Date().toISOString(),
    parents: f.parents || ["root"],
    starred: Boolean(f.starred),
    trashed: Boolean(f.trashed),
    webViewLink: f.webViewLink || undefined,
    webContentLink: f.webContentLink || undefined,
    thumbnailLink: f.thumbnailLink || undefined,
    owners: f.owners?.map((o) => ({
      displayName: o.displayName || "Unknown",
      emailAddress: o.emailAddress || "",
      photoLink: o.photoLink || undefined,
    })),
    description: f.description || undefined,
  };
}

async function getDriveClient(userEmail?: string): Promise<drive_v3.Drive | null> {
  const auth = userEmail
    ? await getAuthenticatedOAuthClientForUser(userEmail)
    : await getAuthenticatedOAuthClient();
  if (!auth) return null;
  return google.drive({ version: "v3", auth });
}

async function getDriveClientWithToken(userEmail?: string): Promise<{
  drive: drive_v3.Drive;
  accessToken?: string;
} | null> {
  const auth = userEmail
    ? await getAuthenticatedOAuthClientForUser(userEmail)
    : await getAuthenticatedOAuthClient();
  if (!auth) return null;
  const accessToken =
    typeof auth.credentials.access_token === "string"
      ? auth.credentials.access_token
      : undefined;
  return { drive: google.drive({ version: "v3", auth }), accessToken };
}

function escapeDriveQuery(str: string): string {
  return str.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

function upscaleGoogleThumbnail(url: string): string {
  // Google Drive thumbnailLink defaults to =s220 (tiny); upgrade to =s1024 for sharp Vision OCR & detail recognition
  if (/=s\d+/.test(url)) return url.replace(/=s\d+/, "=s1024");
  if (/=w\d+-h\d+/.test(url)) return url.replace(/=w\d+-h\d+/, "=s1024");
  return url;
}

async function fetchThumbnailBytes(
  thumbnailLink: string,
  accessToken?: string
): Promise<{ buf: Buffer; contentType: string } | null> {
  const highRes = upscaleGoogleThumbnail(thumbnailLink);
  const urls = highRes !== thumbnailLink ? [highRes, thumbnailLink] : [thumbnailLink];
  for (const url of urls) {
    const attempts: Array<HeadersInit | undefined> = accessToken
      ? [undefined, { Authorization: `Bearer ${accessToken}` }]
      : [undefined];
    for (const headers of attempts) {
      try {
        const res = await fetch(url, {
          headers,
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) continue;
        const contentType = res.headers.get("content-type") || "image/jpeg";
        if (!contentType.toLowerCase().startsWith("image/")) continue;
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > 0 && buf.length <= 2_500_000) {
          return { buf, contentType };
        }
      } catch {
        // Try next attempt / fallback URL
      }
    }
  }
  return null;
}

async function resolveFreshThumbnailBytes(
  drive: drive_v3.Drive,
  item: DriveItem,
  accessToken?: string
): Promise<{ buf: Buffer; contentType: string } | null> {
  if (item.thumbnailLink) {
    const thumb = await fetchThumbnailBytes(item.thumbnailLink, accessToken);
    if (thumb) return thumb;
  }
  // Google Drive files.list occasionally omits or returns stale thumbnailLink; re-fetch on demand
  try {
    const meta = await drive.files.get({
      fileId: item.id,
      fields: "thumbnailLink",
      supportsAllDrives: true,
    });
    const freshLink = meta.data.thumbnailLink;
    if (freshLink && freshLink !== item.thumbnailLink) {
      return await fetchThumbnailBytes(freshLink, accessToken);
    }
  } catch {
    // Ignore metadata refresh errors
  }
  return null;
}

export const driveService = {
  async listFiles(options: {
    folderId?: string;
    view?: DriveView;
    query?: string;
    sortBy?: SortField;
    sortDir?: SortDirection;
  }): Promise<{
    items: DriveItem[];
    breadcrumbs: BreadcrumbItem[];
    quota: StorageQuota;
    mode: "google" | "demo";
  }> {
    const drive = await getDriveClient();
    const {
      folderId = "root",
      view = "my-drive",
      query = "",
      sortBy = "modifiedTime",
      sortDir = "desc",
    } = options;

    if (!drive) {
      return {
        items: demoStore.listFiles(options),
        breadcrumbs:
          view === "my-drive"
            ? demoStore.getBreadcrumbs(folderId)
            : [{ id: "root", name: "Drive của tôi" }],
        quota: demoStore.getQuota(),
        mode: "demo",
      };
    }

    const clauses: string[] = [];
    if (view === "trash") {
      clauses.push("trashed = true");
    } else {
      clauses.push("trashed = false");
      if (view === "starred") {
        clauses.push("starred = true");
      } else if (view === "recent") {
        clauses.push(`mimeType != '${FOLDER_MIME_TYPE}'`);
      } else if (!query.trim()) {
        clauses.push(`'${escapeDriveQuery(folderId)}' in parents`);
      }
    }

    if (query.trim()) {
      const escaped = escapeDriveQuery(query.trim());
      clauses.push(`(name contains '${escaped}' or fullText contains '${escaped}')`);
    }

    const orderPrefix = view === "my-drive" ? "folder," : "";
    const orderField =
      sortBy === "name"
        ? "name_natural"
        : sortBy === "size"
          ? "quotaBytesUsed"
          : "modifiedTime";
    const orderBy = `${orderPrefix}${orderField}${sortDir === "desc" ? " desc" : ""}`;

    const [filesRes, aboutRes, breadcrumbs] = await Promise.all([
      drive.files.list({
        q: clauses.join(" and "),
        fields: `files(${DRIVE_FIELDS})`,
        orderBy,
        pageSize: 200,
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
      }),
      drive.about.get({ fields: "storageQuota" }),
      view === "my-drive"
        ? this.getGoogleBreadcrumbs(drive, folderId)
        : Promise.resolve([{ id: "root", name: "Drive của tôi" }]),
    ]);

    const sq = aboutRes.data.storageQuota;
    const quota: StorageQuota = {
      limit: Number(sq?.limit || 15 * 1024 * 1024 * 1024),
      usage: Number(sq?.usage || 0),
      usageInDrive: Number(sq?.usageInDrive || 0),
      usageInDriveTrash: Number(sq?.usageInDriveTrash || 0),
    };

    return {
      items: (filesRes.data.files || []).map(mapGoogleFile),
      breadcrumbs,
      quota,
      mode: "google",
    };
  },

  async getGoogleBreadcrumbs(
    drive: drive_v3.Drive,
    folderId: string
  ): Promise<BreadcrumbItem[]> {
    const trail: BreadcrumbItem[] = [];
    let currentId: string | undefined = folderId;
    let depth = 0;

    while (currentId && currentId !== "root" && depth < 10) {
      depth++;
      try {
        const res: { data: drive_v3.Schema$File } = await drive.files.get({
          fileId: currentId,
          fields: "id, name, parents",
        });
        const data: drive_v3.Schema$File = res.data;
        if (!data.id) break;
        trail.unshift({ id: data.id, name: data.name || "Thư mục" });
        currentId = data.parents?.[0];
      } catch {
        break;
      }
    }

    trail.unshift({ id: "root", name: "Drive của tôi" });
    return trail;
  },

  async listAllFolders(): Promise<DriveItem[]> {
    const drive = await getDriveClient();
    if (!drive) return demoStore.listAllFolders();

    const res = await drive.files.list({
      q: `mimeType = '${FOLDER_MIME_TYPE}' and trashed = false`,
      fields: `files(${DRIVE_FIELDS})`,
      orderBy: "name_natural",
      pageSize: 100,
    });
    return (res.data.files || []).map(mapGoogleFile);
  },

  async getSearchableFiles(
    includeTrash = false,
    options?: { bypassCache?: boolean; userEmail?: string }
  ): Promise<DriveItem[]> {
    const drive = await getDriveClient(options?.userEmail);
    if (!drive) {
      if (options?.userEmail) return [];
      return demoStore.getAllFiles(includeTrash);
    }

    const sessionUser = options?.userEmail ? null : await getSessionUser();
    const userEmail =
      options?.userEmail || (sessionUser ? getUserHistoryKey(sessionUser) : undefined);
    const cacheKey = userEmail ? `${userEmail}:${includeTrash}` : null;

    if (cacheKey && !options?.bypassCache) {
      const cached = searchableFilesCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.files;
      }
    }

    const allFiles: DriveItem[] = [];
    let pageToken: string | undefined;
    const MAX_PAGES = 20; // Up to 20,000 files across the entire Drive (1,000/page)

    for (let page = 0; page < MAX_PAGES; page++) {
      const res: {
        data: {
          files?: drive_v3.Schema$File[];
          nextPageToken?: string | null;
        };
      } = await drive.files.list({
        q: includeTrash ? undefined : "trashed = false",
        fields: `nextPageToken, files(${DRIVE_FIELDS})`,
        orderBy: "modifiedTime desc",
        pageSize: 1000,
        pageToken,
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
      });

      const batch = (res.data.files || []).map(mapGoogleFile);
      allFiles.push(...batch);
      pageToken = res.data.nextPageToken || undefined;
      if (!pageToken) break;
    }

    if (cacheKey) {
      if (searchableFilesCache.size >= MAX_SEARCHABLE_CACHE_ENTRIES) {
        const oldestKey = searchableFilesCache.keys().next().value;
        if (oldestKey) searchableFilesCache.delete(oldestKey);
      }
      searchableFilesCache.set(cacheKey, {
        files: allFiles,
        expiresAt: Date.now() + SEARCHABLE_FILES_CACHE_TTL_MS,
      });
    }

    return allFiles;
  },

  async createFolder(name: string, parentId = "root"): Promise<DriveItem> {
    const drive = await getDriveClient();
    if (!drive) return demoStore.createFolder(name, parentId);

    const res = await drive.files.create({
      requestBody: {
        name: name.trim() || "Thư mục mới",
        mimeType: FOLDER_MIME_TYPE,
        parents: parentId ? [parentId] : undefined,
      },
      fields: DRIVE_FIELDS,
    });
    const sessionUser = await getSessionUser();
    invalidateSearchableFilesCacheForUser(
      sessionUser ? getUserHistoryKey(sessionUser) : undefined
    );
    return mapGoogleFile(res.data);
  },

  async uploadFile(file: File, parentId = "root"): Promise<DriveItem> {
    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    return this.uploadBuffer({
      buffer,
      name: file.name,
      mimeType: file.type || "application/octet-stream",
      parentId,
    });
  },

  async uploadBuffer(params: {
    buffer: Buffer;
    name: string;
    mimeType: string;
    parentId?: string;
  }): Promise<DriveItem> {
    const drive = await getDriveClient();
    const { buffer, name, parentId = "root" } = params;
    const lowerName = name.toLowerCase();
    const mimeType =
      (!params.mimeType || params.mimeType === "application/octet-stream") &&
      lowerName.endsWith(".gif")
        ? "image/gif"
        : params.mimeType || "application/octet-stream";

    if (!drive) {
      let previewContent: string | undefined;
      if (mimeType.startsWith("text/") || mimeType === "application/json") {
        previewContent = buffer.toString("utf-8").slice(0, 12000);
      } else if (mimeType.startsWith("image/") && buffer.length <= 5_000_000) {
        previewContent = `data:${mimeType};base64,${buffer.toString("base64")}`;
      }
      return demoStore.uploadFile({
        name,
        mimeType: mimeType || "application/octet-stream",
        size: buffer.length,
        parentId,
        previewContent,
      });
    }

    const res = await drive.files.create({
      requestBody: {
        name,
        parents: parentId ? [parentId] : undefined,
      },
      media: {
        mimeType: mimeType || "application/octet-stream",
        body: Readable.from(buffer),
      },
      fields: DRIVE_FIELDS,
    });
    const sessionUser = await getSessionUser();
    invalidateSearchableFilesCacheForUser(
      sessionUser ? getUserHistoryKey(sessionUser) : undefined
    );
    return mapGoogleFile(res.data);
  },

  async updateFile(
    id: string,
    patch: {
      name?: string;
      starred?: boolean;
      trashed?: boolean;
      targetFolderId?: string;
    }
  ): Promise<DriveItem | null> {
    const drive = await getDriveClient();
    if (!drive) return demoStore.updateFile(id, patch);

    let addParents: string | undefined;
    let removeParents: string | undefined;

    if (patch.targetFolderId) {
      const current = await drive.files.get({
        fileId: id,
        fields: "parents",
      });
      removeParents = current.data.parents?.join(",") || undefined;
      addParents = patch.targetFolderId;
    }

    const requestBody: drive_v3.Schema$File = {};
    if (typeof patch.name === "string" && patch.name.trim()) {
      requestBody.name = patch.name.trim();
    }
    if (typeof patch.starred === "boolean") {
      requestBody.starred = patch.starred;
    }
    if (typeof patch.trashed === "boolean") {
      requestBody.trashed = patch.trashed;
    }

    const res = await drive.files.update({
      fileId: id,
      addParents,
      removeParents,
      requestBody,
      fields: DRIVE_FIELDS,
    });
    const sessionUser = await getSessionUser();
    invalidateSearchableFilesCacheForUser(
      sessionUser ? getUserHistoryKey(sessionUser) : undefined
    );
    return mapGoogleFile(res.data);
  },

  async deletePermanently(id: string): Promise<boolean> {
    const drive = await getDriveClient();
    if (!drive) return demoStore.deletePermanently(id);

    await drive.files.delete({ fileId: id });
    const sessionUser = await getSessionUser();
    invalidateSearchableFilesCacheForUser(
      sessionUser ? getUserHistoryKey(sessionUser) : undefined
    );
    return true;
  },

  async readFileContentForAi(
    item: DriveItem,
    options?: { userEmail?: string; maxChars?: number }
  ): Promise<string | null> {
    if (item.isFolder) return null;
    const maxChars = options?.maxChars ?? 12000;
    if (item.previewContent && !item.previewContent.startsWith("data:")) {
      return item.previewContent.slice(0, maxChars);
    }

    const drive = await getDriveClient(options?.userEmail);
    if (!drive) return null;

    const mime = item.mimeType.toLowerCase();
    const isTextLike =
      mime.startsWith("text/") ||
      mime.includes("json") ||
      mime.includes("javascript") ||
      mime.includes("xml") ||
      /\.(txt|md|js|ts|tsx|jsx|json|css|html|py|java|go|rs|sql|yaml|yml|csv|env|sh)$/i.test(
        item.name
      );

    try {
      if (mime === "application/vnd.google-apps.document") {
        const res = await drive.files.export(
          { fileId: item.id, mimeType: "text/plain" },
          { responseType: "arraybuffer" }
        );
        return Buffer.from(res.data as ArrayBuffer)
          .toString("utf-8")
          .replace(/\u0000/g, "")
          .slice(0, maxChars);
      }

      if (mime === "application/vnd.google-apps.spreadsheet") {
        const res = await drive.files.export(
          { fileId: item.id, mimeType: "text/csv" },
          { responseType: "arraybuffer" }
        );
        return Buffer.from(res.data as ArrayBuffer)
          .toString("utf-8")
          .replace(/\u0000/g, "")
          .slice(0, maxChars);
      }

      if (isTextLike && item.size > 0 && item.size <= 1_000_000) {
        const res = await drive.files.get(
          { fileId: item.id, alt: "media" },
          { responseType: "arraybuffer" }
        );
        return Buffer.from(res.data as ArrayBuffer)
          .toString("utf-8")
          .replace(/\u0000/g, "")
          .slice(0, maxChars);
      }
    } catch {
      return null;
    }

    return null;
  },

  async readMediaForAi(
    item: DriveItem,
    options?: { preferVideoThumbnail?: boolean; userEmail?: string }
  ): Promise<{
    mimeType: string;
    base64: string;
    kind: "image" | "gif-storyboard" | "video" | "video-thumbnail" | "pdf";
  } | null> {
    if (item.isFolder) return null;
    const mime = item.mimeType.toLowerCase();

    // 1. Images (except SVG)
    if (mime.startsWith("image/") && mime !== "image/svg+xml") {
      if (item.previewContent?.startsWith("data:image/")) {
        const match = item.previewContent.match(
          /^data:(image\/[^;]+);base64,(.+)$/
        );
        if (match) {
          if (match[1].toLowerCase() === "image/gif") {
            const storyboard = await buildGifStoryboardJpeg(
              Buffer.from(match[2], "base64")
            );
            if (storyboard) {
              return {
                mimeType: storyboard.mimeType,
                base64: storyboard.base64,
                kind: storyboard.isStoryboard ? "gif-storyboard" : "image",
              };
            }
          }
          return { mimeType: match[1], base64: match[2], kind: "image" };
        }
      }

      const ctx = await getDriveClientWithToken(options?.userEmail);
      if (!ctx) return null;
      const { drive, accessToken } = ctx;

      try {
        // For animated GIFs (<= 15 MB), extract 4 evenly-spaced frames (start/middle/end)
        // into a single 2x2 JPEG storyboard so Vision models see the full animation progression!
        if (mime === "image/gif") {
          if (item.size > 0 && item.size <= 15_000_000) {
            const res = await drive.files.get(
              { fileId: item.id, alt: "media" },
              { responseType: "arraybuffer" }
            );
            const buf = Buffer.from(res.data as ArrayBuffer);
            if (buf.length > 0 && buf.length <= 15_000_000) {
              const storyboard = await buildGifStoryboardJpeg(buf);
              if (storyboard) {
                return {
                  mimeType: storyboard.mimeType,
                  base64: storyboard.base64,
                  kind: storyboard.isStoryboard ? "gif-storyboard" : "image",
                };
              }
            }
          }
          // Fallback to Google Drive static thumbnail if GIF > 15 MB or decode failed
          const thumb = await resolveFreshThumbnailBytes(drive, item, accessToken);
          if (thumb) {
            return {
              mimeType: thumb.contentType,
              base64: thumb.buf.toString("base64"),
              kind: "image",
            };
          }
          return null;
        }

        // Prefer original crisp image (<= 3 MB) so Vision models see accurate fine-grained details
        // instead of Google Drive's low-resolution (~220px) thumbnail
        if (item.size > 0 && item.size <= 3_000_000) {
          const res = await drive.files.get(
            { fileId: item.id, alt: "media" },
            { responseType: "arraybuffer" }
          );
          const buf = Buffer.from(res.data as ArrayBuffer);
          if (buf.length > 0 && buf.length <= 3_000_000) {
            return {
              mimeType: item.mimeType,
              base64: buf.toString("base64"),
              kind: "image",
            };
          }
        }

        const thumb = await resolveFreshThumbnailBytes(drive, item, accessToken);
        if (thumb) {
          return {
            mimeType: thumb.contentType,
            base64: thumb.buf.toString("base64"),
            kind: "image",
          };
        }
      } catch {
        return null;
      }
      return null;
    }

    // 2. Videos: <= 15 MB send full video to Gemini; > 15 MB send thumbnail
    if (mime.startsWith("video/")) {
      const ctx = await getDriveClientWithToken(options?.userEmail);
      if (!ctx) return null;
      const { drive, accessToken } = ctx;

      const MAX_INLINE_VIDEO_BYTES = 15 * 1024 * 1024;
      try {
        if (
          !options?.preferVideoThumbnail &&
          item.size > 0 &&
          item.size <= MAX_INLINE_VIDEO_BYTES
        ) {
          const res = await drive.files.get(
            { fileId: item.id, alt: "media" },
            { responseType: "arraybuffer" }
          );
          const buf = Buffer.from(res.data as ArrayBuffer);
          if (buf.length > 0 && buf.length <= MAX_INLINE_VIDEO_BYTES) {
            return {
              mimeType: item.mimeType || "video/mp4",
              base64: buf.toString("base64"),
              kind: "video",
            };
          }
        }

        // Video thumbnail fallback (or preferred for Voyage Multimodal / Ollama / OpenAI)
        const thumb = await resolveFreshThumbnailBytes(drive, item, accessToken);
        if (thumb) {
          return {
            mimeType: thumb.contentType,
            base64: thumb.buf.toString("base64"),
            kind: "video-thumbnail",
          };
        }
        console.warn(
          `[readMediaForAi] No thumbnail available for video "${item.name}" (${item.id}), hasListThumb=${Boolean(item.thumbnailLink)}`
        );
      } catch {
        return null;
      }
      return null;
    }

    // 3. PDFs <= 10 MB (Gemini reads native PDF directly)
    if (mime === "application/pdf") {
      const drive = await getDriveClient();
      if (!drive) return null;

      const MAX_INLINE_PDF_BYTES = 10 * 1024 * 1024;
      try {
        if (item.size > 0 && item.size <= MAX_INLINE_PDF_BYTES) {
          const res = await drive.files.get(
            { fileId: item.id, alt: "media" },
            { responseType: "arraybuffer" }
          );
          const buf = Buffer.from(res.data as ArrayBuffer);
          if (buf.length > 0 && buf.length <= MAX_INLINE_PDF_BYTES) {
            return {
              mimeType: "application/pdf",
              base64: buf.toString("base64"),
              kind: "pdf",
            };
          }
        }
      } catch {
        return null;
      }
    }

    return null;
  },

  async downloadFile(id: string): Promise<{
    buffer: Buffer;
    filename: string;
    mimeType: string;
  } | null> {
    const drive = await getDriveClient();

    if (!drive) {
      const item = demoStore.getById(id);
      if (!item || item.isFolder) return null;

      if (item.previewContent?.startsWith("data:")) {
        const commaIdx = item.previewContent.indexOf(",");
        const header = item.previewContent.slice(0, commaIdx);
        const body = item.previewContent.slice(commaIdx + 1);
        const buffer = header.includes(";base64")
          ? Buffer.from(body, "base64")
          : Buffer.from(decodeURIComponent(body), "utf-8");
        return { buffer, filename: item.name, mimeType: item.mimeType };
      }

      const content =
        item.previewContent ||
        `Demo file: ${item.name}\nMô tả: ${item.description || "Không có mô tả"}\nDung lượng giả lập: ${item.size} bytes`;
      return {
        buffer: Buffer.from(content, "utf-8"),
        filename: item.name,
        mimeType: item.mimeType.startsWith("text/")
          ? item.mimeType
          : "text/plain; charset=utf-8",
      };
    }

    const meta = await drive.files.get({
      fileId: id,
      fields: "name, mimeType",
    });
    const name = meta.data.name || "download";
    const mimeType = meta.data.mimeType || "application/octet-stream";

    // Handle Google Workspace native docs via export
    if (mimeType.startsWith("application/vnd.google-apps.")) {
      let exportMime = "application/pdf";
      let ext = ".pdf";
      if (mimeType.includes("spreadsheet")) {
        exportMime =
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
        ext = ".xlsx";
      } else if (mimeType.includes("presentation")) {
        exportMime =
          "application/vnd.openxmlformats-officedocument.presentationml.presentation";
        ext = ".pptx";
      }
      const res = await drive.files.export(
        { fileId: id, mimeType: exportMime },
        { responseType: "arraybuffer" }
      );
      return {
        buffer: Buffer.from(res.data as ArrayBuffer),
        filename: name.endsWith(ext) ? name : `${name}${ext}`,
        mimeType: exportMime,
      };
    }

    const res = await drive.files.get(
      { fileId: id, alt: "media" },
      { responseType: "arraybuffer" }
    );
    return {
      buffer: Buffer.from(res.data as ArrayBuffer),
      filename: name,
      mimeType,
    };
  },
};
