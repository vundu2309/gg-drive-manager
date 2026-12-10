import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const adminUser = {
  id: "admin-1",
  name: "Admin",
  email: "admin@driveflow.app",
  role: "admin" as const,
};

const requireUserMock = vi.fn().mockResolvedValue({
  ok: true,
  user: adminUser,
});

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
  requireUser: (...args: unknown[]) => requireUserMock(...args),
  requireAdmin: vi.fn().mockResolvedValue({
    id: "admin-1",
    name: "Admin",
    email: "admin@driveflow.app",
    role: "admin",
  }),
  getUserHistoryKey: vi.fn((u: { email?: string }) => u?.email || "admin@driveflow.app"),
}));

const getResolvedAiConfigMock = vi.fn().mockResolvedValue({
  provider: "none",
  geminiApiKey: "",
  geminiModel: "gemini-3.5-flash-lite",
  openAiApiKey: "",
  openAiModel: "gpt-4o-mini",
  ollamaBaseUrl: "http://localhost:11434",
  ollamaModel: "qwen2.5:7b",
  ollamaEmbedModel: "nomic-embed-text",
});

vi.mock("@/lib/ai-config", () => ({
  getResolvedAiConfig: (...args: unknown[]) => getResolvedAiConfigMock(...args),
}));

import { GET as listFiles, POST as createOrUpload } from "@/app/api/drive/files/route";
import { PATCH as updateFile, DELETE as deleteFile } from "@/app/api/drive/files/[id]/route";
import { POST as aiSearch } from "@/app/api/drive/ai-search/route";
import { POST as aiChat } from "@/app/api/ai/chat/route";
import { POST as syncIndex } from "@/app/api/ai/sync-index/route";

describe("Drive API routes", () => {
  beforeEach(() => {
    globalThis.__demoDriveItems = undefined;
    requireUserMock.mockResolvedValue({ ok: true, user: adminUser });
    getResolvedAiConfigMock.mockResolvedValue({
      provider: "none",
      geminiApiKey: "",
      geminiModel: "gemini-3.5-flash-lite",
      openAiApiKey: "",
      openAiModel: "gpt-4o-mini",
      ollamaBaseUrl: "http://localhost:11434",
      ollamaModel: "qwen2.5:7b",
      ollamaEmbedModel: "nomic-embed-text",
    });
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

  it("enforces authentication (401) and RBAC (403) on AI routes and allows valid authenticated users (200)", async () => {
    // 1. Unauthenticated -> 401 on ai-search, chat, sync-index
    requireUserMock.mockResolvedValue({
      ok: false,
      status: 401,
      error: "Vui lòng đăng nhập.",
    });

    const unauthSearch = await aiSearch(
      new NextRequest("http://localhost:3005/api/drive/ai-search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: "tìm file pdf" }),
      })
    );
    expect(unauthSearch.status).toBe(401);
    expect(await unauthSearch.json()).toEqual({ error: "Vui lòng đăng nhập." });

    const unauthChat = await aiChat(
      new NextRequest("http://localhost:3005/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [{ id: "1", role: "user", parts: [{ type: "text", text: "hi" }] }],
        }),
      })
    );
    expect(unauthChat.status).toBe(401);
    expect(await unauthChat.json()).toEqual({ error: "Vui lòng đăng nhập." });

    const unauthSync = await syncIndex(
      new NextRequest("http://localhost:3005/api/ai/sync-index", {
        method: "POST",
      })
    );
    expect(unauthSync.status).toBe(401);

    // 2. Disabled user -> 403 on sync-index
    requireUserMock.mockResolvedValue({
      ok: false,
      status: 403,
      error: "Tài khoản của bạn đã bị khóa.",
    });

    const disabledSync = await syncIndex(
      new NextRequest("http://localhost:3005/api/ai/sync-index", {
        method: "POST",
      })
    );
    expect(disabledSync.status).toBe(403);

    // 3. Active member manages their own personal Drive -> 400 on sync-index if personal Drive not connected yet, 200 on ai-search
    requireUserMock.mockResolvedValue({
      ok: true,
      user: {
        id: "member-1",
        name: "Member",
        email: "member@driveflow.app",
        role: "member",
      },
    });

    const memberSync = await syncIndex(
      new NextRequest("http://localhost:3005/api/ai/sync-index", {
        method: "POST",
      })
    );
    expect(memberSync.status).toBe(400);

    getResolvedAiConfigMock.mockResolvedValue({
      provider: "gemini",
      geminiApiKey: "test-key",
      geminiModel: "gemini-2.0-flash",
      openAiApiKey: "",
      openAiBaseUrl: "https://api.openai.com/v1",
      openAiModel: "gpt-4o-mini",
      voyageApiKey: "",
      voyageEmbedModel: "voyage-multimodal-3.5",
      voyageRerankModel: "rerank-3",
      useVoyageRerank: false,
      ollamaBaseUrl: "http://localhost:11434",
      ollamaModel: "qwen2.5:7b",
      ollamaEmbedModel: "nomic-embed-text",
    });

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("batchEmbedContents")) {
        return new Response("embed unavailable", { status: 500 });
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      answer: "Đã tìm thấy tài liệu phù hợp.",
                      interpretedIntent: "Tìm tệp PDF",
                      explanation: "Khớp từ khóa.",
                      matches: [],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      );
    });

    try {
      const okSearch = await aiSearch(
        new NextRequest("http://localhost:3005/api/drive/ai-search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: "tìm file pdf" }),
        })
      );
      expect(okSearch.status).toBe(200);
      const okData = await okSearch.json();
      expect(okData.answer).toContain("Đã tìm thấy");
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
