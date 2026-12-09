import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Mock auth so route handlers run cleanly in Demo Mode without Next.js cookies() context
vi.mock("@/lib/auth", () => ({
  getAuthenticatedOAuthClient: vi.fn().mockResolvedValue(null),
  getAuthenticatedOAuthClientForUser: vi.fn().mockResolvedValue(null),
  getStoredGoogleSession: vi.fn().mockResolvedValue(null),
  getSessionUser: vi.fn().mockResolvedValue({
    id: "admin-1",
    name: "Admin",
    email: "admin@driveflow.app",
    role: "admin",
  }),
  requireAdmin: vi.fn().mockResolvedValue({
    id: "admin-1",
    name: "Admin",
    email: "admin@driveflow.app",
    role: "admin",
  }),
  getMasterDriveOwnerEmail: vi.fn().mockResolvedValue(""),
  getUserHistoryKey: vi.fn().mockReturnValue("admin@driveflow.app"),
}));

vi.mock("@/lib/ai-config", () => ({
  getResolvedAiConfig: vi.fn().mockResolvedValue({
    provider: "none",
    geminiApiKey: "",
    geminiModel: "gemini-3.5-flash-lite",
    openAiApiKey: "",
    openAiModel: "gpt-4o-mini",
    ollamaBaseUrl: "http://localhost:11434",
    ollamaModel: "qwen2.5:7b",
    ollamaEmbedModel: "nomic-embed-text",
  }),
}));

import { GET as listFiles, POST as createOrUpload } from "@/app/api/drive/files/route";
import { PATCH as updateFile, DELETE as deleteFile } from "@/app/api/drive/files/[id]/route";
import { POST as aiSearch } from "@/app/api/drive/ai-search/route";

describe("Drive API routes", () => {
  beforeEach(() => {
    globalThis.__demoDriveItems = undefined;
  });

  it("GET /api/drive/files returns demo items, breadcrumbs, and quota", async () => {
    const req = new NextRequest("http://localhost:3005/api/drive/files?view=my-drive&folderId=root");
    const res = await listFiles(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.mode).toBe("demo");
    expect(Array.isArray(data.items)).toBe(true);
    expect(data.items.length).toBeGreaterThan(0);
    expect(data.breadcrumbs[0].id).toBe("root");
    expect(data.quota.limit).toBeGreaterThan(0);
  });

  it("POST /api/drive/files validates empty folder name and creates folder", async () => {
    const badReq = new NextRequest("http://localhost:3005/api/drive/files", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "   " }),
    });
    const badRes = await createOrUpload(badReq);
    expect(badRes.status).toBe(400);

    const okReq = new NextRequest("http://localhost:3005/api/drive/files", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Sprint Tests", parentId: "root" }),
    });
    const okRes = await createOrUpload(okReq);
    expect(okRes.status).toBe(201);
    const created = await okRes.json();
    expect(created.item.name).toBe("Sprint Tests");
    expect(created.item.isFolder).toBe(true);
  });

  it("PATCH and DELETE /api/drive/files/[id] update and remove items", async () => {
    const createReq = new NextRequest("http://localhost:3005/api/drive/files", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Temp Folder" }),
    });
    const { item } = await (await createOrUpload(createReq)).json();

    const patchReq = new NextRequest(`http://localhost:3005/api/drive/files/${item.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Renamed Folder", starred: true }),
    });
    const patchRes = await updateFile(patchReq, { params: Promise.resolve({ id: item.id }) });
    expect(patchRes.status).toBe(200);
    const patched = await patchRes.json();
    expect(patched.item.name).toBe("Renamed Folder");
    expect(patched.item.starred).toBe(true);

    const delReq = new NextRequest(`http://localhost:3005/api/drive/files/${item.id}`, {
      method: "DELETE",
    });
    const delRes = await deleteFile(delReq, { params: Promise.resolve({ id: item.id }) });
    expect(delRes.status).toBe(200);

    // Deleting again returns 404
    const delAgain = await deleteFile(delReq, { params: Promise.resolve({ id: item.id }) });
    expect(delAgain.status).toBe(404);
  });

  it("POST /api/drive/ai-search returns 400 for empty query or unconfigured AI", async () => {
    const emptyReq = new NextRequest("http://localhost:3005/api/drive/ai-search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "   " }),
    });
    expect((await aiSearch(emptyReq)).status).toBe(400);

    const unconfiguredReq = new NextRequest("http://localhost:3005/api/drive/ai-search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "tìm file pdf" }),
    });
    const res = await aiSearch(unconfiguredReq);
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.code).toBe("AI_NOT_CONFIGURED");
  });
});
