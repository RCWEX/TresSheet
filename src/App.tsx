import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FolderOpen, PanelLeftOpen, Plus } from "lucide-react";
import { AppLogo } from "./components/AppLogo";
import { buildGdProjectIndex, isSubclassOrSame } from "./godot/gdParser";
import { parseTres } from "./godot/tresParser";
import { serializeTres } from "./godot/tresSerializer";
import {
  cloneTresDocument,
  resolveRootResourceClass,
} from "./godot/subResourceOps";
import { getEffectiveDictEntries } from "./godot/typedDictOps";
import { computeRowDirtyState } from "./godot/dirtyState";
import {
  BatchPasteRowUpdate,
  GridClipboardPayload,
} from "./godot/cellClipboard";
import { generateGodotUid } from "./godot/uidHelper";
import { GdProjectIndex, TresDocument } from "./godot/types";
import {
  clearImageCache,
  forceCloseWindow,
  listSubdirectories,
  listenCloseRequested,
  loadWorkspaceConfig,
  pickDirectoryDialog,
  readProjectTresText,
  readTresFilesInDir,
  saveWorkspaceConfig,
  scanGodotProject,
  setCloseGuardReady,
  setWebviewZoom,
  setWindowTitle,
  writeFilesAtomic,
} from "./services/tauriApi";
import {
  clampSidebarWidth,
  DEFAULT_DISPLAY_SETTINGS,
  DisplaySettings,
  LoadedTresRow,
  resolveSheetDisplayName,
  SheetConfig,
  SIDEBAR_DEFAULT_WIDTH,
  SortMode,
  SubResourceDrawerTarget,
  TableViewMode,
  WorkspaceConfig,
} from "./types/workspace";
import { computeReorderedFilePaths, sortTresRows } from "./utils/fileOrder";
import {
  isEditableContextMenuTarget,
  resolveGlobalUndoTargetAction,
} from "./utils/editableTarget";
import {
  removeSheetFlattenedFields,
  sanitizeFlattenedFieldsBySheet,
  setSheetFlattenedField,
} from "./utils/flattenedFields";
import {
  CellUpdateHistoryOptions,
  CoalescedEditFinishMode,
  HistoryEntry,
  popCoalescedHistoryEntry,
  pushOrMergeHistoryEntry,
  RowHistoryChange,
} from "./utils/editHistory";
import {
  normalizeProjectPathKey,
  resolveProjectAliasesWithMigration,
} from "./utils/projectAliases";
import { Sidebar } from "./components/Sidebar";
import { Toolbar, ZOOM_STEPS } from "./components/Toolbar";
import { DataGrid } from "./components/DataGrid";
import { SubResourceDrawer } from "./components/SubResourceDrawer";
import { DiffSaveModal } from "./components/DiffSaveModal";
import { AddSheetModal } from "./components/AddSheetModal";
import { CloneRowModal } from "./components/CloneRowModal";
import { CloseConfirmModal } from "./components/CloseConfirmModal";
import { GlobalTooltipHost } from "./components/GlobalTooltipHost";

function parseScriptClassFromHeaderLine(firstLine: string): string | undefined {
  const m = /script_class="([^"]+)"/.exec(firstLine);
  return m ? m[1] : undefined;
}

function parseResourceTypeFromHeaderLine(firstLine: string): string | undefined {
  const m = /\btype="([^"]+)"/.exec(firstLine);
  return m ? m[1] : undefined;
}

export const App: React.FC = () => {
  const [config, setConfig] = useState<WorkspaceConfig>({
    projectRoot: null,
    sheets: [],
    activeSheetId: null,
    uiScale: 1.0,
    viewMode: "transposed",
    sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
    sidebarCollapsed: false,
    drawerWidth: 420,
    drawerPinned: false,
    display: { ...DEFAULT_DISPLAY_SETTINGS },
    fieldAliasesByProject: {},
    groupAliasesByProject: {},
    columnWidths: {},
    collapsedGroups: {},
    customFileOrders: {},
    sortModeBySheet: {},
    flattenedFieldsBySheet: {},
    projectSnapshots: {},
  });
  const [configLoaded, setConfigLoaded] = useState(false);

  const [projectName, setProjectName] = useState("Godot Project");
  const [index, setIndex] = useState<GdProjectIndex | null>(null);
  const [subdirs, setSubdirs] = useState<string[]>([]);
  const [scanning, setScanning] = useState(false);
  const projectSessionRef = useRef(0);

  const [rowsBySheet, setRowsBySheet] = useState<Record<string, LoadedTresRow[]>>(
    {}
  );
  const [externalTresCache, setExternalTresCache] = useState<
    Record<string, TresDocument | null>
  >({});
  const externalTresCacheRef = useRef<Record<string, TresDocument | null>>({});
  externalTresCacheRef.current = externalTresCache;
  const loadingExternalTresRef = useRef<Set<string>>(new Set());
  const [extInlineBaselines, setExtInlineBaselines] = useState<
    Record<string, { extPath: string; doc: TresDocument }>
  >({});
  const [locateTarget, setLocateTarget] = useState<{
    sheetId: string;
    resPath: string;
    token: number;
  } | null>(null);
  const locateTokenRef = useRef(0);

  const [fileSearchQuery, setFileSearchQuery] = useState("");
  const [fieldSearchQuery, setFieldSearchQuery] = useState("");
  const [fieldSearchGroupOnly, setFieldSearchGroupOnly] = useState(false);
  const [subDirFilter, setSubDirFilter] = useState("__ALL__");
  const [drawerTarget, setDrawerTarget] =
    useState<SubResourceDrawerTarget | null>(null);
  const [diffModalOpen, setDiffModalOpen] = useState(false);
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const [addSheetModalState, setAddSheetModalState] = useState<{
    open: boolean;
    editing?: SheetConfig | null;
  }>({ open: false });
  const [cloneSourceRow, setCloneSourceRow] = useState<LoadedTresRow | null>(
    null
  );

  const [undoStack, setUndoStack] = useState<HistoryEntry[]>([]);
  const [redoStack, setRedoStack] = useState<HistoryEntry[]>([]);
  const undoStackRef = useRef<HistoryEntry[]>(undoStack);
  undoStackRef.current = undoStack;
  const redoStackRef = useRef<HistoryEntry[]>(redoStack);
  redoStackRef.current = redoStack;
  const coalescedRedoBackupRef = useRef<{
    mergeKey: string;
    redoStack: HistoryEntry[];
  } | null>(null);

  const cellClipboardRef = useRef<GridClipboardPayload | null>(null);
  const commitActiveGridCellRef = useRef<(() => void) | null>(null);
  const handleRegisterCommitActiveCell = useCallback(
    (commitFn: (() => void) | null) => {
      commitActiveGridCellRef.current = commitFn;
    },
    []
  );
  const [quickSaveRequest, setQuickSaveRequest] = useState(0);
  const lastHandledSaveReqRef = useRef(0);
  const isQuickSavingRef = useRef(false);

  const [toast, setToast] = useState<{ msg: string; isError?: boolean } | null>(
    null
  );
  const toastTimerRef = useRef<number | null>(null);
  const notify = useCallback((msg: string, isError = false) => {
    setToast({ msg, isError });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2800);
  }, []);

  // Persist portable workspace config
  useEffect(() => {
    if (!configLoaded) return;
    saveWorkspaceConfig(config).catch(() => {});
  }, [config, configLoaded]);

  // Apply native Tauri v2 WebView zoom
  useEffect(() => {
    const scale = config.uiScale || 1.0;
    setWebviewZoom(scale).catch(() => {});
  }, [config.uiScale]);

  // Keep native window title concise: "TresSheet" or "TresSheet - <Project>"
  useEffect(() => {
    const title =
      config.projectRoot && projectName
        ? `TresSheet - ${projectName}`
        : "TresSheet";
    setWindowTitle(title).catch(() => {});
  }, [config.projectRoot, projectName]);

  const loadSheetRows = useCallback(
    async (
      projectRoot: string,
      sheet: SheetConfig,
      gdIndex: GdProjectIndex,
      expectedSession?: number
    ) => {
      try {
        const files = await readTresFilesInDir(projectRoot, sheet.dirRelPath);
        if (
          expectedSession !== undefined &&
          projectSessionRef.current !== expectedSession
        ) {
          return;
        }
        const rows: LoadedTresRow[] = [];
        for (const f of files) {
          const doc = parseTres(f.content);
          const rootCls = resolveRootResourceClass(doc, gdIndex);
          const candidateClass = rootCls?.className ?? doc.header.scriptClass;
          if (!isSubclassOrSame(gdIndex, candidateClass, sheet.className)) {
            continue;
          }
          rows.push({
            resPath: f.resPath,
            absPath: f.absPath,
            relToDir: f.relToDir,
            fileName: f.fileName,
            originalContent: f.content,
            baselineDoc: cloneTresDocument(doc),
            doc,
            mtimeMs: f.mtimeMs,
            isNew: false,
            dirtyFields: [],
            isDirty: false,
          });
        }
        setRowsBySheet((prev) => ({ ...prev, [sheet.id]: rows }));
      } catch (err) {
        if (
          expectedSession !== undefined &&
          projectSessionRef.current !== expectedSession
        ) {
          return;
        }
        notify(`加载配表「${sheet.name}」失败：${String(err)}`, true);
      }
    },
    [notify]
  );

  const scanAndIndexProject = useCallback(
    async (projectRoot: string, sheetsToLoad: SheetConfig[]) => {
      const session = ++projectSessionRef.current;
      setScanning(true);
      clearImageCache();
      loadingExternalTresRef.current.clear();
      setExternalTresCache({});
      setExtInlineBaselines({});
      setLocateTarget(null);
      try {
        const scan = await scanGodotProject(projectRoot);
        if (projectSessionRef.current !== session) return;
        setProjectName(scan.projectName);

        const tresScriptClasses: Record<string, string> = {};
        const tresResourceTypes: Record<string, string> = {};
        for (const hdr of scan.tresHeaders) {
          const sc = parseScriptClassFromHeaderLine(hdr.firstLine);
          if (sc) tresScriptClasses[hdr.resPath] = sc;
          const rt = parseResourceTypeFromHeaderLine(hdr.firstLine);
          if (rt) tresResourceTypes[hdr.resPath] = rt;
        }

        const gdIndex = buildGdProjectIndex(
          scan.gdFiles.map((g) => ({
            resPath: g.resPath,
            content: g.content,
            uid: scan.uidMap[g.resPath],
          })),
          scan.uidMap,
          scan.projectFiles,
          tresScriptClasses,
          tresResourceTypes
        );
        setIndex(gdIndex);

        const dirs = await listSubdirectories(projectRoot);
        if (projectSessionRef.current !== session) return;
        setSubdirs(dirs);

        await Promise.all(
          sheetsToLoad.map((s) =>
            loadSheetRows(projectRoot, s, gdIndex, session)
          )
        );
        if (projectSessionRef.current !== session) return;

        notify(
          `已索引 ${scan.projectName} · ${
            Object.values(gdIndex.classes).filter((c) => c.isResource).length
          } 类`
        );
      } catch (err) {
        if (projectSessionRef.current !== session) return;
        notify(`扫描项目失败：${String(err)}`, true);
      } finally {
        if (projectSessionRef.current === session) {
          setScanning(false);
        }
      }
    },
    [loadSheetRows, notify]
  );

  // Startup load workspace config
  useEffect(() => {
    (async () => {
      try {
        const saved = await loadWorkspaceConfig();
        if (saved) {
          const migratedAliases = resolveProjectAliasesWithMigration(
            saved,
            saved.projectRoot ?? null
          );
          const sanitizedSnapshots: WorkspaceConfig["projectSnapshots"] = {};
          for (const [projKey, snap] of Object.entries(
            saved.projectSnapshots ?? {}
          )) {
            if (!snap || typeof snap !== "object") continue;
            sanitizedSnapshots[projKey] = {
              ...snap,
              flattenedFieldsBySheet: sanitizeFlattenedFieldsBySheet(
                snap.flattenedFieldsBySheet
              ),
            };
          }
          setConfig({
            projectRoot: saved.projectRoot ?? null,
            sheets: saved.sheets ?? [],
            activeSheetId: saved.activeSheetId ?? saved.sheets?.[0]?.id ?? null,
            uiScale: saved.uiScale ?? 1.0,
            viewMode: saved.viewMode ?? "transposed",
            sidebarWidth: clampSidebarWidth(saved.sidebarWidth),
            sidebarCollapsed: saved.sidebarCollapsed ?? false,
            drawerWidth: saved.drawerWidth ?? 420,
            drawerPinned: saved.drawerPinned ?? false,
            display: { ...DEFAULT_DISPLAY_SETTINGS, ...(saved.display ?? {}) },
            ...(migratedAliases.legacyFieldAliases
              ? { fieldAliases: migratedAliases.legacyFieldAliases }
              : {}),
            ...(migratedAliases.legacyGroupAliases
              ? { groupAliases: migratedAliases.legacyGroupAliases }
              : {}),
            fieldAliasesByProject: migratedAliases.fieldAliasesByProject,
            groupAliasesByProject: migratedAliases.groupAliasesByProject,
            columnWidths: saved.columnWidths ?? {},
            collapsedGroups: saved.collapsedGroups ?? {},
            customFileOrders: saved.customFileOrders ?? {},
            sortModeBySheet: saved.sortModeBySheet ?? {},
            flattenedFieldsBySheet: sanitizeFlattenedFieldsBySheet(
              saved.flattenedFieldsBySheet
            ),
            projectSnapshots: sanitizedSnapshots,
          });
          setConfigLoaded(true);
          if (saved.projectRoot) {
            await scanAndIndexProject(saved.projectRoot, saved.sheets ?? []);
          }
          return;
        }
      } catch {
        // Fresh workspace
      }
      setConfigLoaded(true);
    })();
  }, [scanAndIndexProject]);

  const handlePickProject = async () => {
    const dir = await pickDirectoryDialog(
      "选择 Godot 4 项目根目录（含 project.godot）",
      config.projectRoot ?? undefined
    );
    if (!dir) return;
    const isSame =
      config.projectRoot !== null &&
      normalizeProjectPathKey(dir) ===
        normalizeProjectPathKey(config.projectRoot);
    const nextSnapshots = { ...(config.projectSnapshots ?? {}) };
    if (!isSame && config.projectRoot) {
      nextSnapshots[normalizeProjectPathKey(config.projectRoot)] = {
        sheets: config.sheets,
        activeSheetId: config.activeSheetId,
        customFileOrders: config.customFileOrders ?? {},
        sortModeBySheet: config.sortModeBySheet ?? {},
        flattenedFieldsBySheet: sanitizeFlattenedFieldsBySheet(
          config.flattenedFieldsBySheet
        ),
      };
    }
    const restored = !isSame
      ? nextSnapshots[normalizeProjectPathKey(dir)]
      : undefined;
    const nextSheets = isSame ? config.sheets : restored?.sheets ?? [];
    const nextActiveSheetId = isSame
      ? config.activeSheetId
      : restored?.activeSheetId &&
        nextSheets.some((s) => s.id === restored.activeSheetId)
      ? restored.activeSheetId
      : nextSheets[0]?.id ?? null;
    const nextCustomFileOrders = isSame
      ? config.customFileOrders ?? {}
      : restored?.customFileOrders ?? {};
    const nextSortModeBySheet = isSame
      ? config.sortModeBySheet ?? {}
      : restored?.sortModeBySheet ?? {};
    const nextFlattenedFieldsBySheet = isSame
      ? config.flattenedFieldsBySheet ?? {}
      : sanitizeFlattenedFieldsBySheet(restored?.flattenedFieldsBySheet);

    setConfig((prev) => {
      const migratedAliases = resolveProjectAliasesWithMigration(prev, dir);
      const {
        fieldAliases: _legacyFieldAliases,
        groupAliases: _legacyGroupAliases,
        ...restPrev
      } = prev;
      return {
        ...restPrev,
        projectRoot: dir,
        sheets: nextSheets,
        activeSheetId: nextActiveSheetId,
        customFileOrders: nextCustomFileOrders,
        sortModeBySheet: nextSortModeBySheet,
        flattenedFieldsBySheet: nextFlattenedFieldsBySheet,
        projectSnapshots: nextSnapshots,
        fieldAliasesByProject: migratedAliases.fieldAliasesByProject,
        groupAliasesByProject: migratedAliases.groupAliasesByProject,
      };
    });
    if (!isSame) {
      setRowsBySheet({});
      loadingExternalTresRef.current.clear();
      setExternalTresCache({});
      setExtInlineBaselines({});
      setLocateTarget(null);
      coalescedRedoBackupRef.current = null;
      undoStackRef.current = [];
      redoStackRef.current = [];
      setUndoStack([]);
      setRedoStack([]);
      setDrawerTarget(null);
      setFileSearchQuery("");
      setFieldSearchQuery("");
      setFieldSearchGroupOnly(false);
      setSubDirFilter("__ALL__");
    }
    await scanAndIndexProject(dir, nextSheets);
  };

  const handleCloseProject = useCallback(() => {
    projectSessionRef.current += 1;
    clearImageCache();
    setConfig((prev) => {
      const nextSnapshots = { ...(prev.projectSnapshots ?? {}) };
      if (prev.projectRoot) {
        nextSnapshots[normalizeProjectPathKey(prev.projectRoot)] = {
          sheets: prev.sheets,
          activeSheetId: prev.activeSheetId,
          customFileOrders: prev.customFileOrders ?? {},
          sortModeBySheet: prev.sortModeBySheet ?? {},
          flattenedFieldsBySheet: sanitizeFlattenedFieldsBySheet(
            prev.flattenedFieldsBySheet
          ),
        };
      }
      return {
        ...prev,
        projectRoot: null,
        sheets: [],
        activeSheetId: null,
        customFileOrders: {},
        sortModeBySheet: {},
        flattenedFieldsBySheet: {},
        projectSnapshots: nextSnapshots,
      };
    });
    setProjectName("Godot Project");
    setIndex(null);
    setSubdirs([]);
    setScanning(false);
    setRowsBySheet({});
    loadingExternalTresRef.current.clear();
    setExternalTresCache({});
    setExtInlineBaselines({});
    setLocateTarget(null);
    coalescedRedoBackupRef.current = null;
    undoStackRef.current = [];
    redoStackRef.current = [];
    setUndoStack([]);
    setRedoStack([]);
    setDrawerTarget(null);
    setFileSearchQuery("");
    setFieldSearchQuery("");
    setFieldSearchGroupOnly(false);
    setSubDirFilter("__ALL__");
    setDiffModalOpen(false);
    setAddSheetModalState({ open: false });
    setCloneSourceRow(null);
  }, []);

  const handleReorderSheets = useCallback((fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx) return;
    setConfig((prev) => {
      if (
        fromIdx < 0 ||
        toIdx < 0 ||
        fromIdx >= prev.sheets.length ||
        toIdx >= prev.sheets.length
      ) {
        return prev;
      }
      const nextSheets = [...prev.sheets];
      const [moved] = nextSheets.splice(fromIdx, 1);
      nextSheets.splice(toIdx, 0, moved);
      return {
        ...prev,
        sheets: nextSheets,
      };
    });
  }, []);

  const activeSheet = useMemo(
    () => config.sheets.find((s) => s.id === config.activeSheetId) ?? null,
    [config.sheets, config.activeSheetId]
  );

  const activeBaseClass = useMemo(() => {
    if (!activeSheet || !index) return null;
    return index.classes[activeSheet.className] ?? null;
  }, [activeSheet, index]);

  const activeRows = useMemo(
    () => (activeSheet ? rowsBySheet[activeSheet.id] ?? [] : []),
    [activeSheet, rowsBySheet]
  );

  const activeCustomOrder = useMemo(
    () =>
      activeSheet ? config.customFileOrders?.[activeSheet.id] : undefined,
    [activeSheet, config.customFileOrders]
  );

  const sortMode: SortMode = useMemo(() => {
    if (!activeSheet) return "path_asc";
    const saved = config.sortModeBySheet?.[activeSheet.id];
    if (saved) return saved;
    if (activeCustomOrder && activeCustomOrder.length > 0) return "custom";
    return "path_asc";
  }, [activeSheet, config.sortModeBySheet, activeCustomOrder]);

  const handleSortModeChange = useCallback(
    (mode: SortMode) => {
      if (!activeSheet) return;
      const sheetId = activeSheet.id;
      setConfig((prev) => ({
        ...prev,
        sortModeBySheet: {
          ...(prev.sortModeBySheet ?? {}),
          [sheetId]: mode,
        },
      }));
    },
    [activeSheet]
  );

  const handleReorderRows = useCallback(
    (fromResPath: string, toResPath: string) => {
      if (!activeSheet || fromResPath === toResPath) return;
      const sheetId = activeSheet.id;
      const nextOrder = computeReorderedFilePaths(
        activeRows,
        sortMode,
        activeCustomOrder,
        fromResPath,
        toResPath
      );
      setConfig((prev) => ({
        ...prev,
        customFileOrders: {
          ...(prev.customFileOrders ?? {}),
          [sheetId]: nextOrder,
        },
        sortModeBySheet: {
          ...(prev.sortModeBySheet ?? {}),
          [sheetId]: "custom",
        },
      }));
    },
    [activeSheet, activeRows, sortMode, activeCustomOrder]
  );

  const subDirOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of activeRows) {
      const dir = r.relToDir.includes("/")
        ? r.relToDir.slice(0, r.relToDir.lastIndexOf("/"))
        : "";
      set.add(dir);
    }
    return Array.from(set).sort();
  }, [activeRows]);

  const displayedRows = useMemo(() => {
    const q = fileSearchQuery.trim().toLowerCase();
    const baseFiltered = activeRows.filter((r) => {
      if (subDirFilter !== "__ALL__") {
        const dir = r.relToDir.includes("/")
          ? r.relToDir.slice(0, r.relToDir.lastIndexOf("/"))
          : "";
        if (dir !== subDirFilter) return false;
      }
      return true;
    });

    const list = q
      ? baseFiltered.filter((r) => {
          if (
            r.fileName.toLowerCase().includes(q) ||
            r.relToDir.toLowerCase().includes(q)
          ) {
            return true;
          }
          return r.doc.resource.properties.some(
            (p) =>
              (p.value.kind === "string" || p.value.kind === "string_name") &&
              p.value.value.toLowerCase().includes(q)
          );
        })
      : baseFiltered;

    return sortTresRows(list, sortMode, activeCustomOrder);
  }, [
    activeRows,
    fileSearchQuery,
    subDirFilter,
    sortMode,
    activeCustomOrder,
  ]);

  const rowsBySheetRef = useRef<Record<string, LoadedTresRow[]>>(rowsBySheet);
  rowsBySheetRef.current = rowsBySheet;
  const indexRef = useRef<GdProjectIndex | null>(index);
  indexRef.current = index;
  const sheetsRef = useRef<SheetConfig[]>(config.sheets);
  sheetsRef.current = config.sheets;

  const resolveSheetBaseClass = useCallback((sheetId: string) => {
    const idx = indexRef.current;
    if (!idx) return null;
    const sheet = sheetsRef.current.find((s) => s.id === sheetId);
    return sheet ? idx.classes[sheet.className] ?? null : null;
  }, []);

  const handleBatchUpdateRowDocs = useCallback(
    (updates: BatchPasteRowUpdate[], options?: CellUpdateHistoryOptions) => {
      if (!activeSheet || updates.length === 0) return;
      const sheetId = activeSheet.id;
      const sheetRows = rowsBySheetRef.current[sheetId] ?? [];
      const rowByPath = new Map(sheetRows.map((r) => [r.resPath, r]));
      const fallbackCls = resolveSheetBaseClass(sheetId);

      const changes: RowHistoryChange[] = [];
      const computedByPath = new Map<
        string,
        { doc: TresDocument; dirtyFields: string[]; isDirty: boolean }
      >();

      for (const upd of updates) {
        const target = rowByPath.get(upd.rowResPath);
        if (!target) continue;
        const { dirtyFields: nextDirtyFields, isDirty } = computeRowDirtyState(
          target.baselineDoc,
          upd.nextDoc,
          target.isNew,
          indexRef.current,
          fallbackCls
        );
        changes.push({
          rowResPath: upd.rowResPath,
          beforeDoc: cloneTresDocument(target.doc),
          afterDoc: cloneTresDocument(upd.nextDoc),
          beforeDirtyFields: [...target.dirtyFields],
          afterDirtyFields: nextDirtyFields,
        });
        computedByPath.set(upd.rowResPath, {
          doc: upd.nextDoc,
          dirtyFields: nextDirtyFields,
          isDirty,
        });
      }

      if (changes.length === 0) return;

      const mergeKey = options?.historyMergeKey;
      const { nextStack, merged } = pushOrMergeHistoryEntry(
        undoStackRef.current,
        { sheetId, changes, mergeKey },
        100
      );
      if (mergeKey) {
        if (!merged) {
          coalescedRedoBackupRef.current = {
            mergeKey,
            redoStack: redoStackRef.current,
          };
        }
      } else {
        coalescedRedoBackupRef.current = null;
      }

      undoStackRef.current = nextStack;
      redoStackRef.current = [];
      setUndoStack(nextStack);
      setRedoStack([]);

      const nextList = sheetRows.map((r) => {
        const nextState = computedByPath.get(r.resPath);
        if (!nextState) return r;
        return {
          ...r,
          doc: nextState.doc,
          dirtyFields: nextState.dirtyFields,
          isDirty: nextState.isDirty,
        };
      });
      rowsBySheetRef.current = {
        ...rowsBySheetRef.current,
        [sheetId]: nextList,
      };
      setRowsBySheet((prev) => {
        const list = prev[sheetId];
        if (!list) return prev;
        return {
          ...prev,
          [sheetId]: list.map((r) => {
            const nextState = computedByPath.get(r.resPath);
            if (!nextState) return r;
            return {
              ...r,
              doc: nextState.doc,
              dirtyFields: nextState.dirtyFields,
              isDirty: nextState.isDirty,
            };
          }),
        };
      });
    },
    [activeSheet, resolveSheetBaseClass]
  );

  const handleUpdateRowDoc = useCallback(
    (
      rowResPath: string,
      nextDoc: TresDocument,
      dirtyFieldName: string,
      options?: CellUpdateHistoryOptions
    ) => {
      handleBatchUpdateRowDocs(
        [{ rowResPath, nextDoc, dirtyFieldNames: [dirtyFieldName] }],
        options
      );
    },
    [handleBatchUpdateRowDocs]
  );

  const handleFinishCoalescedEdit = useCallback(
    (mergeKey: string, mode: CoalescedEditFinishMode) => {
      const popped = popCoalescedHistoryEntry(undoStackRef.current, mergeKey);
      const redoBackup =
        coalescedRedoBackupRef.current?.mergeKey === mergeKey
          ? coalescedRedoBackupRef.current.redoStack
          : null;
      if (coalescedRedoBackupRef.current?.mergeKey === mergeKey) {
        coalescedRedoBackupRef.current = null;
      }
      if (!popped) return;

      undoStackRef.current = popped.nextStack;
      setUndoStack(popped.nextStack);
      if (redoBackup) {
        redoStackRef.current = redoBackup;
        setRedoStack(redoBackup);
      }

      if (mode === "revert") {
        const { entry } = popped;
        const changeByPath = new Map(
          entry.changes.map((c) => [c.rowResPath, c])
        );
        const fallbackCls = resolveSheetBaseClass(entry.sheetId);
        const curList = rowsBySheetRef.current[entry.sheetId];
        if (curList) {
          const restoredList = curList.map((row) => {
            const change = changeByPath.get(row.resPath);
            if (!change) return row;
            const restoredDoc = cloneTresDocument(change.beforeDoc);
            const { dirtyFields, isDirty } = computeRowDirtyState(
              row.baselineDoc,
              restoredDoc,
              row.isNew,
              indexRef.current,
              fallbackCls
            );
            return {
              ...row,
              doc: restoredDoc,
              dirtyFields,
              isDirty,
            };
          });
          rowsBySheetRef.current = {
            ...rowsBySheetRef.current,
            [entry.sheetId]: restoredList,
          };
        }
        setRowsBySheet((sheets) => {
          const list = sheets[entry.sheetId];
          if (!list) return sheets;
          return {
            ...sheets,
            [entry.sheetId]: list.map((row) => {
              const change = changeByPath.get(row.resPath);
              if (!change) return row;
              const restoredDoc = cloneTresDocument(change.beforeDoc);
              const { dirtyFields, isDirty } = computeRowDirtyState(
                row.baselineDoc,
                restoredDoc,
                row.isNew,
                indexRef.current,
                fallbackCls
              );
              return {
                ...row,
                doc: restoredDoc,
                dirtyFields,
                isDirty,
              };
            }),
          };
        });
      }
    },
    [resolveSheetBaseClass]
  );

  const handleUndo = useCallback(() => {
    const stack = undoStackRef.current;
    if (stack.length === 0) return;
    coalescedRedoBackupRef.current = null;
    const last = stack[stack.length - 1];
    const changeByPath = new Map(last.changes.map((c) => [c.rowResPath, c]));
    const fallbackCls = resolveSheetBaseClass(last.sheetId);

    const nextUndo = stack.slice(0, -1);
    const nextRedo = [...redoStackRef.current, last];
    undoStackRef.current = nextUndo;
    redoStackRef.current = nextRedo;
    setUndoStack(nextUndo);
    setRedoStack(nextRedo);
    setRowsBySheet((sheets) => {
      const list = sheets[last.sheetId];
      if (!list) return sheets;
      return {
        ...sheets,
        [last.sheetId]: list.map((row) => {
          const change = changeByPath.get(row.resPath);
          if (!change) return row;
          const restoredDoc = cloneTresDocument(change.beforeDoc);
          const { dirtyFields, isDirty } = computeRowDirtyState(
            row.baselineDoc,
            restoredDoc,
            row.isNew,
            indexRef.current,
            fallbackCls
          );
          return {
            ...row,
            doc: restoredDoc,
            dirtyFields,
            isDirty,
          };
        }),
      };
    });
  }, [resolveSheetBaseClass]);

  const handleRedo = useCallback(() => {
    const stack = redoStackRef.current;
    if (stack.length === 0) return;
    coalescedRedoBackupRef.current = null;
    const last = stack[stack.length - 1];
    const changeByPath = new Map(last.changes.map((c) => [c.rowResPath, c]));
    const fallbackCls = resolveSheetBaseClass(last.sheetId);

    const nextRedo = stack.slice(0, -1);
    const nextUndo = [...undoStackRef.current, last];
    redoStackRef.current = nextRedo;
    undoStackRef.current = nextUndo;
    setRedoStack(nextRedo);
    setUndoStack(nextUndo);
    setRowsBySheet((sheets) => {
      const list = sheets[last.sheetId];
      if (!list) return sheets;
      return {
        ...sheets,
        [last.sheetId]: list.map((row) => {
          const change = changeByPath.get(row.resPath);
          if (!change) return row;
          const restoredDoc = cloneTresDocument(change.afterDoc);
          const { dirtyFields, isDirty } = computeRowDirtyState(
            row.baselineDoc,
            restoredDoc,
            row.isNew,
            indexRef.current,
            fallbackCls
          );
          return {
            ...row,
            doc: restoredDoc,
            dirtyFields,
            isDirty,
          };
        }),
      };
    });
  }, [resolveSheetBaseClass]);

  // Global native browser context menu guard & Ctrl+P / Cmd+P print shortcut suppression
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      if (isEditableContextMenuTarget(e.target)) return;
      e.preventDefault();
    };
    const onKeyDownCapture = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("keydown", onKeyDownCapture, true);
    return () => {
      window.removeEventListener("contextmenu", onContextMenu);
      window.removeEventListener("keydown", onKeyDownCapture, true);
    };
  }, []);

  // Global keyboard shortcuts:
  // - Ctrl+S / Cmd+S quick save (commits active cell edit first, silent no-op if clean)
  // - Ctrl+0 reset zoom to 100%, Ctrl+= / Ctrl++ zoom in, Ctrl+- zoom out
  // - Ctrl+Z / Ctrl+Y undo / redo
  // - Esc clears active SubResource drawer target (auto-collapses if unpinned) & blurs
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const isMod = e.ctrlKey || e.metaKey;

      if (isMod && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (closeConfirmOpen || addSheetModalState.open || cloneSourceRow) {
          return;
        }
        // Step 1: Commit any active cell edit (in DataGrid or SubResourceDrawer) synchronously before saving
        commitActiveGridCellRef.current?.();
        const activeEl = document.activeElement as HTMLElement | null;
        if (
          activeEl &&
          (activeEl.tagName === "INPUT" || activeEl.tagName === "TEXTAREA")
        ) {
          activeEl.blur();
        }
        // Step 2: Queue quick save to run after React flushes any newly committed row updates
        setQuickSaveRequest((n) => n + 1);
        return;
      }

      if (isMod && (e.key === "0" || e.code === "Digit0" || e.code === "Numpad0")) {
        e.preventDefault();
        setConfig((prev) => ({ ...prev, uiScale: 1.0 }));
        notify("界面缩放已重置为 100%");
        return;
      }

      if (
        isMod &&
        (e.key === "=" || e.key === "+" || e.code === "Equal" || e.code === "NumpadAdd")
      ) {
        e.preventDefault();
        setConfig((prev) => {
          const cur = prev.uiScale || 1.0;
          const next =
            ZOOM_STEPS.find((s) => s > cur + 0.001) ??
            ZOOM_STEPS[ZOOM_STEPS.length - 1];
          notify(`界面缩放：${Math.round(next * 100)}%`);
          return { ...prev, uiScale: next };
        });
        return;
      }

      if (
        isMod &&
        (e.key === "-" || e.code === "Minus" || e.code === "NumpadSubtract")
      ) {
        e.preventDefault();
        setConfig((prev) => {
          const cur = prev.uiScale || 1.0;
          const lower = [...ZOOM_STEPS].reverse().find((s) => s < cur - 0.001);
          const next = lower ?? ZOOM_STEPS[0];
          notify(`界面缩放：${Math.round(next * 100)}%`);
          return { ...prev, uiScale: next };
        });
        return;
      }

      if (e.key === "Escape") {
        if (e.defaultPrevented || e.isComposing) return;
        if (
          !diffModalOpen &&
          !closeConfirmOpen &&
          !addSheetModalState.open &&
          !cloneSourceRow
        ) {
          setDrawerTarget(null);
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
        }
        return;
      }

      if (!isMod || e.altKey) return;
      if (e.isComposing || e.key === "Process") return;

      const lowerKey = e.key.toLowerCase();
      const isUndo = lowerKey === "z" && !e.shiftKey;
      const isRedo = lowerKey === "y" || (lowerKey === "z" && e.shiftKey);
      if (!isUndo && !isRedo) return;

      const activeEl = document.activeElement as HTMLElement | null;
      const undoAction = resolveGlobalUndoTargetAction(activeEl);
      if (undoAction === "block") return;

      e.preventDefault();
      if (undoAction === "blur_and_allow" && activeEl instanceof HTMLElement) {
        activeEl.blur();
      }

      if (isUndo) {
        handleUndo();
      } else {
        handleRedo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    handleUndo,
    handleRedo,
    notify,
    diffModalOpen,
    closeConfirmOpen,
    addSheetModalState.open,
    cloneSourceRow,
  ]);

  const allDirtyRows = useMemo(() => {
    const map = new Map<string, LoadedTresRow>();
    for (const rows of Object.values(rowsBySheet)) {
      for (const r of rows) {
        if (r.isDirty) map.set(r.resPath, r);
      }
    }
    return Array.from(map.values());
  }, [rowsBySheet]);

  const allDirtyRowsRef = useRef<LoadedTresRow[]>(allDirtyRows);
  allDirtyRowsRef.current = allDirtyRows;
  const isClosingRef = useRef(false);

  // Native Tauri window close interception (X / Alt+F4 / System Menu Close)
  useEffect(() => {
    let disposed = false;
    let unlistenFn: (() => void) | null = null;

    listenCloseRequested(() => {
      if (isClosingRef.current) return;
      if (allDirtyRowsRef.current.length === 0) {
        isClosingRef.current = true;
        forceCloseWindow().catch(() => {
          isClosingRef.current = false;
        });
        return;
      }
      setCloseConfirmOpen((prev) => (prev ? prev : true));
    })
      .then((unlisten) => {
        if (disposed) {
          unlisten();
          return;
        }
        unlistenFn = unlisten;
        setCloseGuardReady(true).catch(() => {});
      })
      .catch(() => {});

    return () => {
      disposed = true;
      unlistenFn?.();
      setCloseGuardReady(false).catch(() => {});
    };
  }, []);

  const dirtyCountBySheet = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const [sid, rows] of Object.entries(rowsBySheet)) {
      counts[sid] = rows.filter((r) => r.isDirty).length;
    }
    return counts;
  }, [rowsBySheet]);

  const rowCountBySheet = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const [sid, rows] of Object.entries(rowsBySheet)) {
      counts[sid] = rows.length;
    }
    return counts;
  }, [rowsBySheet]);

  const handleSaveSheet = async (sheet: SheetConfig) => {
    const exists = config.sheets.some((s) => s.id === sheet.id);
    const nextSheets = exists
      ? config.sheets.map((s) => (s.id === sheet.id ? sheet : s))
      : [...config.sheets, sheet];

    setConfig((prev) => ({
      ...prev,
      sheets: nextSheets,
      activeSheetId: sheet.id,
    }));
    setAddSheetModalState({ open: false });
    setDrawerTarget(null);

    if (config.projectRoot && index) {
      await loadSheetRows(config.projectRoot, sheet, index);
    }
  };

  const handleDeleteSheet = (sheetId: string) => {
    const nextSheets = config.sheets.filter((s) => s.id !== sheetId);
    setConfig((prev) => {
      const nextOrders = { ...(prev.customFileOrders ?? {}) };
      delete nextOrders[sheetId];
      const nextSorts = { ...(prev.sortModeBySheet ?? {}) };
      delete nextSorts[sheetId];
      const nextFlattened = removeSheetFlattenedFields(
        prev.flattenedFieldsBySheet,
        sheetId
      );
      return {
        ...prev,
        sheets: nextSheets,
        activeSheetId:
          prev.activeSheetId === sheetId
            ? nextSheets[0]?.id ?? null
            : prev.activeSheetId,
        customFileOrders: nextOrders,
        sortModeBySheet: nextSorts,
        flattenedFieldsBySheet: nextFlattened,
      };
    });
    setRowsBySheet((prev) => {
      const next = { ...prev };
      delete next[sheetId];
      return next;
    });
    if (activeSheet?.id === sheetId) setDrawerTarget(null);
  };

  const handleConfirmCloneRow = (newFileName: string) => {
    if (!cloneSourceRow || !activeSheet || !config.projectRoot) return;
    const clonedDoc = cloneTresDocument(cloneSourceRow.doc);
    clonedDoc.header.uid = generateGodotUid();

    const dirPrefixRes = cloneSourceRow.resPath.slice(
      0,
      cloneSourceRow.resPath.lastIndexOf("/") + 1
    );
    const newResPath = `${dirPrefixRes}${newFileName}`;
    const relFromRoot = newResPath.replace(/^res:\/\//, "");
    const sep = config.projectRoot.includes("\\") ? "\\" : "/";
    const newAbsPath = `${config.projectRoot.replace(/[\\/]+$/, "")}${sep}${relFromRoot.replace(/\//g, sep)}`;

    const dirPrefixRel = cloneSourceRow.relToDir.includes("/")
      ? cloneSourceRow.relToDir.slice(
          0,
          cloneSourceRow.relToDir.lastIndexOf("/") + 1
        )
      : "";
    const newRelToDir = `${dirPrefixRel}${newFileName}`;
    const shortFileName = newFileName.split("/").pop() ?? newFileName;

    const newRow: LoadedTresRow = {
      resPath: newResPath,
      absPath: newAbsPath,
      relToDir: newRelToDir,
      fileName: shortFileName,
      originalContent: "",
      baselineDoc: cloneTresDocument(clonedDoc),
      doc: clonedDoc,
      mtimeMs: null,
      isNew: true,
      dirtyFields: ["__new__"],
      isDirty: true,
    };

    setRowsBySheet((prev) => ({
      ...prev,
      [activeSheet.id]: [...(prev[activeSheet.id] ?? []), newRow],
    }));
    setCloneSourceRow(null);
    notify(`已克隆新建 ${shortFileName}（uid: ${clonedDoc.header.uid}）`);
  };

  const handleCopyFullTres = async (row: LoadedTresRow) => {
    try {
      const text = serializeTres(row.doc);
      await navigator.clipboard.writeText(text);
      notify(`已复制 ${row.fileName} 全文`);
    } catch {
      notify("复制剪贴板失败", true);
    }
  };

  const handleRevertRow = (row: LoadedTresRow) => {
    if (!activeSheet) return;
    const restored = cloneTresDocument(row.baselineDoc);
    const prefix = `${activeSheet.id}::${row.resPath}::`;
    setExtInlineBaselines((prev) => {
      let changed = false;
      const next: Record<string, { extPath: string; doc: TresDocument }> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (k.startsWith(prefix)) {
          changed = true;
        } else {
          next[k] = v;
        }
      }
      return changed ? next : prev;
    });
    setRowsBySheet((prev) => ({
      ...prev,
      [activeSheet.id]: (prev[activeSheet.id] ?? []).map((r) =>
        r.resPath === row.resPath
          ? { ...r, doc: restored, dirtyFields: [], isDirty: false }
          : r
      ),
    }));
    notify(`已还原 ${row.fileName}`);
  };

  const handleConfirmBatchSave = useCallback(
    async (
      files: {
        resPath: string;
        absPath: string;
        content: string;
        expectedMtimeMs: number | null;
      }[],
      forceOverwrite: boolean
    ): Promise<boolean> => {
      let res;
      try {
        res = await writeFilesAtomic(
          files.map((f) => ({
            absPath: f.absPath,
            content: f.content,
            expectedMtimeMs: f.expectedMtimeMs,
          })),
          forceOverwrite
        );
      } catch (err) {
        notify(`写入失败：${String(err)}`, true);
        return false;
      }

      if (!res.ok) {
        notify(res.error ?? "写入失败", true);
        if (res.conflicts.length > 0) {
          setDiffModalOpen(true);
        }
        return false;
      }

      const mtimeByAbs = new Map(res.written.map((w) => [w.absPath, w.mtimeMs]));
      const contentByRes = new Map(files.map((f) => [f.resPath, f.content]));
      const savedParsedByRes = new Map<string, TresDocument>();
      for (const f of files) {
        savedParsedByRes.set(f.resPath, parseTres(f.content));
      }

      setRowsBySheet((prev) => {
        const next: Record<string, LoadedTresRow[]> = {};
        for (const [sid, rows] of Object.entries(prev)) {
          next[sid] = rows.map((r) => {
            const savedContent = contentByRes.get(r.resPath);
            if (savedContent === undefined) return r;
            const savedDoc = cloneTresDocument(savedParsedByRes.get(r.resPath)!);
            return {
              ...r,
              originalContent: savedContent,
              baselineDoc: cloneTresDocument(savedDoc),
              doc: savedDoc,
              mtimeMs: mtimeByAbs.get(r.absPath) ?? r.mtimeMs,
              isNew: false,
              dirtyFields: [],
              isDirty: false,
            };
          });
        }
        return next;
      });

      setExternalTresCache((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const [resPath, savedDoc] of savedParsedByRes.entries()) {
          if (Object.prototype.hasOwnProperty.call(next, resPath)) {
            next[resPath] = cloneTresDocument(savedDoc);
            changed = true;
          }
        }
        return changed ? next : prev;
      });

      setExtInlineBaselines((prev) => {
        let changed = false;
        const next: Record<string, { extPath: string; doc: TresDocument }> = {};
        for (const [k, v] of Object.entries(prev)) {
          const parts = k.split("::");
          const rowResPath = parts[1];
          if (rowResPath && contentByRes.has(rowResPath)) {
            changed = true;
          } else {
            next[k] = v;
          }
        }
        return changed ? next : prev;
      });

      setDiffModalOpen(false);
      notify("已保存");
      return true;
    },
    [notify]
  );

  // Execute queued Ctrl+S / Cmd+S quick save AFTER React commits any freshly-blurred cell edit
  useEffect(() => {
    if (
      quickSaveRequest === 0 ||
      quickSaveRequest === lastHandledSaveReqRef.current
    ) {
      return;
    }
    lastHandledSaveReqRef.current = quickSaveRequest;
    if (isQuickSavingRef.current) return;

    const dirty = allDirtyRowsRef.current;
    if (dirty.length === 0) return; // Silent no-op when there are no unsaved changes

    isQuickSavingRef.current = true;
    const files = dirty.map((row) => ({
      resPath: row.resPath,
      absPath: row.absPath,
      content: serializeTres(row.doc),
      expectedMtimeMs: row.isNew ? null : row.mtimeMs,
    }));

    handleConfirmBatchSave(files, false).finally(() => {
      isQuickSavingRef.current = false;
    });
  }, [quickSaveRequest, handleConfirmBatchSave]);

  const handleCloseWithSave = async () => {
    if (allDirtyRows.length === 0) {
      isClosingRef.current = true;
      setCloseConfirmOpen(false);
      await forceCloseWindow().catch(() => {
        isClosingRef.current = false;
      });
      return;
    }

    const files = allDirtyRows.map((row) => ({
      resPath: row.resPath,
      absPath: row.absPath,
      content: serializeTres(row.doc),
      expectedMtimeMs: row.isNew ? null : row.mtimeMs,
    }));

    const ok = await handleConfirmBatchSave(files, false);
    if (ok) {
      isClosingRef.current = true;
      setCloseConfirmOpen(false);
      await forceCloseWindow().catch(() => {
        isClosingRef.current = false;
      });
    } else {
      // Save failed (locked file, I/O error, or external modification conflict):
      // abort closing and keep user in the editor with the error toast visible.
      setCloseConfirmOpen(false);
    }
  };

  const handleCloseWithoutSave = async () => {
    isClosingRef.current = true;
    setCloseConfirmOpen(false);
    await forceCloseWindow().catch(() => {
      isClosingRef.current = false;
    });
  };

  const drawerContext = useMemo(() => {
    if (!drawerTarget || !activeBaseClass || !index) return null;
    const row = activeRows.find((r) => r.resPath === drawerTarget.rowResPath);
    if (!row) return null;
    const rowCls = resolveRootResourceClass(row.doc, index) ?? activeBaseClass;
    const field =
      rowCls.allFields.find((f) => f.name === drawerTarget.fieldName) ??
      activeBaseClass.allFields.find((f) => f.name === drawerTarget.fieldName);
    if (!field) return null;
    if (drawerTarget.dictEntryIndex !== undefined) {
      const entries = getEffectiveDictEntries(row.doc, field);
      if (
        drawerTarget.dictEntryIndex < 0 ||
        drawerTarget.dictEntryIndex >= entries.length
      ) {
        return null;
      }
    }
    return { row, field, dictEntryIndex: drawerTarget.dictEntryIndex };
  }, [drawerTarget, activeRows, activeBaseClass, index]);

  const existingRowPaths = useMemo(
    () => new Set(activeRows.map((r) => r.resPath)),
    [activeRows]
  );

  const activeSheetDocs = useMemo(
    () => activeRows.map((r) => r.doc),
    [activeRows]
  );

  const viewMode: TableViewMode = config.viewMode ?? "transposed";
  const sidebarWidth = clampSidebarWidth(config.sidebarWidth);
  const sidebarCollapsed = !!config.sidebarCollapsed;
  const drawerPinned = !!config.drawerPinned;
  const drawerWidth = config.drawerWidth ?? 420;
  const showDrawer = !!drawerContext || drawerPinned;
  const displaySettings: DisplaySettings = {
    ...DEFAULT_DISPLAY_SETTINGS,
    ...(config.display ?? {}),
  };
  const activeProjectKey = useMemo(
    () =>
      config.projectRoot ? normalizeProjectPathKey(config.projectRoot) : "",
    [config.projectRoot]
  );
  const fieldAliases = useMemo(
    () =>
      activeProjectKey
        ? config.fieldAliasesByProject?.[activeProjectKey] ?? {}
        : {},
    [activeProjectKey, config.fieldAliasesByProject]
  );
  const groupAliases = useMemo(
    () =>
      activeProjectKey
        ? config.groupAliasesByProject?.[activeProjectKey] ?? {}
        : {},
    [activeProjectKey, config.groupAliasesByProject]
  );

  const handleDisplaySettingsChange = (patch: Partial<DisplaySettings>) => {
    setConfig((prev) => {
      const nextDisplay: DisplaySettings = {
        ...DEFAULT_DISPLAY_SETTINGS,
        ...(prev.display ?? {}),
        ...patch,
      };
      // When switching default column width preset, reset per-file manual widths so preset takes effect immediately
      let nextColWidths = prev.columnWidths ?? {};
      if (
        patch.defaultColWidth &&
        patch.defaultColWidth !== prev.display?.defaultColWidth
      ) {
        const cleaned: Record<string, number> = {};
        for (const [k, v] of Object.entries(nextColWidths)) {
          if (k === "__prop_col__" || k === "__frozen__") cleaned[k] = v;
        }
        nextColWidths = cleaned;
      }
      return {
        ...prev,
        display: nextDisplay,
        columnWidths: nextColWidths,
      };
    });
  };

  const handleRenameSheet = (sheetId: string, nextName: string) => {
    setConfig((prev) => ({
      ...prev,
      sheets: prev.sheets.map((s) =>
        s.id === sheetId
          ? { ...s, name: resolveSheetDisplayName(nextName, s.className) }
          : s
      ),
    }));
  };

  const handleSetFieldAlias = (
    definedInClass: string,
    fieldName: string,
    alias: string
  ) => {
    setConfig((prev) => {
      const projectKey = prev.projectRoot
        ? normalizeProjectPathKey(prev.projectRoot)
        : "";
      if (!projectKey) return prev;
      const byProject = { ...(prev.fieldAliasesByProject ?? {}) };
      const projectMap = { ...(byProject[projectKey] ?? {}) };
      const clsMap = { ...(projectMap[definedInClass] ?? {}) };
      if (alias) {
        clsMap[fieldName] = alias;
      } else {
        delete clsMap[fieldName];
      }
      if (Object.keys(clsMap).length > 0) {
        projectMap[definedInClass] = clsMap;
      } else {
        delete projectMap[definedInClass];
      }
      if (Object.keys(projectMap).length > 0) {
        byProject[projectKey] = projectMap;
      } else {
        delete byProject[projectKey];
      }
      return { ...prev, fieldAliasesByProject: byProject };
    });
  };

  const handleSetGroupAlias = (
    className: string,
    rawGroupName: string,
    customName: string
  ) => {
    setConfig((prev) => {
      const projectKey = prev.projectRoot
        ? normalizeProjectPathKey(prev.projectRoot)
        : "";
      if (!projectKey) return prev;
      const byProject = { ...(prev.groupAliasesByProject ?? {}) };
      const projectMap = { ...(byProject[projectKey] ?? {}) };
      const clsMap = { ...(projectMap[className] ?? {}) };
      if (customName) {
        clsMap[rawGroupName] = customName;
      } else {
        delete clsMap[rawGroupName];
      }
      if (Object.keys(clsMap).length > 0) {
        projectMap[className] = clsMap;
      } else {
        delete projectMap[className];
      }
      if (Object.keys(projectMap).length > 0) {
        byProject[projectKey] = projectMap;
      } else {
        delete byProject[projectKey];
      }
      return { ...prev, groupAliasesByProject: byProject };
    });
  };

  const ensureExternalTresLoaded = useCallback(
    (resPaths: string[]) => {
      const projectRoot = config.projectRoot;
      if (!projectRoot || resPaths.length === 0) return;

      const loadedInSheets = new Set<string>();
      for (const list of Object.values(rowsBySheetRef.current)) {
        for (const r of list) loadedInSheets.add(r.resPath);
      }

      const toLoad: string[] = [];
      for (const p of resPaths) {
        if (!p || !p.toLowerCase().endsWith(".tres")) continue;
        if (loadedInSheets.has(p)) continue;
        if (Object.prototype.hasOwnProperty.call(externalTresCacheRef.current, p)) {
          continue;
        }
        if (loadingExternalTresRef.current.has(p)) continue;
        loadingExternalTresRef.current.add(p);
        toLoad.push(p);
      }

      if (toLoad.length === 0) return;
      const session = projectSessionRef.current;

      Promise.all(
        toLoad.map(async (resPath) => {
          const text = await readProjectTresText(projectRoot, resPath);
          let parsed: TresDocument | null = null;
          if (text !== null) {
            try {
              parsed = parseTres(text);
            } catch {
              parsed = null;
            }
          }
          return [resPath, parsed] as const;
        })
      ).then((entries) => {
        for (const [resPath] of entries) {
          loadingExternalTresRef.current.delete(resPath);
        }
        if (projectSessionRef.current !== session) return;
        setExternalTresCache((prev) => {
          const next = { ...prev };
          for (const [resPath, parsed] of entries) {
            next[resPath] = parsed;
          }
          return next;
        });
      });
    },
    [config.projectRoot]
  );

  const handleRecordExtInlineBaseline = useCallback(
    (
      rowResPath: string,
      parentFieldName: string,
      subResourceId: string,
      extPath: string,
      extDoc: TresDocument
    ) => {
      if (!activeSheet) return;
      const key = `${activeSheet.id}::${rowResPath}::${parentFieldName}::${subResourceId}`;
      setExtInlineBaselines((prev) => ({
        ...prev,
        [key]: { extPath, doc: cloneTresDocument(extDoc) },
      }));
    },
    [activeSheet]
  );

  const handleSelectSheet = useCallback((sheetId: string) => {
    commitActiveGridCellRef.current?.();
    setConfig((prev) =>
      prev.activeSheetId === sheetId ? prev : { ...prev, activeSheetId: sheetId }
    );
    setDrawerTarget(null);
    setSubDirFilter("__ALL__");
  }, []);

  const handleNavigateToExternalResource = useCallback(
    (targetSheetId: string, targetResPath: string) => {
      const targetSheet = config.sheets.find((s) => s.id === targetSheetId);
      if (!targetSheet) return;

      handleSelectSheet(targetSheetId);
      setFileSearchQuery("");

      if (
        !rowsBySheetRef.current[targetSheetId] &&
        config.projectRoot &&
        indexRef.current
      ) {
        loadSheetRows(config.projectRoot, targetSheet, indexRef.current);
      }

      setLocateTarget({
        sheetId: targetSheetId,
        resPath: targetResPath,
        token: ++locateTokenRef.current,
      });
    },
    [config.sheets, config.projectRoot, handleSelectSheet, loadSheetRows]
  );

  const handleSetFieldFlattened = useCallback(
    (sheetId: string, fieldName: string, flattened: boolean) => {
      setConfig((prev) => {
        const nextFlattened = setSheetFlattenedField(
          prev.flattenedFieldsBySheet,
          sheetId,
          fieldName,
          flattened
        );
        if (nextFlattened === prev.flattenedFieldsBySheet) return prev;
        return {
          ...prev,
          flattenedFieldsBySheet: nextFlattened,
        };
      });
    },
    []
  );

  const activeSheetFlattenedFields = useMemo(
    () =>
      activeSheet ? config.flattenedFieldsBySheet?.[activeSheet.id] ?? {} : {},
    [activeSheet, config.flattenedFieldsBySheet]
  );

  const activeSheetExtInlineBaselines = useMemo(() => {
    if (!activeSheet) return {};
    const prefix = `${activeSheet.id}::`;
    const result: Record<string, { extPath: string; doc: TresDocument }> = {};
    for (const [k, v] of Object.entries(extInlineBaselines)) {
      if (k.startsWith(prefix)) {
        result[k.slice(prefix.length)] = v;
      }
    }
    return result;
  }, [activeSheet, extInlineBaselines]);

  return (
    <div className="w-screen h-screen overflow-hidden flex bg-[#18181b] text-[#e4e4e7]">
      {/* Resizable & Collapsible Left Sidebar */}
      {!sidebarCollapsed && (
        <Sidebar
          projectRoot={config.projectRoot}
          projectName={projectName}
          index={index}
          sheets={config.sheets}
          activeSheetId={config.activeSheetId}
          dirtyCountBySheet={dirtyCountBySheet}
          rowCountBySheet={rowCountBySheet}
          scanning={scanning}
          width={sidebarWidth}
          onResizeWidth={(nextWidth) =>
            setConfig((prev) => ({
              ...prev,
              sidebarWidth: clampSidebarWidth(nextWidth),
            }))
          }
          onPickProject={handlePickProject}
          onRefreshProject={() => {
            if (config.projectRoot) {
              scanAndIndexProject(config.projectRoot, config.sheets);
            }
          }}
          onCloseProject={handleCloseProject}
          onSelectSheet={(sheetId) => {
            setLocateTarget(null);
            handleSelectSheet(sheetId);
          }}
          onAddSheet={() => setAddSheetModalState({ open: true, editing: null })}
          onEditSheet={(sheet) =>
            setAddSheetModalState({ open: true, editing: sheet })
          }
          onRenameSheet={handleRenameSheet}
          onDeleteSheet={handleDeleteSheet}
          onReorderSheets={handleReorderSheets}
        />
      )}

      {/* Main Column — strict min-w-0 so Toolbar & DataGrid never overflow viewport */}
      <div className="flex-1 min-w-0 h-full flex flex-col overflow-hidden">
        {activeSheet && activeBaseClass && index ? (
          <>
            <Toolbar
              sidebarCollapsed={sidebarCollapsed}
              onToggleSidebar={() =>
                setConfig((prev) => ({
                  ...prev,
                  sidebarCollapsed: !prev.sidebarCollapsed,
                }))
              }
              sheetName={activeSheet.name}
              className={activeSheet.className}
              viewMode={viewMode}
              onToggleViewMode={() =>
                setConfig((prev) => ({
                  ...prev,
                  viewMode:
                    (prev.viewMode ?? "transposed") === "transposed"
                      ? "classic"
                      : "transposed",
                }))
              }
              fileSearchQuery={fileSearchQuery}
              onFileSearchChange={setFileSearchQuery}
              fieldSearchQuery={fieldSearchQuery}
              onFieldSearchChange={setFieldSearchQuery}
              fieldSearchGroupOnly={fieldSearchGroupOnly}
              onToggleFieldSearchGroupOnly={() =>
                setFieldSearchGroupOnly((v) => !v)
              }
              subDirFilter={subDirFilter}
              subDirOptions={subDirOptions}
              onSubDirFilterChange={setSubDirFilter}
              sortMode={sortMode}
              onSortModeChange={handleSortModeChange}
              canUndo={undoStack.length > 0}
              canRedo={redoStack.length > 0}
              onUndo={handleUndo}
              onRedo={handleRedo}
              uiScale={config.uiScale}
              onUiScaleChange={(uiScale) =>
                setConfig((prev) => ({ ...prev, uiScale }))
              }
              displaySettings={displaySettings}
              onDisplaySettingsChange={handleDisplaySettingsChange}
              totalDirtyCount={allDirtyRows.length}
              onOpenDiffModal={() => setDiffModalOpen(true)}
            />

            {/* Main Split: Non-overlay Flex Table + Resizable Right Drawer */}
            <div
              style={
                {
                  "--ts-font-size": `${displaySettings.fontSize}px`,
                } as React.CSSProperties
              }
              className="flex-1 min-h-0 min-w-0 flex overflow-hidden"
            >
              <DataGrid
                projectRoot={config.projectRoot}
                sheetId={activeSheet.id}
                viewMode={viewMode}
                displaySettings={displaySettings}
                fieldAliases={fieldAliases}
                groupAliases={groupAliases}
                fileSearchQuery={fileSearchQuery}
                fieldSearchQuery={fieldSearchQuery}
                fieldSearchGroupOnly={fieldSearchGroupOnly}
                baseClass={activeBaseClass}
                rows={displayedRows}
                sheets={config.sheets}
                rowsBySheet={rowsBySheet}
                externalTresCache={externalTresCache}
                extInlineBaselines={activeSheetExtInlineBaselines}
                locateTarget={
                  locateTarget && locateTarget.sheetId === activeSheet.id
                    ? locateTarget
                    : null
                }
                index={index}
                columnWidths={config.columnWidths ?? {}}
                collapsedGroups={config.collapsedGroups ?? {}}
                flattenedFields={activeSheetFlattenedFields}
                selectedDrawerCell={drawerTarget}
                disableKeyboardScroll={
                  diffModalOpen ||
                  closeConfirmOpen ||
                  addSheetModalState.open ||
                  !!cloneSourceRow
                }
                onColumnWidthChange={(colKey, width) =>
                  setConfig((prev) => ({
                    ...prev,
                    columnWidths: {
                      ...(prev.columnWidths ?? {}),
                      [colKey]: width,
                    },
                  }))
                }
                onSetFieldFlattened={handleSetFieldFlattened}
                onReorderRows={handleReorderRows}
                onToggleGroup={(groupKey) =>
                  setConfig((prev) => ({
                    ...prev,
                    collapsedGroups: {
                      ...(prev.collapsedGroups ?? {}),
                      [groupKey]: !(prev.collapsedGroups ?? {})[groupKey],
                    },
                  }))
                }
                onExpandGroup={(groupKey) =>
                  setConfig((prev) => {
                    if (!prev.collapsedGroups?.[groupKey]) return prev;
                    const nextCollapsed = { ...prev.collapsedGroups };
                    delete nextCollapsed[groupKey];
                    return {
                      ...prev,
                      collapsedGroups: nextCollapsed,
                    };
                  })
                }
                onSetFieldAlias={handleSetFieldAlias}
                onSetGroupAlias={handleSetGroupAlias}
                onUpdateRowDoc={handleUpdateRowDoc}
                onBatchUpdateRowDocs={handleBatchUpdateRowDocs}
                onFinishCoalescedEdit={handleFinishCoalescedEdit}
                onOpenSubResourceDrawer={(
                  rowResPath,
                  fieldName,
                  dictEntryIndex
                ) =>
                  setDrawerTarget({ rowResPath, fieldName, dictEntryIndex })
                }
                onSelectNonSubResource={() => setDrawerTarget(null)}
                onCloneRow={(row) => setCloneSourceRow(row)}
                onCopyFullTres={handleCopyFullTres}
                onRevertRow={handleRevertRow}
                onNotify={notify}
                onEnsureExternalTresLoaded={ensureExternalTresLoaded}
                onRecordExtInlineBaseline={handleRecordExtInlineBaseline}
                onNavigateToExternalResource={handleNavigateToExternalResource}
                cellClipboardRef={cellClipboardRef}
                onRegisterCommitActiveCell={handleRegisterCommitActiveCell}
              />

              {showDrawer && (
                <SubResourceDrawer
                  projectRoot={config.projectRoot}
                  context={
                    drawerContext
                      ? {
                          fileName: drawerContext.row.fileName,
                          field: drawerContext.field,
                          doc: drawerContext.row.doc,
                          dictEntryIndex: drawerContext.dictEntryIndex,
                        }
                      : null
                  }
                  index={index}
                  sheetDocs={activeSheetDocs}
                  fieldAliases={fieldAliases}
                  aliasDisplayMode={displaySettings.aliasDisplayMode}
                  width={drawerWidth}
                  pinned={drawerPinned}
                  onResizeWidth={(nextW) =>
                    setConfig((prev) => ({ ...prev, drawerWidth: nextW }))
                  }
                  onTogglePin={() =>
                    setConfig((prev) => ({
                      ...prev,
                      drawerPinned: !prev.drawerPinned,
                    }))
                  }
                  onUpdateDoc={(nextDoc, dirtyField) => {
                    if (!drawerContext) return;
                    handleUpdateRowDoc(
                      drawerContext.row.resPath,
                      nextDoc,
                      dirtyField
                    );
                  }}
                  onClose={() => {
                    setDrawerTarget(null);
                    setConfig((prev) => ({ ...prev, drawerPinned: false }));
                  }}
                />
              )}
            </div>
          </>
        ) : (
          /* Minimal Empty State */
          <div className="relative flex-1 min-w-0 flex flex-col items-center justify-center p-8 text-center bg-[#18181b]">
            {sidebarCollapsed && (
              <button
                type="button"
                onClick={() =>
                  setConfig((prev) => ({ ...prev, sidebarCollapsed: false }))
                }
                data-tooltip="展开侧边栏"
                aria-label="展开侧边栏"
                className="absolute top-[7px] left-[7px] h-7 w-7 rounded-md bg-[#242428] hover:bg-[#2c2c34] active:bg-[#32323b] border border-[#34343c] hover:border-[#3c3c46] text-[#9a9aa6] hover:text-[#f4f4f5] flex items-center justify-center transition-colors"
              >
                <PanelLeftOpen className="w-4 h-4" />
              </button>
            )}
            <AppLogo className="w-12 h-12 mb-3.5 drop-shadow-md" />
            <h1 className="text-sm font-semibold text-[#e4e4e7]">
              TresSheet
            </h1>
            <div className="mt-4">
              {!config.projectRoot ? (
                <button
                  type="button"
                  onClick={handlePickProject}
                  className="px-4 py-2 rounded-md bg-[#5c85d6] hover:bg-[#6b91dd] text-xs font-medium text-white flex items-center gap-2 transition-colors"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  选择 Godot 项目目录
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!index}
                  onClick={() =>
                    setAddSheetModalState({ open: true, editing: null })
                  }
                  className="px-4 py-2 rounded-md bg-[#5c85d6] hover:bg-[#6b91dd] text-xs font-medium text-white flex items-center gap-2 disabled:opacity-40 transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  新建配表
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Modals */}
      {addSheetModalState.open && config.projectRoot && index && (
        <AddSheetModal
          projectRoot={config.projectRoot}
          index={index}
          subdirs={subdirs}
          initialSheet={addSheetModalState.editing}
          onSave={handleSaveSheet}
          onClose={() => setAddSheetModalState({ open: false })}
        />
      )}

      {cloneSourceRow && (
        <CloneRowModal
          sourceRow={cloneSourceRow}
          existingPaths={existingRowPaths}
          onConfirm={handleConfirmCloneRow}
          onClose={() => setCloneSourceRow(null)}
        />
      )}

      {diffModalOpen && (
        <DiffSaveModal
          dirtyRows={allDirtyRows}
          onClose={() => setDiffModalOpen(false)}
          onConfirmSave={handleConfirmBatchSave}
          onNotify={(m) => notify(m)}
        />
      )}

      {closeConfirmOpen && (
        <CloseConfirmModal
          dirtyCount={allDirtyRows.length}
          onSaveAndClose={handleCloseWithSave}
          onDiscardAndClose={handleCloseWithoutSave}
          onCancel={() => setCloseConfirmOpen(false)}
        />
      )}

      {/* Understated Toast */}
      {toast && (
        <div
          className={`fixed bottom-4 right-4 z-[70] px-3.5 py-2 rounded-md border shadow-lg text-xs font-medium ${
            toast.isError
              ? "bg-[#2b1e20] border-[#6e3a40] text-[#f0b4b4]"
              : "bg-[#242428] border-[#3a3a44] text-[#e4e4e7]"
          }`}
        >
          {toast.msg}
        </div>
      )}
      {/* Unified Dark Custom Tooltip Host */}
      <GlobalTooltipHost />
    </div>
  );
};

export default App;
