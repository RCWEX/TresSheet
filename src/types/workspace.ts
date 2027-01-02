import { TresDocument } from "../godot/types";
import { ParsedLocalizationCsv } from "../godot/localizationCsv";

export interface SheetConfig {
  id: string;
  name: string;
  className: string;
  dirRelPath: string; // e.g. "data/buildings"
}

export type TableViewMode = "transposed" | "classic";
export type RowDensity = "compact" | "standard" | "relaxed";
export type ColWidthPreset = "compact" | "standard" | "wide";
export type AliasDisplayMode = "alias_only" | "alias_with_raw";
export type SortMode =
  | "path_asc"
  | "name_asc"
  | "name_desc"
  | "dirty_first"
  | "custom";

export interface DisplaySettings {
  fontSize: number; // 11 ~ 16
  rowDensity: RowDensity;
  defaultColWidth: ColWidthPreset;
  showFieldType: boolean; // inline right-aligned on same line, or hidden
  aliasDisplayMode: AliasDisplayMode;
}

export const DEFAULT_DISPLAY_SETTINGS: DisplaySettings = {
  fontSize: 12,
  rowDensity: "standard",
  defaultColWidth: "standard",
  showFieldType: true,
  aliasDisplayMode: "alias_with_raw",
};

export const SIDEBAR_MIN_WIDTH = 156;
export const SIDEBAR_MAX_WIDTH = 360;
export const SIDEBAR_DEFAULT_WIDTH = 216;

export function clampSidebarWidth(width: number | undefined): number {
  if (typeof width !== "number" || !Number.isFinite(width)) {
    return SIDEBAR_DEFAULT_WIDTH;
  }
  return Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.round(width)));
}

/**
 * Resolves a sheet's display name from an inline or modal draft input.
 * Empty or whitespace-only input clears the custom display name and restores the default Resource class name.
 */
export function resolveSheetDisplayName(
  draftName: string,
  defaultClassName: string
): string {
  const trimmed = draftName.trim();
  return trimmed || defaultClassName;
}

export interface ProjectWorkspaceSnapshot {
  sheets: SheetConfig[];
  activeSheetId: string | null;
  customFileOrders?: Record<string, string[]>;
  sortModeBySheet?: Record<string, SortMode>;
  flattenedFieldsBySheet?: Record<string, Record<string, boolean>>;
}

export interface WorkspaceConfig {
  projectRoot: string | null;
  sheets: SheetConfig[];
  activeSheetId: string | null;
  uiScale: number; // e.g. 0.85, 1.0, 1.15, 1.25, 1.4, 1.5
  viewMode?: TableViewMode; // default: "transposed" (fields vertical, files horizontal)
  sidebarWidth?: number; // default: 216 (156 ~ 360)
  sidebarCollapsed?: boolean; // default: false
  drawerWidth?: number; // default: 420 (320 ~ 640)
  drawerPinned?: boolean; // default: false
  display?: DisplaySettings;
  /** @deprecated Legacy global field aliases (migrated once into fieldAliasesByProject then cleared) */
  fieldAliases?: Record<string, Record<string, string>>;
  /** @deprecated Legacy global group aliases (migrated once into groupAliasesByProject then cleared) */
  groupAliases?: Record<string, Record<string, string>>;
  /** Per-project field custom display names: normalizedProjectRoot -> className -> fieldName -> customName */
  fieldAliasesByProject?: Record<string, Record<string, Record<string, string>>>;
  /** Per-project group custom display names: normalizedProjectRoot -> className -> rawGroupName -> customName */
  groupAliasesByProject?: Record<string, Record<string, Record<string, string>>>;
  columnWidths?: Record<string, number>;
  collapsedGroups?: Record<string, boolean>;
  /** Per-sheet custom display order of .tres files (sheetId -> ordered list of resPath) */
  customFileOrders?: Record<string, string[]>;
  /** Per-sheet persisted sort mode (sheetId -> SortMode) */
  sortModeBySheet?: Record<string, SortMode>;
  /** Per-sheet persisted flattened field states (sheetId -> fieldName -> true) */
  flattenedFieldsBySheet?: Record<string, Record<string, boolean>>;
  /** Per-project saved sheet mappings & orders (normalized projectRoot -> snapshot) */
  projectSnapshots?: Record<string, ProjectWorkspaceSnapshot>;
  /** Per-project persisted active localization locale (normalized projectRoot -> locale code or null for raw Key) */
  activeLocaleByProject?: Record<string, string | null>;
  /** Persisted UI language ("zh" | "en"); auto-detected from navigator.language when omitted */
  uiLanguage?: "zh" | "en";
}

export interface ScannedCsvFile {
  resPath: string;
  absPath: string;
  content: string;
  mtimeMs: number;
}

export interface ScannedGdFile {
  resPath: string;
  absPath: string;
  content: string;
  mtimeMs: number;
}

export interface ScannedTresHeader {
  resPath: string;
  absPath: string;
  firstLine: string;
  mtimeMs: number;
}

export interface ProjectFileStamp {
  resPath: string;
  mtimeMs: number;
  size: number;
}

export interface GodotProjectScanResult {
  projectRoot: string;
  projectName: string;
  gdFiles: ScannedGdFile[];
  uidMap: Record<string, string>;
  projectFiles: string[];
  tresHeaders: ScannedTresHeader[];
  csvFiles?: ScannedCsvFile[];
  registeredTranslations?: string[];
  fileStamps?: ProjectFileStamp[];
  readErrors?: string[];
}

export interface TresFileEntry {
  resPath: string;
  absPath: string;
  relToDir: string;
  fileName: string;
  content: string;
  mtimeMs: number;
}

export interface WriteFileRequest {
  absPath: string;
  content: string;
  expectedMtimeMs: number | null;
}

export interface ConflictEntry {
  absPath: string;
  expectedMtimeMs: number;
  actualMtimeMs: number;
}

export interface WrittenFileInfo {
  absPath: string;
  mtimeMs: number;
  size?: number;
}

export interface BatchWriteResult {
  ok: boolean;
  conflicts: ConflictEntry[];
  written: WrittenFileInfo[];
  error: string | null;
}

export interface LoadedTresRow {
  /** Stable row key (resPath) */
  resPath: string;
  absPath: string;
  relToDir: string;
  fileName: string;
  /** Original raw text on disk (or empty for brand-new cloned row) */
  originalContent: string;
  /** Baseline AST snapshot from last load or successful save (for real-value dirty diffing) */
  baselineDoc: TresDocument;
  /** Current working AST */
  doc: TresDocument;
  /** Disk mtime_ms when loaded/saved (null for unsaved new clone) */
  mtimeMs: number | null;
  /** True if newly cloned and not yet written to disk */
  isNew?: boolean;
  /** Set of modified top-level field names */
  dirtyFields: string[];
  /** True if doc differs from originalContent (or isNew) */
  isDirty: boolean;
}

export interface LoadedLocalizationCsv {
  resPath: string;
  absPath: string;
  fileName: string;
  /** Original raw text on disk from last load/reload/save */
  originalContent: string;
  /** Baseline parsed CSV snapshot for semantic cell-level dirty diffing */
  baselineDoc: ParsedLocalizationCsv;
  /** Current working CSV document */
  doc: ParsedLocalizationCsv;
  /** Disk mtime_ms when loaded/saved */
  mtimeMs: number;
  /** True if doc differs from baselineDoc */
  isDirty: boolean;
  /** Key -> list of modified locale codes (plus "__new__" for appended rows) */
  dirtyLocalesByKey: Record<string, string[]>;
}

export interface SubResourceDrawerTarget {
  rowResPath: string;
  fieldName: string;
  /** Optional 0-based entry index when opening a single entry of a flattened `Dictionary[K, V]` directly */
  dictEntryIndex?: number;
}
