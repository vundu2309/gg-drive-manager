export const DRIVE_ITEMS_DND_MIME = "application/x-driveflow-items";

export function serializeDraggedIds(ids: string[]): string {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  return JSON.stringify({ ids: unique });
}

export function parseDraggedIds(raw: string): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as { ids?: unknown };
    if (!Array.isArray(parsed.ids)) return [];
    return Array.from(
      new Set(
        parsed.ids.filter(
          (id): id is string => typeof id === "string" && id.trim().length > 0
        )
      )
    );
  } catch {
    return [];
  }
}

export function hasInternalDriveDrag(
  dataTransfer: Pick<DataTransfer, "types"> | null | undefined
): boolean {
  if (!dataTransfer?.types) return false;
  return Array.from(dataTransfer.types).includes(DRIVE_ITEMS_DND_MIME);
}

export function hasExternalFileDrag(
  dataTransfer: Pick<DataTransfer, "types"> | null | undefined
): boolean {
  if (!dataTransfer?.types) return false;
  const types = Array.from(dataTransfer.types);
  return types.includes("Files") && !types.includes(DRIVE_ITEMS_DND_MIME);
}

export function getEffectiveDragIds(
  draggedId: string,
  selectedIds: ReadonlySet<string>
): string[] {
  if (selectedIds.size > 0 && selectedIds.has(draggedId)) {
    return Array.from(selectedIds);
  }
  return [draggedId];
}

export function canDropIntoFolder(
  draggedIds: string[],
  targetFolderId: string,
  currentFolderId?: string
): boolean {
  if (!targetFolderId || draggedIds.length === 0) return false;
  if (draggedIds.includes(targetFolderId)) return false;
  if (currentFolderId && targetFolderId === currentFolderId) return false;
  return true;
}

export function computeRangeSelection(
  orderedIds: string[],
  anchorId: string | null,
  targetId: string
): string[] {
  const targetIdx = orderedIds.indexOf(targetId);
  if (targetIdx === -1) return [];
  if (!anchorId) return [targetId];
  const anchorIdx = orderedIds.indexOf(anchorId);
  if (anchorIdx === -1) return [targetId];
  const start = Math.min(anchorIdx, targetIdx);
  const end = Math.max(anchorIdx, targetIdx);
  return orderedIds.slice(start, end + 1);
}
