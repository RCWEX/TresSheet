import { isSubclassOrSame } from "../godot/gdParser";
import { resolveRootResourceClass } from "../godot/subResourceOps";
import { GdProjectIndex, TresDocument } from "../godot/types";
import { LoadedTresRow, SheetConfig } from "../types/workspace";

function normalizeSheetDirPrefix(dirRelPath: string): string {
  const clean = dirRelPath
    .trim()
    .replace(/^res:\/\//i, "")
    .replace(/^[/\\]+|[/\\]+$/g, "")
    .replace(/\\/g, "/");
  return clean ? `res://${clean}/` : "res://";
}

export interface ResourceJumpController {
  resolveSheet: (resPath: string) => SheetConfig | null;
  onJump: (sheetId: string, resPath: string) => void;
}

export function isTresResourcePath(resPath: string | null | undefined): boolean {
  if (!resPath) return false;
  return resPath.trim().toLowerCase().endsWith(".tres");
}

/**
 * Resolves the target configured sheet for an external `.tres` resource path.
 * Non-`.tres` resources (textures, scenes, audio, empty paths) return `null` immediately.
 */
export function resolveJumpableTresSheet(
  resPath: string | null | undefined,
  sheets: readonly SheetConfig[],
  rowsBySheet: Record<string, LoadedTresRow[]>,
  index: GdProjectIndex,
  externalTresCache?: Record<string, TresDocument | null>
): SheetConfig | null {
  if (!resPath || !isTresResourcePath(resPath)) return null;
  const trimmed = resPath.trim();
  const extDoc = externalTresCache ? externalTresCache[trimmed] ?? null : null;
  return findMatchingSheetForTres(trimmed, sheets, rowsBySheet, index, extDoc);
}

/**
 * Finds the configured sheet that owns an external `.tres` resource path.
 * 1. First checks already-loaded rows across all configured sheets (authoritative).
 * 2. Falls back to matching sheet directory prefix + Resource class hierarchy
 *    (picking the most specific directory when multiple sheets match).
 */
export function findMatchingSheetForTres(
  extResPath: string,
  sheets: readonly SheetConfig[],
  rowsBySheet: Record<string, LoadedTresRow[]>,
  index: GdProjectIndex,
  extDoc?: TresDocument | null
): SheetConfig | null {
  if (!extResPath || sheets.length === 0) return null;

  for (const sheet of sheets) {
    const sheetRows = rowsBySheet[sheet.id];
    if (sheetRows && sheetRows.some((r) => r.resPath === extResPath)) {
      return sheet;
    }
  }

  const candidateClass =
    (extDoc
      ? resolveRootResourceClass(extDoc, index)?.className ??
        extDoc.header.scriptClass
      : undefined) ?? index.tresScriptClasses[extResPath];

  if (!candidateClass) return null;

  let bestMatch: SheetConfig | null = null;
  let bestPrefixLen = -1;

  for (const sheet of sheets) {
    const prefix = normalizeSheetDirPrefix(sheet.dirRelPath);
    if (!extResPath.startsWith(prefix)) continue;
    if (!isSubclassOrSame(index, candidateClass, sheet.className)) continue;
    if (prefix.length > bestPrefixLen) {
      bestMatch = sheet;
      bestPrefixLen = prefix.length;
    }
  }

  return bestMatch;
}
