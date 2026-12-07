import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  isAllowedGooglePhotosUrl,
  photosService,
  PhotosScopeError,
} from "@/lib/photos-service";
import * as auth from "@/lib/auth";

describe("isAllowedGooglePhotosUrl", () => {
  it("allows only HTTPS googleusercontent.com URLs", () => {
    expect(
      isAllowedGooglePhotosUrl("https://lh3.googleusercontent.com/lr/abc123")
    ).toBe(true);
    expect(
      isAllowedGooglePhotosUrl("https://video-downloads.googleusercontent.com/xyz")
    ).toBe(true);
    expect(
      isAllowedGooglePhotosUrl("http://lh3.googleusercontent.com/lr/abc123")
    ).toBe(false);
    expect(isAllowedGooglePhotosUrl("https://evil.com/lh3.googleusercontent.com")).toBe(
      false
    );
    expect(isAllowedGooglePhotosUrl("not-a-url")).toBe(false);
  });
});

describe("photosService", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("throws PhotosScopeError when Google returns 403 insufficient scope", async () => {
    vi.spyOn(auth, "getAuthenticatedOAuthClient").mockResolvedValue({
      getAccessToken: async () => ({ token: "mock-token" }),
    } as never);

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          error: { message: "Request had insufficient authentication scopes." },
        }),
        { status: 403 }
      )
    );

    await expect(photosService.createSession()).rejects.toBeInstanceOf(
      PhotosScopeError
    );
  });

  it("creates picker session and parses picked media items", async () => {
    vi.spyOn(auth, "getAuthenticatedOAuthClient").mockResolvedValue({
      getAccessToken: async () => ({ token: "mock-token" }),
    } as never);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/sessions")) {
        return new Response(
          JSON.stringify({
            id: "sess-1",
            pickerUri: "https://photos.google.com/picker/sess-1",
            mediaItemsSet: false,
            pollingConfig: { pollInterval: "4s" },
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          mediaItems: [
            {
              id: "m-1",
              type: "PHOTO",
              createTime: "2026-12-01T10:00:00Z",
              mediaFile: {
                baseUrl: "https://lh3.googleusercontent.com/lr/img1",
                filename: "beach.jpg",
                mimeType: "image/jpeg",
                mediaFileMetadata: { width: 1920, height: 1080 },
              },
            },
          ],
        }),
        { status: 200 }
      );
    });

    const session = await photosService.createSession();
    expect(session.id).toBe("sess-1");
    expect(session.pollIntervalMs).toBe(4000);

    const items = await photosService.listPickedItems("sess-1");
    expect(items).toHaveLength(1);
    expect(items[0].filename).toBe("beach.jpg");
    expect(items[0].width).toBe(1920);
  });
});
