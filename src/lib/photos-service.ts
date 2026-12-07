import { getAuthenticatedOAuthClient } from "@/lib/auth";
import type { PhotoPickerSession, PickedPhotoItem } from "@/types/drive";

const PICKER_API_BASE = "https://photospicker.googleapis.com/v1";

export class PhotosScopeError extends Error {
  code = "PHOTOS_SCOPE_MISSING";
  constructor(message: string) {
    super(message);
  }
}

export function isAllowedGooglePhotosUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return false;
    return (
      parsed.hostname.endsWith(".googleusercontent.com") ||
      parsed.hostname === "lh3.googleusercontent.com"
    );
  } catch {
    return false;
  }
}

async function getAccessToken(): Promise<string | null> {
  const client = await getAuthenticatedOAuthClient();
  if (!client) return null;
  const tokenRes = await client.getAccessToken();
  return tokenRes.token || null;
}

function parsePollIntervalMs(pollInterval?: string): number {
  if (!pollInterval) return 3000;
  const seconds = parseFloat(pollInterval.replace(/s$/i, ""));
  if (Number.isNaN(seconds) || seconds < 1) return 3000;
  return Math.min(10000, Math.round(seconds * 1000));
}

export const photosService = {
  async createSession(): Promise<PhotoPickerSession> {
    const token = await getAccessToken();
    if (!token) {
      throw new Error("Bạn cần đăng nhập Google Account trước khi dùng Google Photos Picker.");
    }

    const res = await fetch(`${PICKER_API_BASE}/sessions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });

    if (res.status === 401 || res.status === 403) {
      const errData = await res.json().catch(() => ({}));
      const msg: string = errData?.error?.message || "";
      if (
        msg.toLowerCase().includes("insufficient") ||
        msg.toLowerCase().includes("scope") ||
        msg.toLowerCase().includes("permission")
      ) {
        throw new PhotosScopeError(
          "Tài khoản chưa cấp quyền Google Photos Picker (hoặc chưa bật Photos Picker API trong Google Cloud Console). Hãy bật Photos Picker API và đăng nhập lại Google."
        );
      }
      throw new PhotosScopeError(
        msg ||
          "Không có quyền gọi Google Photos Picker API. Hãy bật Google Photos Picker API trong Google Cloud Console và đăng nhập lại."
      );
    }

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(
        errData?.error?.message || `Không thể tạo phiên Google Photos Picker (${res.status}).`
      );
    }

    const data = (await res.json()) as {
      id: string;
      pickerUri: string;
      mediaItemsSet?: boolean;
      pollingConfig?: { pollInterval?: string };
    };

    return {
      id: data.id,
      pickerUri: data.pickerUri,
      mediaItemsSet: Boolean(data.mediaItemsSet),
      pollIntervalMs: parsePollIntervalMs(data.pollingConfig?.pollInterval),
    };
  },

  async getSession(sessionId: string): Promise<PhotoPickerSession> {
    const token = await getAccessToken();
    if (!token) throw new Error("Chưa đăng nhập Google.");

    const res = await fetch(
      `${PICKER_API_BASE}/sessions/${encodeURIComponent(sessionId)}`,
      {
        headers: { Authorization: `Bearer ${token}` },
      }
    );

    if (!res.ok) {
      throw new Error(`Không thể kiểm tra trạng thái phiên (${res.status}).`);
    }

    const data = (await res.json()) as {
      id: string;
      pickerUri: string;
      mediaItemsSet?: boolean;
      pollingConfig?: { pollInterval?: string };
    };

    return {
      id: data.id,
      pickerUri: data.pickerUri,
      mediaItemsSet: Boolean(data.mediaItemsSet),
      pollIntervalMs: parsePollIntervalMs(data.pollingConfig?.pollInterval),
    };
  },

  async listPickedItems(sessionId: string): Promise<PickedPhotoItem[]> {
    const token = await getAccessToken();
    if (!token) throw new Error("Chưa đăng nhập Google.");

    const all: PickedPhotoItem[] = [];
    let pageToken: string | undefined;

    for (let page = 0; page < 5; page++) {
      const params = new URLSearchParams({
        sessionId,
        pageSize: "100",
      });
      if (pageToken) params.set("pageToken", pageToken);

      const res = await fetch(`${PICKER_API_BASE}/mediaItems?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      if (!res.ok) {
        throw new Error(`Không thể lấy danh sách ảnh đã chọn (${res.status}).`);
      }

      const data = (await res.json()) as {
        mediaItems?: Array<{
          id: string;
          createTime?: string;
          type?: "PHOTO" | "VIDEO";
          mediaFile?: {
            baseUrl: string;
            mimeType?: string;
            filename?: string;
            mediaFileMetadata?: {
              width?: number;
              height?: number;
            };
          };
        }>;
        nextPageToken?: string;
      };

      for (const item of data.mediaItems || []) {
        if (!item.mediaFile?.baseUrl) continue;
        all.push({
          id: item.id,
          filename: item.mediaFile.filename || `photo-${item.id}.jpg`,
          mimeType: item.mediaFile.mimeType || "image/jpeg",
          type: item.type === "VIDEO" ? "VIDEO" : "PHOTO",
          createTime: item.createTime || new Date().toISOString(),
          baseUrl: item.mediaFile.baseUrl,
          width: item.mediaFile.mediaFileMetadata?.width,
          height: item.mediaFile.mediaFileMetadata?.height,
        });
      }

      pageToken = data.nextPageToken;
      if (!pageToken) break;
    }

    return all;
  },

  async fetchMediaBytes(
    baseUrl: string,
    variant: "thumb" | "full" | "video"
  ): Promise<{ buffer: Buffer; contentType: string }> {
    if (!isAllowedGooglePhotosUrl(baseUrl)) {
      throw new Error("URL hình ảnh không hợp lệ.");
    }
    const token = await getAccessToken();
    if (!token) throw new Error("Chưa đăng nhập Google.");

    const suffix =
      variant === "thumb"
        ? "=w480-h480-c"
        : variant === "video"
          ? "=dv"
          : "=d";
    const targetUrl = `${baseUrl}${suffix}`;

    const res = await fetch(targetUrl, {
      headers: { Authorization: `Bearer ${token}` },
    });

    if (!res.ok) {
      throw new Error(`Không thể tải dữ liệu ảnh từ Google Photos (${res.status}).`);
    }

    const arrayBuffer = await res.arrayBuffer();
    return {
      buffer: Buffer.from(arrayBuffer),
      contentType: res.headers.get("content-type") || "image/jpeg",
    };
  },
};
