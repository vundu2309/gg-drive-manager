import { beforeEach, describe, expect, it } from "vitest";
import { demoStore } from "@/lib/demo-store";

describe("demoStore", () => {
  beforeEach(() => {
    globalThis.__demoDriveItems = undefined;
  });

  it("lists root folders before files in my-drive view", () => {
    const items = demoStore.listFiles({ view: "my-drive", folderId: "root" });
    expect(items.length).toBeGreaterThan(0);

    const firstFileIndex = items.findIndex((i) => !i.isFolder);
    const lastFolderIndex = items.map((i) => i.isFolder).lastIndexOf(true);
    expect(lastFolderIndex).toBeLessThan(firstFileIndex);
    expect(items.every((i) => !i.trashed)).toBe(true);
  });

  it("filters starred, recent, and trash views accurately", () => {
    const starred = demoStore.listFiles({ view: "starred" });
    expect(starred.length).toBeGreaterThan(0);
    expect(starred.every((i) => i.starred && !i.trashed)).toBe(true);

    const trash = demoStore.listFiles({ view: "trash" });
    expect(trash.length).toBeGreaterThan(0);
    expect(trash.every((i) => i.trashed)).toBe(true);

    const recent = demoStore.listFiles({ view: "recent" });
    expect(recent.every((i) => !i.isFolder && !i.trashed)).toBe(true);
  });

  it("supports full CRUD lifecycle: create folder, upload, rename, move, star, trash, restore, delete", () => {
    const folder = demoStore.createFolder("Test Folder", "root");
    expect(folder.isFolder).toBe(true);
    expect(demoStore.getBreadcrumbs(folder.id)).toEqual([
      { id: "root", name: "Drive của tôi" },
      { id: folder.id, name: "Test Folder" },
    ]);

    const uploaded = demoStore.uploadFile({
      name: "hello.txt",
      mimeType: "text/plain",
      size: 42,
      parentId: folder.id,
      previewContent: "Hello world",
    });
    expect(uploaded.parents).toEqual([folder.id]);

    // Rename & Star
    const renamed = demoStore.updateFile(uploaded.id, {
      name: "renamed.txt",
      starred: true,
    });
    expect(renamed?.name).toBe("renamed.txt");
    expect(renamed?.starred).toBe(true);

    // Move back to root
    const moved = demoStore.updateFile(uploaded.id, { targetFolderId: "root" });
    expect(moved?.parents).toEqual(["root"]);

    // Prevent moving a folder into itself
    const selfMove = demoStore.updateFile(folder.id, {
      targetFolderId: folder.id,
    });
    expect(selfMove?.parents).toEqual(["root"]);

    // Trash & Restore
    demoStore.updateFile(uploaded.id, { trashed: true });
    expect(demoStore.listFiles({ view: "trash" }).some((i) => i.id === uploaded.id)).toBe(true);

    demoStore.updateFile(uploaded.id, { trashed: false });
    expect(demoStore.listFiles({ view: "trash" }).some((i) => i.id === uploaded.id)).toBe(false);

    // Permanent delete
    expect(demoStore.deletePermanently(uploaded.id)).toBe(true);
    expect(demoStore.getById(uploaded.id)).toBeUndefined();
  });
});
