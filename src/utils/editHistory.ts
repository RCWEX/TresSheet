import { TresDocument } from "../godot/types";

export interface RowHistoryChange {
  rowResPath: string;
  beforeDoc: TresDocument;
  afterDoc: TresDocument;
  beforeDirtyFields: string[];
  afterDirtyFields: string[];
}

export interface HistoryEntry {
  sheetId: string;
  changes: RowHistoryChange[];
  /** Optional editing-session key so live keystrokes coalesce into a single Undo/Redo step */
  mergeKey?: string;
}

export interface CellUpdateHistoryOptions {
  historyMergeKey?: string;
}

export type CoalescedEditFinishMode = "revert" | "discard_noop";

/**
 * Appends a new history entry, or merges into the top entry when `entry.mergeKey`
 * matches the top entry's `mergeKey` and `sheetId` (preserving the original `beforeDoc`
 * and `beforeDirtyFields` while updating `afterDoc` and `afterDirtyFields`).
 */
export function pushOrMergeHistoryEntry(
  stack: HistoryEntry[],
  entry: HistoryEntry,
  maxSize = 100
): { nextStack: HistoryEntry[]; merged: boolean } {
  if (
    entry.mergeKey &&
    stack.length > 0 &&
    stack[stack.length - 1].mergeKey === entry.mergeKey &&
    stack[stack.length - 1].sheetId === entry.sheetId
  ) {
    const prevTop = stack[stack.length - 1];
    const mergedChanges = prevTop.changes.map((c) => ({ ...c }));
    for (const incoming of entry.changes) {
      const idx = mergedChanges.findIndex(
        (c) => c.rowResPath === incoming.rowResPath
      );
      if (idx >= 0) {
        mergedChanges[idx] = {
          ...mergedChanges[idx],
          afterDoc: incoming.afterDoc,
          afterDirtyFields: incoming.afterDirtyFields,
        };
      } else {
        mergedChanges.push(incoming);
      }
    }
    const nextTop: HistoryEntry = {
      ...prevTop,
      changes: mergedChanges,
    };
    return {
      nextStack: [...stack.slice(0, -1), nextTop],
      merged: true,
    };
  }

  const trimmed = maxSize > 1 ? stack.slice(-(maxSize - 1)) : [];
  return {
    nextStack: [...trimmed, entry],
    merged: false,
  };
}

/**
 * Pops and returns the top history entry if it belongs to `mergeKey`;
 * otherwise returns null without modifying the stack.
 */
export function popCoalescedHistoryEntry(
  stack: HistoryEntry[],
  mergeKey: string
): { entry: HistoryEntry; nextStack: HistoryEntry[] } | null {
  if (!mergeKey || stack.length === 0) return null;
  const top = stack[stack.length - 1];
  if (top.mergeKey !== mergeKey) return null;
  return {
    entry: top,
    nextStack: stack.slice(0, -1),
  };
}
