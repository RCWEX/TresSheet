import { LoadedTresRow, SortMode } from "../types/workspace";

/**
 * Sorts loaded `.tres` rows according to the active `SortMode`.
 * In `"custom"` mode:
 * - Files present in `customOrder` follow that exact order.
 * - Newly added files not yet in `customOrder` are appended stably at the end (sorted by `relToDir`).
 * - Deleted/stale paths in `customOrder` are safely ignored.
 */
export function sortTresRows(
  rows: LoadedTresRow[],
  sortMode: SortMode,
  customOrder?: string[]
): LoadedTresRow[] {
  const list = [...rows];
  if (sortMode === "name_asc") {
    list.sort((a, b) => a.fileName.localeCompare(b.fileName));
  } else if (sortMode === "name_desc") {
    list.sort((a, b) => b.fileName.localeCompare(a.fileName));
  } else if (sortMode === "dirty_first") {
    list.sort((a, b) => {
      if (a.isDirty !== b.isDirty) return a.isDirty ? -1 : 1;
      return a.relToDir.localeCompare(b.relToDir);
    });
  } else if (sortMode === "custom") {
    const orderMap = new Map<string, number>();
    if (customOrder) {
      for (let i = 0; i < customOrder.length; i++) {
        const key = customOrder[i];
        if (!orderMap.has(key)) {
          orderMap.set(key, i);
        }
      }
    }
    list.sort((a, b) => {
      const ia = orderMap.get(a.resPath);
      const ib = orderMap.get(b.resPath);
      if (ia !== undefined && ib !== undefined) return ia - ib;
      if (ia !== undefined) return -1;
      if (ib !== undefined) return 1;
      return a.relToDir.localeCompare(b.relToDir);
    });
  } else {
    list.sort((a, b) => a.relToDir.localeCompare(b.relToDir));
  }
  return list;
}

/**
 * Computes the next full custom `resPath[]` order for a sheet after dragging
 * `fromResPath` onto `toResPath`.
 * Starts from the current full ordered list of all rows in the sheet so dragging
 * out of a non-custom sort mode (or under an active search/directory filter)
 * preserves surrounding relative order without losing hidden files.
 */
export function computeReorderedFilePaths(
  allSheetRows: LoadedTresRow[],
  currentSortMode: SortMode,
  existingCustomOrder: string[] | undefined,
  fromResPath: string,
  toResPath: string
): string[] {
  const baseOrder = sortTresRows(
    allSheetRows,
    currentSortMode,
    existingCustomOrder
  ).map((r) => r.resPath);

  const fromIdx = baseOrder.indexOf(fromResPath);
  const toIdx = baseOrder.indexOf(toResPath);
  if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) {
    return baseOrder;
  }

  const next = [...baseOrder];
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved);
  return next;
}
