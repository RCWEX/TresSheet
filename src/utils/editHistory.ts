import { TresDocument } from "../godot/types";
import { ParsedLocalizationCsv } from "../godot/localizationCsv";

export interface RowHistoryChange {
  rowResPath: string;
  beforeDoc: TresDocument;
  afterDoc: TresDocument;
  beforeDirtyFields: string[];
  afterDirtyFields: string[];
}

export interface CsvHistoryChange {
  csvResPath: string;
  beforeDoc: ParsedLocalizationCsv;
  afterDoc: ParsedLocalizationCsv;
}

export interface HistoryEntry {
  sheetId: string;
  changes: RowHistoryChange[];
  csvChanges?: CsvHistoryChange[];
  /** Optional editing-session key so live keystrokes coalesce into a single Undo/Redo step */
  mergeKey?: string;
}

export interface CellUpdateHistoryOptions {
  historyMergeKey?: string;
}

export type CoalescedEditFinishMode = "revert" | "discard_noop" | "seal";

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

    let mergedCsvChanges = prevTop.csvChanges
      ? prevTop.csvChanges.map((c) => ({ ...c }))
      : undefined;
    if (entry.csvChanges && entry.csvChanges.length > 0) {
      mergedCsvChanges = mergedCsvChanges ?? [];
      for (const incoming of entry.csvChanges) {
        const idx = mergedCsvChanges.findIndex(
          (c) => c.csvResPath === incoming.csvResPath
        );
        if (idx >= 0) {
          mergedCsvChanges[idx] = {
            ...mergedCsvChanges[idx],
            afterDoc: incoming.afterDoc,
          };
        } else {
          mergedCsvChanges.push(incoming);
        }
      }
    }

    const nextTop: HistoryEntry = {
      ...prevTop,
      changes: mergedChanges,
      ...(mergedCsvChanges ? { csvChanges: mergedCsvChanges } : {}),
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

/**
 * Seals the top coalesced history entry matching `mergeKey` by stripping its `mergeKey`
 * so subsequent edits never accidentally merge into a finished edit session.
 */
export function sealCoalescedHistoryEntry(
  stack: HistoryEntry[],
  mergeKey: string
): HistoryEntry[] {
  if (!mergeKey || stack.length === 0) return stack;
  const top = stack[stack.length - 1];
  if (top.mergeKey !== mergeKey) return stack;
  const { mergeKey: _removed, ...rest } = top;
  return [...stack.slice(0, -1), rest];
}

/**
 * Strips any `.csv` history changes belonging to reloaded files from a stack,
 * dropping entries that become empty so subsequent Ctrl+Z cannot overwrite external edits.
 */
export function invalidateCsvHistoryEntries(
  stack: HistoryEntry[],
  reloadedCsvPaths: ReadonlySet<string>
): HistoryEntry[] {
  if (reloadedCsvPaths.size === 0 || stack.length === 0) return stack;
  let mutated = false;
  const next: HistoryEntry[] = [];

  for (const entry of stack) {
    if (!entry.csvChanges || entry.csvChanges.length === 0) {
      next.push(entry);
      continue;
    }
    const keptCsv = entry.csvChanges.filter(
      (c) => !reloadedCsvPaths.has(c.csvResPath)
    );
    if (keptCsv.length === entry.csvChanges.length) {
      next.push(entry);
      continue;
    }
    mutated = true;
    if (entry.changes.length === 0 && keptCsv.length === 0) {
      continue;
    }
    next.push({
      ...entry,
      csvChanges: keptCsv.length > 0 ? keptCsv : undefined,
    });
  }

  return mutated ? next : stack;
}
