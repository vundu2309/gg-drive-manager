import { describe, expect, it } from "vitest";
import {
  canDropIntoFolder,
  computeRangeSelection,
  DRIVE_ITEMS_DND_MIME,
  getEffectiveDragIds,
  hasExternalFileDrag,
  hasInternalDriveDrag,
  parseDraggedIds,
  serializeDraggedIds,
} from "@/lib/drag-drop";

describe("drag-drop helpers", () => {
  it("serializes and parses dragged item IDs without duplicates", () => {
    const raw = serializeDraggedIds(["f1", "f2", "f1", ""]);
    expect(parseDraggedIds(raw)).toEqual(["f1", "f2"]);
    expect(parseDraggedIds("invalid-json")).toEqual([]);
  });

  it("distinguishes internal Drive drags from external OS file drags", () => {
    const internalDt = { types: [DRIVE_ITEMS_DND_MIME, "text/plain"] };
    const externalDt = { types: ["Files"] };
    const mixedDt = { types: ["Files", DRIVE_ITEMS_DND_MIME] };

    expect(hasInternalDriveDrag(internalDt)).toBe(true);
    expect(hasExternalFileDrag(internalDt)).toBe(false);

    expect(hasInternalDriveDrag(externalDt)).toBe(false);
    expect(hasExternalFileDrag(externalDt)).toBe(true);

    expect(hasInternalDriveDrag(mixedDt)).toBe(true);
    expect(hasExternalFileDrag(mixedDt)).toBe(false);
  });

  it("drags all selected items when dragging one of them, or only the dragged item otherwise", () => {
    const selected = new Set(["a", "b", "c"]);
    expect(getEffectiveDragIds("b", selected)).toEqual(["a", "b", "c"]);
    expect(getEffectiveDragIds("x", selected)).toEqual(["x"]);
  });

  it("prevents dropping a folder into itself or into the same current folder", () => {
    expect(canDropIntoFolder(["folder-1"], "folder-1", "root")).toBe(false);
    expect(canDropIntoFolder(["file-1"], "root", "root")).toBe(false);
    expect(canDropIntoFolder(["file-1", "file-2"], "folder-2", "root")).toBe(true);
    expect(canDropIntoFolder([], "folder-2", "root")).toBe(false);
  });

  it("computes Shift+Click range selections cleanly in both directions", () => {
    const ordered = ["f1", "f2", "f3", "f4", "f5"];
    expect(computeRangeSelection(ordered, "f2", "f4")).toEqual(["f2", "f3", "f4"]);
    expect(computeRangeSelection(ordered, "f4", "f2")).toEqual(["f2", "f3", "f4"]);
    expect(computeRangeSelection(ordered, null, "f3")).toEqual(["f3"]);
  });
});
