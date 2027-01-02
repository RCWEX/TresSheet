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
import {
  appendLocalizationCsvRow,
  buildProjectLocalizationIndex,
  buildRegisteredCsvPriorityMap,
  cloneParsedLocalizationCsv,
  computeCsvDirtyState,
  detectAndParseLocalizationCsv,
  reconcileCsvRawRecordsWithBaseline,
  serializeLocalizationCsv,
  updateLocalizationCsvCell,
} from "./godot/localizationCsv";
import { GdProjectIndex, TresDocument } from "./godot/types";
import {
  checkFileMtimes,
  clearImageCache,
  fingerprintGodotProject,
  forceCloseWindow,
  listSubdirectories,
  listenCloseRequested,
  loadWorkspaceConfig,
  pickDirectoryDialog,
  readProjectTresText,
  readTextFile,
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
  LoadedLocalizationCsv,
  LoadedTresRow,
  ProjectFileStamp,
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
  isActiveElementTextEditing,
  isEditableContextMenuTarget,
  resolveGlobalUndoTargetAction,
} from "./utils/editableTarget";
import {
  canRunFocusAutoRefresh,
  createFocusRefreshScheduler,
  diffProjectFingerprintChangedPaths,
  FOCUS_AUTO_REFRESH_DEBOUNCE_MS,
  hasBlockingDomOverlay,
  hasProjectFingerprintChanged,
  hasRelevantTransientReadError,
  hasValidGdResourceHeader,
  nativeDialogFocusGuard,
  normalizeSheetDirResPrefix,
  patchProjectFingerprint,
  shouldInterceptInvalidTresFile,
} from "./utils/focusAutoRefresh";
import {
  removeSheetFlattenedFields,
  sanitizeFlattenedFieldsBySheet,
  setSheetFlattenedField,
} from "./utils/flattenedFields";
import {
  CellUpdateHistoryOptions,
  CoalescedEditFinishMode,
  HistoryEntry,
  invalidateCsvHistoryEntries,
  popCoalescedHistoryEntry,
  pushOrMergeHistoryEntry,
  RowHistoryChange,
  sealCoalescedHistoryEntry,
} from "./utils/editHistory";
import {
  normalizeProjectPathKey,
  resolveProjectAliasesWithMigration,
} from "./utils/projectAliases";
import { Sidebar } from "./components/Sidebar";
import { Toolbar, ZOOM_STEPS } from "./components/Toolbar";
import { DataGrid } from "./components/DataGrid";
import { CellLocalizationContext } from "./components/CellEditor";
import {
  LocalizationPopover,
  LocalizationPopoverAnchorRect,
  LocalizationPopoverTarget,
} from "./components/LocalizationPopover";
import { SubResourceDrawer } from "./components/SubResourceDrawer";
import { BatchSaveFilePayload, DiffSaveModal } from "./components/DiffSaveModal";
import { AddSheetModal } from "./components/AddSheetModal";
import { CloneRowModal } from "./components/CloneRowModal";
import { CloseConfirmModal } from "./components/CloseConfirmModal";
import { GlobalTooltipHost } from "./components/GlobalTooltipHost";
import { UiLanguageSwitcher } from "./components/UiLanguageSwitcher";
import {
  isUiLocale,
  localizeBackendError,
  t as i18nT,
  tPlural as i18nTPlural,
  UiLocale,
  useI18n,
} from "./i18n";

function parseScriptClassFromHeaderLine(firstLine: string): string | undefined {
  const m = /script_class="([^"]+)"/.exec(firstLine);
  return m ? m[1] : undefined;
}

function parseResourceTypeFromHeaderLine(firstLine: string): string | undefined {
  const m = /\btype="([^"]+)"/.exec(firstLine);
  return m ? m[1] : undefined;
}

export const App: React.FC = () => {
  const { setLocale: setUiLocale, t } = useI18n();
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
    activeLocaleByProject: {},
  });
  const [configLoaded, setConfigLoaded] = useState(false);

  const [projectName, setProjectName] = useState("Godot Project");
  const [index, setIndex] = useState<GdProjectIndex | null>(null);
  const [subdirs, setSubdirs] = useState<string[]>([]);
  const [scanning, setScanning] = useState(false);
  const scanningRef = useRef(false);
  scanningRef.current = scanning;
  const projectSessionRef = useRef(0);
  const projectRootRef = useRef<string | null>(config.projectRoot);
  projectRootRef.current = config.projectRoot;
  const projectFingerprintRef = useRef<ProjectFileStamp[] | null>(null);

  const [rowsBySheet, setRowsBySheet] = useState<Record<string, LoadedTresRow[]>>(
    {}
  );
  const [localizationCsvs, setLocalizationCsvs] = useState<
    Record<string, LoadedLocalizationCsv>
  >({});
  const localizationCsvsRef = useRef<Record<string, LoadedLocalizationCsv>>(
    localizationCsvs
  );
  localizationCsvsRef.current = localizationCsvs;
  const registeredCsvPriorityRef = useRef<Map<string, number>>(new Map());
  const [locPopoverTarget, setLocPopoverTarget] =
    useState<LocalizationPopoverTarget | null>(null);
  const lastAppendCsvResPathRef = useRef<string | null>(null);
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
  const [pendingUnsavedAction, setPendingUnsavedAction] = useState<
    | null
    | "close_window"
    | "close_project"
    | { type: "switch_project"; dir: string }
  >(null);
  const closeConfirmOpen = pendingUnsavedAction !== null;
  const [addSheetModalState, setAddSheetModalState] = useState<{
    open: boolean;
    editing?: SheetConfig | null;
  }>({ open: false });
  const [cloneSourceRow, setCloneSourceRow] = useState<LoadedTresRow | null>(
    null
  );
  const hasOpenModalOrPopoverRef = useRef(false);
  hasOpenModalOrPopoverRef.current =
    diffModalOpen ||
    closeConfirmOpen ||
    addSheetModalState.open ||
    Boolean(cloneSourceRow) ||
    Boolean(locPopoverTarget);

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
  const isSavingFilesRef = useRef(false);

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

  const handleUiLanguageChange = useCallback(
    (next: UiLocale) => {
      setUiLocale(next);
      setConfig((prev) =>
        prev.uiLanguage === next ? prev : { ...prev, uiLanguage: next }
      );
    },
    [setUiLocale]
  );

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
        notify(
          i18nT("app.toast.loadSheetFailed", {
            name: sheet.name,
            error: localizeBackendError(err),
          }),
          true
        );
      }
    },
    [notify]
  );

  const scanAndIndexProject = useCallback(
    async (
      projectRoot: string,
      sheetsToLoad: SheetConfig[],
      options?: {
        preserveDirtyCsvs?: boolean;
        mode?: "manual" | "auto_focus";
        changedResPaths?: ReadonlySet<string>;
      }
    ) => {
      const mode = options?.mode ?? "manual";
      const preserveDirtyCsvs = Boolean(options?.preserveDirtyCsvs);

      if (mode === "auto_focus") {
        // Staged atomic refresh: zero setState calls until every read, parse,
        // integrity check, and post-async guard succeeds. On any failure, abort
        // silently without mutating state or fingerprint so next focus retries.
        const session = projectSessionRef.current;
        const loadedSheetIds = new Set(Object.keys(rowsBySheetRef.current));
        const sheetsToReload = sheetsToLoad.filter((s) =>
          loadedSheetIds.has(s.id)
        );
        const loadedSheetDirPrefixes = sheetsToReload.map((s) =>
          normalizeSheetDirResPrefix(s.dirRelPath)
        );
        const loadedRowResPaths = new Set<string>();
        for (const rows of Object.values(rowsBySheetRef.current)) {
          for (const r of rows) loadedRowResPaths.add(r.resPath);
        }
        const loadedCsvResPaths = new Set<string>(
          Object.keys(localizationCsvsRef.current)
        );

        try {
          const [scan, dirs, sheetFilesList] = await Promise.all([
            scanGodotProject(projectRoot),
            listSubdirectories(projectRoot),
            Promise.all(
              sheetsToReload.map(async (sheet) => ({
                sheet,
                files: await readTresFilesInDir(projectRoot, sheet.dirRelPath),
              }))
            ),
          ]);
          if (projectSessionRef.current !== session) return;

          const effectiveChangedPaths =
            options?.changedResPaths ??
            diffProjectFingerprintChangedPaths(
              projectFingerprintRef.current,
              scan.fileStamps ?? []
            );

          if (
            hasRelevantTransientReadError(scan.readErrors, {
              loadedSheetDirPrefixes,
              loadedCsvResPaths,
              changedResPaths: effectiveChangedPaths,
            })
          ) {
            return;
          }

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

          const priorityMap = buildRegisteredCsvPriorityMap(
            scan.registeredTranslations ?? []
          );
          const prevCsvMap = preserveDirtyCsvs
            ? localizationCsvsRef.current
            : {};
          const nextCsvMap: Record<string, LoadedLocalizationCsv> = {};
          const reloadedCleanPaths = new Set<string>();

          for (const csvFile of scan.csvFiles ?? []) {
            const parsed = detectAndParseLocalizationCsv(csvFile, priorityMap);
            if (!parsed) continue;
            const prev = prevCsvMap[csvFile.resPath];
            if (preserveDirtyCsvs && prev && prev.isDirty) {
              nextCsvMap[csvFile.resPath] = {
                ...prev,
                doc: {
                  ...prev.doc,
                  isRegistered: parsed.isRegistered,
                  priority: parsed.priority,
                },
                baselineDoc: {
                  ...prev.baselineDoc,
                  isRegistered: parsed.isRegistered,
                  priority: parsed.priority,
                },
              };
              continue;
            }
            if (
              preserveDirtyCsvs &&
              prev &&
              !prev.isDirty &&
              prev.mtimeMs !== csvFile.mtimeMs
            ) {
              reloadedCleanPaths.add(csvFile.resPath);
            }
            nextCsvMap[csvFile.resPath] = {
              resPath: csvFile.resPath,
              absPath: csvFile.absPath,
              fileName: parsed.fileName,
              originalContent: csvFile.content,
              baselineDoc: cloneParsedLocalizationCsv(parsed),
              doc: parsed,
              mtimeMs: csvFile.mtimeMs,
              isDirty: false,
              dirtyLocalesByKey: {},
            };
          }

          const stagedRowsBySheet: Record<string, LoadedTresRow[]> = {};
          for (const { sheet, files } of sheetFilesList) {
            const rows: LoadedTresRow[] = [];
            for (const f of files) {
              if (
                shouldInterceptInvalidTresFile(f.resPath, f.content, {
                  loadedRowResPaths,
                  changedResPaths: effectiveChangedPaths,
                })
              ) {
                return;
              }
              if (!hasValidGdResourceHeader(f.content)) {
                continue;
              }
              let doc: TresDocument;
              try {
                doc = parseTres(f.content);
              } catch {
                if (
                  loadedRowResPaths.has(f.resPath) ||
                  effectiveChangedPaths.has(f.resPath)
                ) {
                  return;
                }
                continue;
              }
              const rootCls = resolveRootResourceClass(doc, gdIndex);
              const candidateClass =
                rootCls?.className ?? doc.header.scriptClass;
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
            stagedRowsBySheet[sheet.id] = rows;
          }

          // Re-verify session and all live guards right before atomic commit
          if (projectSessionRef.current !== session) return;
          const stillSafe = canRunFocusAutoRefresh({
            hasProject: Boolean(projectRootRef.current && indexRef.current),
            isScanning: scanningRef.current,
            isSaving: isQuickSavingRef.current || isSavingFilesRef.current,
            dirtyRowCount: allDirtyRowsRef.current.length,
            dirtyCsvCount: allDirtyCsvsRef.current.length,
            isTextEditing: isActiveElementTextEditing(document.activeElement),
            hasOpenModalOrPopover:
              hasOpenModalOrPopoverRef.current ||
              hasBlockingDomOverlay(document),
            isNativeDialogSuppressed: nativeDialogFocusGuard.isSuppressed(),
          });
          if (!stillSafe) return;

          // Atomic commit
          clearImageCache();
          loadingExternalTresRef.current.clear();
          setExternalTresCache({});
          setExtInlineBaselines({});
          setProjectName(scan.projectName);
          setIndex(gdIndex);
          registeredCsvPriorityRef.current = priorityMap;
          localizationCsvsRef.current = nextCsvMap;
          setLocalizationCsvs(nextCsvMap);

          if (reloadedCleanPaths.size > 0) {
            const nextUndo = invalidateCsvHistoryEntries(
              undoStackRef.current,
              reloadedCleanPaths
            );
            const nextRedo = invalidateCsvHistoryEntries(
              redoStackRef.current,
              reloadedCleanPaths
            );
            if (nextUndo !== undoStackRef.current) {
              undoStackRef.current = nextUndo;
              setUndoStack(nextUndo);
            }
            if (nextRedo !== redoStackRef.current) {
              redoStackRef.current = nextRedo;
              setRedoStack(nextRedo);
            }
            if (coalescedRedoBackupRef.current) {
              coalescedRedoBackupRef.current = {
                ...coalescedRedoBackupRef.current,
                redoStack: invalidateCsvHistoryEntries(
                  coalescedRedoBackupRef.current.redoStack,
                  reloadedCleanPaths
                ),
              };
            }
          }

          const nextLocIndex = buildProjectLocalizationIndex(
            Object.values(nextCsvMap).map((c) => c.doc)
          );
          const projKey = normalizeProjectPathKey(projectRoot);
          setConfig((prev) => {
            const savedLoc = prev.activeLocaleByProject?.[projKey];
            if (
              savedLoc &&
              !nextLocIndex.availableLocales.includes(savedLoc)
            ) {
              return {
                ...prev,
                activeLocaleByProject: {
                  ...(prev.activeLocaleByProject ?? {}),
                  [projKey]: null,
                },
              };
            }
            return prev;
          });

          setSubdirs(dirs);
          setRowsBySheet((prev) => {
            const next: Record<string, LoadedTresRow[]> = {};
            for (const [sid, rows] of Object.entries(prev)) {
              next[sid] = Object.prototype.hasOwnProperty.call(
                stagedRowsBySheet,
                sid
              )
                ? stagedRowsBySheet[sid]
                : rows;
            }
            rowsBySheetRef.current = next;
            return next;
          });

          projectFingerprintRef.current = scan.fileStamps ?? null;
          notify(i18nT("app.toast.autoSyncedExternal"));
        } catch {
          // Silent discard on transient I/O or parse errors
        }
        return;
      }

      const session = ++projectSessionRef.current;
      setScanning(true);
      clearImageCache();
      loadingExternalTresRef.current.clear();
      setExternalTresCache({});
      setExtInlineBaselines({});
      setLocateTarget(null);
      setLocPopoverTarget(null);
      try {
        const scan = await scanGodotProject(projectRoot);
        if (projectSessionRef.current !== session) return;
        projectFingerprintRef.current = scan.fileStamps ?? null;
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

        // Parse and strictly classify Godot localization CSV files
        const priorityMap = buildRegisteredCsvPriorityMap(
          scan.registeredTranslations ?? []
        );
        registeredCsvPriorityRef.current = priorityMap;
        const prevCsvMap = preserveDirtyCsvs ? localizationCsvsRef.current : {};
        const nextCsvMap: Record<string, LoadedLocalizationCsv> = {};
        const reloadedCleanPaths = new Set<string>();

        for (const csvFile of scan.csvFiles ?? []) {
          const parsed = detectAndParseLocalizationCsv(csvFile, priorityMap);
          if (!parsed) continue;
          const prev = prevCsvMap[csvFile.resPath];
          if (preserveDirtyCsvs && prev && prev.isDirty) {
            nextCsvMap[csvFile.resPath] = {
              ...prev,
              doc: {
                ...prev.doc,
                isRegistered: parsed.isRegistered,
                priority: parsed.priority,
              },
              baselineDoc: {
                ...prev.baselineDoc,
                isRegistered: parsed.isRegistered,
                priority: parsed.priority,
              },
            };
            continue;
          }
          if (
            preserveDirtyCsvs &&
            prev &&
            !prev.isDirty &&
            prev.mtimeMs !== csvFile.mtimeMs
          ) {
            reloadedCleanPaths.add(csvFile.resPath);
          }
          nextCsvMap[csvFile.resPath] = {
            resPath: csvFile.resPath,
            absPath: csvFile.absPath,
            fileName: parsed.fileName,
            originalContent: csvFile.content,
            baselineDoc: cloneParsedLocalizationCsv(parsed),
            doc: parsed,
            mtimeMs: csvFile.mtimeMs,
            isDirty: false,
            dirtyLocalesByKey: {},
          };
        }

        localizationCsvsRef.current = nextCsvMap;
        setLocalizationCsvs(nextCsvMap);

        if (reloadedCleanPaths.size > 0) {
          const nextUndo = invalidateCsvHistoryEntries(
            undoStackRef.current,
            reloadedCleanPaths
          );
          const nextRedo = invalidateCsvHistoryEntries(
            redoStackRef.current,
            reloadedCleanPaths
          );
          if (nextUndo !== undoStackRef.current) {
            undoStackRef.current = nextUndo;
            setUndoStack(nextUndo);
          }
          if (nextRedo !== redoStackRef.current) {
            redoStackRef.current = nextRedo;
            setRedoStack(nextRedo);
          }
          if (coalescedRedoBackupRef.current) {
            coalescedRedoBackupRef.current = {
              ...coalescedRedoBackupRef.current,
              redoStack: invalidateCsvHistoryEntries(
                coalescedRedoBackupRef.current.redoStack,
                reloadedCleanPaths
              ),
            };
          }
        }

        // Fallback persisted activeLocale to null if no longer present in scanned localization CSVs
        const nextLocIndex = buildProjectLocalizationIndex(
          Object.values(nextCsvMap).map((c) => c.doc)
        );
        const projKey = normalizeProjectPathKey(projectRoot);
        setConfig((prev) => {
          const savedLoc = prev.activeLocaleByProject?.[projKey];
          if (
            savedLoc &&
            !nextLocIndex.availableLocales.includes(savedLoc)
          ) {
            return {
              ...prev,
              activeLocaleByProject: {
                ...(prev.activeLocaleByProject ?? {}),
                [projKey]: null,
              },
            };
          }
          return prev;
        });

        const dirs = await listSubdirectories(projectRoot);
        if (projectSessionRef.current !== session) return;
        setSubdirs(dirs);

        await Promise.all(
          sheetsToLoad.map((s) =>
            loadSheetRows(projectRoot, s, gdIndex, session)
          )
        );
        if (projectSessionRef.current !== session) return;

        const resourceCount = Object.values(gdIndex.classes).filter(
          (c) => c.isResource
        ).length;
        notify(
          i18nTPlural(
            resourceCount,
            "app.toast.projectIndexedOne",
            "app.toast.projectIndexed",
            { name: scan.projectName }
          )
        );
      } catch (err) {
        if (projectSessionRef.current !== session) return;
        notify(
          i18nT("app.toast.scanProjectFailed", {
            error: localizeBackendError(err),
          }),
          true
        );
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
          const savedUiLang = isUiLocale(saved.uiLanguage)
            ? saved.uiLanguage
            : undefined;
          if (savedUiLang) {
            setUiLocale(savedUiLang);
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
            activeLocaleByProject: saved.activeLocaleByProject ?? {},
            ...(savedUiLang ? { uiLanguage: savedUiLang } : {}),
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
  }, [scanAndIndexProject, setUiLocale]);

  const executeSwitchProject = useCallback(
    async (dir: string) => {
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
        projectFingerprintRef.current = null;
        setRowsBySheet({});
        localizationCsvsRef.current = {};
        setLocalizationCsvs({});
        registeredCsvPriorityRef.current = new Map();
        setLocPopoverTarget(null);
        lastAppendCsvResPathRef.current = null;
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
      await scanAndIndexProject(dir, nextSheets, {
        preserveDirtyCsvs: isSame,
      });
    },
    [config, scanAndIndexProject]
  );

  const handlePickProject = async () => {
    const dir = await pickDirectoryDialog(
      i18nT("app.pickProjectTitle"),
      config.projectRoot ?? undefined
    );
    if (!dir) return;
    const isSame =
      config.projectRoot !== null &&
      normalizeProjectPathKey(dir) ===
        normalizeProjectPathKey(config.projectRoot);
    if (
      !isSame &&
      allDirtyRowsRef.current.length + allDirtyCsvsRef.current.length > 0
    ) {
      setPendingUnsavedAction({ type: "switch_project", dir });
      return;
    }
    await executeSwitchProject(dir);
  };

  const executeCloseProject = useCallback(() => {
    projectSessionRef.current += 1;
    projectFingerprintRef.current = null;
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
    localizationCsvsRef.current = {};
    setLocalizationCsvs({});
    registeredCsvPriorityRef.current = new Map();
    setLocPopoverTarget(null);
    lastAppendCsvResPathRef.current = null;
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

  const handleCloseProject = useCallback(() => {
    if (allDirtyRowsRef.current.length + allDirtyCsvsRef.current.length > 0) {
      setPendingUnsavedAction("close_project");
      return;
    }
    executeCloseProject();
  }, [executeCloseProject]);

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

  const orderedLocalizationCsvs = useMemo(() => {
    return Object.values(localizationCsvs).sort((a, b) => {
      if (a.doc.priority !== b.doc.priority) {
        return a.doc.priority - b.doc.priority;
      }
      return a.resPath.localeCompare(b.resPath);
    });
  }, [localizationCsvs]);

  const localizationIndex = useMemo(
    () =>
      buildProjectLocalizationIndex(orderedLocalizationCsvs.map((c) => c.doc)),
    [orderedLocalizationCsvs]
  );

  const dirtyLocalesByKey = useMemo(() => {
    const map: Record<string, string[]> = {};
    for (const [key, entry] of Object.entries(localizationIndex.entriesByKey)) {
      const ownerCsv = localizationCsvs[entry.csvResPath];
      const dirtyLocs = ownerCsv?.dirtyLocalesByKey[key];
      if (dirtyLocs && dirtyLocs.length > 0) {
        map[key] = dirtyLocs;
      }
    }
    return map;
  }, [localizationIndex.entriesByKey, localizationCsvs]);

  const activeProjectKeyEarly = useMemo(
    () =>
      config.projectRoot ? normalizeProjectPathKey(config.projectRoot) : "",
    [config.projectRoot]
  );

  const effectiveActiveLocale = useMemo(() => {
    if (!activeProjectKeyEarly) return null;
    const saved = config.activeLocaleByProject?.[activeProjectKeyEarly] ?? null;
    if (!saved) return null;
    return localizationIndex.availableLocales.includes(saved) ? saved : null;
  }, [
    activeProjectKeyEarly,
    config.activeLocaleByProject,
    localizationIndex.availableLocales,
  ]);

  const handleActiveLocaleChange = useCallback(
    (nextLocale: string | null) => {
      commitActiveGridCellRef.current?.();
      setConfig((prev) => {
        if (!prev.projectRoot) return prev;
        const projKey = normalizeProjectPathKey(prev.projectRoot);
        return {
          ...prev,
          activeLocaleByProject: {
            ...(prev.activeLocaleByProject ?? {}),
            [projKey]: nextLocale,
          },
        };
      });
    },
    []
  );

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
          return r.doc.resource.properties.some((p) => {
            if (p.value.kind !== "string" && p.value.kind !== "string_name") {
              return false;
            }
            if (p.value.value.toLowerCase().includes(q)) return true;
            if (effectiveActiveLocale) {
              const entry = localizationIndex.entriesByKey[p.value.value];
              const translated = entry?.locales[effectiveActiveLocale];
              if (translated && translated.toLowerCase().includes(q)) {
                return true;
              }
            }
            return false;
          });
        })
      : baseFiltered;

    return sortTresRows(list, sortMode, activeCustomOrder);
  }, [
    activeRows,
    fileSearchQuery,
    subDirFilter,
    sortMode,
    activeCustomOrder,
    effectiveActiveLocale,
    localizationIndex.entriesByKey,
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

  const handleUpdateCsvTranslation = useCallback(
    (
      csvResPath: string,
      rowIndex: number,
      locale: string,
      nextValue: string,
      options?: CellUpdateHistoryOptions
    ) => {
      const target = localizationCsvsRef.current[csvResPath];
      if (!target) return;
      const nextDoc = updateLocalizationCsvCell(
        target.doc,
        rowIndex,
        locale,
        nextValue,
        target.baselineDoc
      );
      if (nextDoc === target.doc) return;

      const { isDirty, dirtyLocalesByKey: nextDirtyByKey } =
        computeCsvDirtyState(target.baselineDoc, nextDoc);

      const mergeKey = options?.historyMergeKey;
      const { nextStack, merged } = pushOrMergeHistoryEntry(
        undoStackRef.current,
        {
          sheetId: "__localization__",
          changes: [],
          csvChanges: [
            {
              csvResPath,
              beforeDoc: cloneParsedLocalizationCsv(target.doc),
              afterDoc: cloneParsedLocalizationCsv(nextDoc),
            },
          ],
          mergeKey,
        },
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

      const updated: LoadedLocalizationCsv = {
        ...target,
        doc: nextDoc,
        isDirty,
        dirtyLocalesByKey: nextDirtyByKey,
      };
      const nextMap = {
        ...localizationCsvsRef.current,
        [csvResPath]: updated,
      };
      localizationCsvsRef.current = nextMap;
      setLocalizationCsvs(nextMap);
    },
    []
  );

  const handleAppendCsvRow = useCallback(
    (
      csvResPath: string,
      key: string,
      translations: Record<string, string>
    ) => {
      const target = localizationCsvsRef.current[csvResPath];
      if (!target) return;

      const { nextDoc } = appendLocalizationCsvRow(
        target.doc,
        key,
        translations
      );
      const { isDirty, dirtyLocalesByKey: nextDirtyByKey } =
        computeCsvDirtyState(target.baselineDoc, nextDoc);

      const { nextStack } = pushOrMergeHistoryEntry(
        undoStackRef.current,
        {
          sheetId: "__localization__",
          changes: [],
          csvChanges: [
            {
              csvResPath,
              beforeDoc: cloneParsedLocalizationCsv(target.doc),
              afterDoc: cloneParsedLocalizationCsv(nextDoc),
            },
          ],
        },
        100
      );

      coalescedRedoBackupRef.current = null;
      undoStackRef.current = nextStack;
      redoStackRef.current = [];
      setUndoStack(nextStack);
      setRedoStack([]);

      const updated: LoadedLocalizationCsv = {
        ...target,
        doc: nextDoc,
        isDirty,
        dirtyLocalesByKey: nextDirtyByKey,
      };
      const nextMap = {
        ...localizationCsvsRef.current,
        [csvResPath]: updated,
      };
      localizationCsvsRef.current = nextMap;
      setLocalizationCsvs(nextMap);
      lastAppendCsvResPathRef.current = csvResPath;
      notify(i18nT("app.toast.csvKeyAdded", { key, fileName: target.fileName }));
    },
    [notify]
  );

  const handleFinishCoalescedEdit = useCallback(
    (mergeKey: string, mode: CoalescedEditFinishMode) => {
      if (mode === "seal") {
        if (coalescedRedoBackupRef.current?.mergeKey === mergeKey) {
          coalescedRedoBackupRef.current = null;
        }
        const sealed = sealCoalescedHistoryEntry(undoStackRef.current, mergeKey);
        if (sealed !== undoStackRef.current) {
          undoStackRef.current = sealed;
          setUndoStack(sealed);
        }
        return;
      }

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
        if (entry.changes.length > 0) {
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

        if (entry.csvChanges && entry.csvChanges.length > 0) {
          const nextCsvMap = { ...localizationCsvsRef.current };
          let csvChanged = false;
          for (const csvChange of entry.csvChanges) {
            const cur = nextCsvMap[csvChange.csvResPath];
            if (!cur) continue;
            const restored = reconcileCsvRawRecordsWithBaseline(
              cur.baselineDoc,
              cloneParsedLocalizationCsv(csvChange.beforeDoc)
            );
            const { isDirty, dirtyLocalesByKey: nextDirtyByKey } =
              computeCsvDirtyState(cur.baselineDoc, restored);
            nextCsvMap[csvChange.csvResPath] = {
              ...cur,
              doc: restored,
              isDirty,
              dirtyLocalesByKey: nextDirtyByKey,
            };
            csvChanged = true;
          }
          if (csvChanged) {
            localizationCsvsRef.current = nextCsvMap;
            setLocalizationCsvs(nextCsvMap);
          }
        }
      }
    },
    [resolveSheetBaseClass]
  );

  const handleUndo = useCallback(() => {
    const stack = undoStackRef.current;
    if (stack.length === 0) return;
    coalescedRedoBackupRef.current = null;
    const last = stack[stack.length - 1];

    const nextUndo = stack.slice(0, -1);
    const nextRedo = [...redoStackRef.current, last];
    undoStackRef.current = nextUndo;
    redoStackRef.current = nextRedo;
    setUndoStack(nextUndo);
    setRedoStack(nextRedo);

    if (last.changes.length > 0) {
      const changeByPath = new Map(last.changes.map((c) => [c.rowResPath, c]));
      const fallbackCls = resolveSheetBaseClass(last.sheetId);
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
    }

    if (last.csvChanges && last.csvChanges.length > 0) {
      const nextCsvMap = { ...localizationCsvsRef.current };
      let csvChanged = false;
      for (const csvChange of last.csvChanges) {
        const cur = nextCsvMap[csvChange.csvResPath];
        if (!cur) continue;
        const restored = reconcileCsvRawRecordsWithBaseline(
          cur.baselineDoc,
          cloneParsedLocalizationCsv(csvChange.beforeDoc)
        );
        const { isDirty, dirtyLocalesByKey: nextDirtyByKey } =
          computeCsvDirtyState(cur.baselineDoc, restored);
        nextCsvMap[csvChange.csvResPath] = {
          ...cur,
          doc: restored,
          isDirty,
          dirtyLocalesByKey: nextDirtyByKey,
        };
        csvChanged = true;
      }
      if (csvChanged) {
        localizationCsvsRef.current = nextCsvMap;
        setLocalizationCsvs(nextCsvMap);
      }
    }
  }, [resolveSheetBaseClass]);

  const handleRedo = useCallback(() => {
    const stack = redoStackRef.current;
    if (stack.length === 0) return;
    coalescedRedoBackupRef.current = null;
    const last = stack[stack.length - 1];

    const nextRedo = stack.slice(0, -1);
    const nextUndo = [...undoStackRef.current, last];
    redoStackRef.current = nextRedo;
    undoStackRef.current = nextUndo;
    setRedoStack(nextRedo);
    setUndoStack(nextUndo);

    if (last.changes.length > 0) {
      const changeByPath = new Map(last.changes.map((c) => [c.rowResPath, c]));
      const fallbackCls = resolveSheetBaseClass(last.sheetId);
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
    }

    if (last.csvChanges && last.csvChanges.length > 0) {
      const nextCsvMap = { ...localizationCsvsRef.current };
      let csvChanged = false;
      for (const csvChange of last.csvChanges) {
        const cur = nextCsvMap[csvChange.csvResPath];
        if (!cur) continue;
        const restored = reconcileCsvRawRecordsWithBaseline(
          cur.baselineDoc,
          cloneParsedLocalizationCsv(csvChange.afterDoc)
        );
        const { isDirty, dirtyLocalesByKey: nextDirtyByKey } =
          computeCsvDirtyState(cur.baselineDoc, restored);
        nextCsvMap[csvChange.csvResPath] = {
          ...cur,
          doc: restored,
          isDirty,
          dirtyLocalesByKey: nextDirtyByKey,
        };
        csvChanged = true;
      }
      if (csvChanged) {
        localizationCsvsRef.current = nextCsvMap;
        setLocalizationCsvs(nextCsvMap);
      }
    }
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
        notify(i18nT("app.toast.zoomReset"));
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
          notify(i18nT("app.toast.zoomChanged", { percent: Math.round(next * 100) }));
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
          notify(i18nT("app.toast.zoomChanged", { percent: Math.round(next * 100) }));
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
          !cloneSourceRow &&
          !locPopoverTarget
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
    locPopoverTarget,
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

  const allDirtyCsvs = useMemo(
    () => orderedLocalizationCsvs.filter((c) => c.isDirty),
    [orderedLocalizationCsvs]
  );

  const totalDirtyCount = allDirtyRows.length + allDirtyCsvs.length;

  const allDirtyRowsRef = useRef<LoadedTresRow[]>(allDirtyRows);
  allDirtyRowsRef.current = allDirtyRows;
  const allDirtyCsvsRef = useRef<LoadedLocalizationCsv[]>(allDirtyCsvs);
  allDirtyCsvsRef.current = allDirtyCsvs;
  const isClosingRef = useRef(false);

  // Unified window focus auto-refresh:
  // - Debounced (150ms) with strict concurrency mutex & native-dialog suppression
  // - Clean workspace: metadata-only disk fingerprint comparison (strict no-op if unchanged),
  //   staged atomic refresh on real external changes
  // - Dirty workspace: skip full project refresh and only hot-reload clean localization CSVs
  useEffect(() => {
    const reloadCleanLocalizationCsvs = async () => {
      const cleanCsvs = Object.values(localizationCsvsRef.current).filter(
        (c) => !c.isDirty
      );
      if (cleanCsvs.length === 0) return;

      const session = projectSessionRef.current;
      const changed = await checkFileMtimes(
        cleanCsvs.map((c) => ({
          absPath: c.absPath,
          expectedMtimeMs: c.mtimeMs,
        }))
      );
      if (projectSessionRef.current !== session || changed.length === 0) {
        return;
      }
      const changedAbsSet = new Set(changed.map((c) => c.absPath));
      const toReload = cleanCsvs.filter((c) => changedAbsSet.has(c.absPath));
      if (toReload.length === 0) return;

      const reloadedEntries = await Promise.all(
        toReload.map(async (csv) => {
          try {
            const fileRes = await readTextFile(csv.absPath);
            const parsed = detectAndParseLocalizationCsv(
              {
                resPath: csv.resPath,
                absPath: csv.absPath,
                content: fileRes.content,
                mtimeMs: fileRes.mtimeMs,
              },
              registeredCsvPriorityRef.current
            );
            if (!parsed) return null;
            return {
              resPath: csv.resPath,
              fileName: parsed.fileName,
              loaded: {
                resPath: csv.resPath,
                absPath: csv.absPath,
                fileName: parsed.fileName,
                originalContent: fileRes.content,
                baselineDoc: cloneParsedLocalizationCsv(parsed),
                doc: parsed,
                mtimeMs: fileRes.mtimeMs,
                isDirty: false,
                dirtyLocalesByKey: {},
              } satisfies LoadedLocalizationCsv,
            };
          } catch {
            return null;
          }
        })
      );

      if (projectSessionRef.current !== session) return;

      const reloadedPaths = new Set<string>();
      const reloadedNames: string[] = [];
      const nextMap = { ...localizationCsvsRef.current };

      for (const item of reloadedEntries) {
        if (!item) continue;
        const cur = nextMap[item.resPath];
        // Never overwrite if the file became dirty while async read was in flight
        if (!cur || cur.isDirty) continue;
        nextMap[item.resPath] = item.loaded;
        reloadedPaths.add(item.resPath);
        reloadedNames.push(item.fileName);
      }

      if (reloadedPaths.size === 0) return;

      localizationCsvsRef.current = nextMap;
      setLocalizationCsvs(nextMap);

      // Invalidate undo/redo entries referencing reloaded CSVs so Ctrl+Z never overwrites external edits
      const nextUndo = invalidateCsvHistoryEntries(
        undoStackRef.current,
        reloadedPaths
      );
      const nextRedo = invalidateCsvHistoryEntries(
        redoStackRef.current,
        reloadedPaths
      );
      if (nextUndo !== undoStackRef.current) {
        undoStackRef.current = nextUndo;
        setUndoStack(nextUndo);
      }
      if (nextRedo !== redoStackRef.current) {
        redoStackRef.current = nextRedo;
        setRedoStack(nextRedo);
      }
      if (coalescedRedoBackupRef.current) {
        coalescedRedoBackupRef.current = {
          ...coalescedRedoBackupRef.current,
          redoStack: invalidateCsvHistoryEntries(
            coalescedRedoBackupRef.current.redoStack,
            reloadedPaths
          ),
        };
      }

      notify(
        i18nT("app.toast.externalReload", {
          files: reloadedNames.join(i18nT("app.toast.listSeparator")),
        })
      );
    };

    const scheduler = createFocusRefreshScheduler({
      debounceMs: FOCUS_AUTO_REFRESH_DEBOUNCE_MS,
      run: async () => {
        const projectRoot = projectRootRef.current;
        const hasProject = Boolean(projectRoot && indexRef.current);
        if (!hasProject || !projectRoot) return;
        if (nativeDialogFocusGuard.isSuppressed()) return;
        if (scanningRef.current || isQuickSavingRef.current || isSavingFilesRef.current) return;
        if (isActiveElementTextEditing(document.activeElement)) return;
        if (
          hasOpenModalOrPopoverRef.current ||
          hasBlockingDomOverlay(document)
        ) {
          return;
        }

        const dirtyRowCount = allDirtyRowsRef.current.length;
        const dirtyCsvCount = allDirtyCsvsRef.current.length;

        if (dirtyRowCount > 0 || dirtyCsvCount > 0) {
          await reloadCleanLocalizationCsvs();
          return;
        }

        if (
          !canRunFocusAutoRefresh({
            hasProject,
            isScanning: scanningRef.current,
            isSaving: isQuickSavingRef.current || isSavingFilesRef.current,
            dirtyRowCount,
            dirtyCsvCount,
            isTextEditing: isActiveElementTextEditing(document.activeElement),
            hasOpenModalOrPopover:
              hasOpenModalOrPopoverRef.current ||
              hasBlockingDomOverlay(document),
            isNativeDialogSuppressed: nativeDialogFocusGuard.isSuppressed(),
          })
        ) {
          return;
        }

        const session = projectSessionRef.current;
        const nextFingerprint = await fingerprintGodotProject(projectRoot);
        if (!nextFingerprint || projectSessionRef.current !== session) {
          return;
        }
        if (
          !hasProjectFingerprintChanged(
            projectFingerprintRef.current,
            nextFingerprint
          )
        ) {
          return;
        }

        const changedResPaths = diffProjectFingerprintChangedPaths(
          projectFingerprintRef.current,
          nextFingerprint
        );
        await scanAndIndexProject(projectRoot, sheetsRef.current, {
          preserveDirtyCsvs: true,
          mode: "auto_focus",
          changedResPaths,
        });
      },
    });

    const onWindowFocus = () => {
      scheduler.trigger();
    };

    window.addEventListener("focus", onWindowFocus);
    return () => {
      scheduler.cancel();
      window.removeEventListener("focus", onWindowFocus);
    };
  }, [notify, scanAndIndexProject]);

  // Native Tauri window close interception (X / Alt+F4 / System Menu Close)
  useEffect(() => {
    let disposed = false;
    let unlistenFn: (() => void) | null = null;

    listenCloseRequested(() => {
      if (isClosingRef.current) return;
      if (
        allDirtyRowsRef.current.length + allDirtyCsvsRef.current.length ===
        0
      ) {
        isClosingRef.current = true;
        forceCloseWindow().catch(() => {
          isClosingRef.current = false;
        });
        return;
      }
      setPendingUnsavedAction((prev) => (prev ? prev : "close_window"));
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
    notify(
      i18nT("app.toast.clonedNew", {
        fileName: shortFileName,
        uid: clonedDoc.header.uid ?? "",
      })
    );
  };

  const handleCopyFullTres = async (row: LoadedTresRow) => {
    try {
      const text = serializeTres(row.doc);
      await navigator.clipboard.writeText(text);
      notify(i18nT("app.toast.copiedFullTres", { fileName: row.fileName }));
    } catch {
      notify(i18nT("app.toast.copyClipboardFailed"), true);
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
    notify(i18nT("app.toast.revertedFile", { fileName: row.fileName }));
  };

  const handleConfirmBatchSave = useCallback(
    async (
      files: BatchSaveFilePayload[],
      forceOverwrite: boolean
    ): Promise<boolean> => {
      isSavingFilesRef.current = true;
      let res;
      try {
        res = await writeFilesAtomic(
          files.map((f) => ({
            absPath: f.absPath,
            content: f.content,
            expectedMtimeMs: f.expectedMtimeMs,
          })),
          forceOverwrite,
          config.projectRoot
        );
      } catch (err) {
        isSavingFilesRef.current = false;
        notify(
          i18nT("app.toast.writeFailedDetail", {
            error: localizeBackendError(err),
          }),
          true
        );
        return false;
      }

      if (!res.ok) {
        isSavingFilesRef.current = false;
        notify(
          res.conflicts.length > 0
            ? i18nT("backend.externalConflict")
            : res.error
            ? localizeBackendError(res.error)
            : i18nT("app.toast.writeFailed"),
          true
        );
        if (res.conflicts.length > 0) {
          setDiffModalOpen(true);
        }
        return false;
      }

      const mtimeByAbs = new Map(res.written.map((w) => [w.absPath, w.mtimeMs]));
      if (projectFingerprintRef.current && res.written.length > 0) {
        const fileByAbs = new Map(files.map((f) => [f.absPath, f]));
        const writtenStamps: ProjectFileStamp[] = [];
        for (const w of res.written) {
          const payload = fileByAbs.get(w.absPath);
          if (!payload) continue;
          const byteSize =
            typeof w.size === "number"
              ? w.size
              : new TextEncoder().encode(payload.content).byteLength;
          writtenStamps.push({
            resPath: payload.resPath,
            mtimeMs: w.mtimeMs,
            size: byteSize,
          });
        }
        if (writtenStamps.length > 0) {
          projectFingerprintRef.current = patchProjectFingerprint(
            projectFingerprintRef.current,
            writtenStamps
          );
        }
      }
      const tresFiles = files.filter((f) => f.kind === "tres");
      const csvFilesSaved = files.filter((f) => f.kind === "csv");

      if (tresFiles.length > 0) {
        const contentByRes = new Map(
          tresFiles.map((f) => [f.resPath, f.content])
        );
        const savedParsedByRes = new Map<string, TresDocument>();
        for (const f of tresFiles) {
          savedParsedByRes.set(f.resPath, parseTres(f.content));
        }

        setRowsBySheet((prev) => {
          const next: Record<string, LoadedTresRow[]> = {};
          for (const [sid, rows] of Object.entries(prev)) {
            next[sid] = rows.map((r) => {
              const savedContent = contentByRes.get(r.resPath);
              if (savedContent === undefined) return r;
              const savedDoc = cloneTresDocument(
                savedParsedByRes.get(r.resPath)!
              );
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
          const next: Record<string, { extPath: string; doc: TresDocument }> =
            {};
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
      }

      if (csvFilesSaved.length > 0) {
        const nextCsvMap = { ...localizationCsvsRef.current };
        for (const f of csvFilesSaved) {
          const cur = nextCsvMap[f.resPath];
          if (!cur) continue;
          const newMtime = mtimeByAbs.get(f.absPath) ?? cur.mtimeMs;
          const reParsed =
            detectAndParseLocalizationCsv(
              {
                resPath: f.resPath,
                absPath: f.absPath,
                content: f.content,
                mtimeMs: newMtime,
              },
              registeredCsvPriorityRef.current
            ) ?? cloneParsedLocalizationCsv(cur.doc);
          nextCsvMap[f.resPath] = {
            ...cur,
            originalContent: f.content,
            baselineDoc: cloneParsedLocalizationCsv(reParsed),
            doc: reParsed,
            mtimeMs: newMtime,
            isDirty: false,
            dirtyLocalesByKey: {},
          };
        }
        localizationCsvsRef.current = nextCsvMap;
        setLocalizationCsvs(nextCsvMap);
      }

      setDiffModalOpen(false);
      if (tresFiles.length > 0 && csvFilesSaved.length > 0) {
        notify(
          i18nT("app.toast.savedTresAndCsv", {
            tresCount: tresFiles.length,
            csvCount: csvFilesSaved.length,
          })
        );
      } else if (csvFilesSaved.length > 0) {
        notify(
          i18nTPlural(
            csvFilesSaved.length,
            "app.toast.savedCsvOne",
            "app.toast.savedCsv"
          )
        );
      } else if (tresFiles.length > 0) {
        notify(
          i18nTPlural(
            tresFiles.length,
            "app.toast.savedTresOne",
            "app.toast.savedTres"
          )
        );
      } else {
        notify(i18nT("app.toast.saved"));
      }
      isSavingFilesRef.current = false;
      return true;
    },
    [notify, config.projectRoot]
  );

  const buildAllDirtySavePayloads = useCallback((): BatchSaveFilePayload[] => {
    const tresPayloads: BatchSaveFilePayload[] = allDirtyRowsRef.current.map(
      (row) => ({
        kind: "tres",
        resPath: row.resPath,
        absPath: row.absPath,
        content: serializeTres(row.doc),
        expectedMtimeMs: row.isNew ? null : row.mtimeMs,
      })
    );
    const csvPayloads: BatchSaveFilePayload[] = allDirtyCsvsRef.current.map(
      (csv) => ({
        kind: "csv",
        resPath: csv.resPath,
        absPath: csv.absPath,
        content: serializeLocalizationCsv(csv.doc),
        expectedMtimeMs: csv.mtimeMs,
      })
    );
    return [...tresPayloads, ...csvPayloads];
  }, []);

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

    const files = buildAllDirtySavePayloads();
    if (files.length === 0) return; // Silent no-op when there are no unsaved changes

    isQuickSavingRef.current = true;
    handleConfirmBatchSave(files, false).finally(() => {
      isQuickSavingRef.current = false;
    });
  }, [quickSaveRequest, buildAllDirtySavePayloads, handleConfirmBatchSave]);

  const executePendingUnsavedAction = async (
    action: NonNullable<typeof pendingUnsavedAction>
  ) => {
    if (action === "close_window") {
      isClosingRef.current = true;
      setPendingUnsavedAction(null);
      await forceCloseWindow().catch(() => {
        isClosingRef.current = false;
      });
    } else if (action === "close_project") {
      setPendingUnsavedAction(null);
      executeCloseProject();
    } else if (action.type === "switch_project") {
      const targetDir = action.dir;
      setPendingUnsavedAction(null);
      await executeSwitchProject(targetDir);
    }
  };

  const handleCloseWithSave = async () => {
    const action = pendingUnsavedAction;
    if (!action) return;

    const files = buildAllDirtySavePayloads();
    if (files.length === 0) {
      await executePendingUnsavedAction(action);
      return;
    }

    const ok = await handleConfirmBatchSave(files, false);
    if (ok) {
      await executePendingUnsavedAction(action);
    } else {
      // Save failed (locked file, I/O error, or external modification conflict):
      // abort action and keep user in the editor with the error toast / diff modal visible.
      setPendingUnsavedAction(null);
    }
  };

  const handleCloseWithoutSave = async () => {
    const action = pendingUnsavedAction;
    if (!action) return;
    await executePendingUnsavedAction(action);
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

  const handleOpenLocalizationPopover = useCallback(
    (
      rawKey: string,
      isMultiline: boolean,
      anchorRect: LocalizationPopoverAnchorRect
    ) => {
      if (!rawKey.trim()) return;
      commitActiveGridCellRef.current?.();
      setLocPopoverTarget({ rawKey, isMultiline, anchorRect });
    },
    []
  );

  const cellLocalizationContext = useMemo<CellLocalizationContext | undefined>(() => {
    if (localizationIndex.availableLocales.length === 0) return undefined;
    return {
      activeLocale: effectiveActiveLocale,
      availableLocales: localizationIndex.availableLocales,
      entriesByKey: localizationIndex.entriesByKey,
      dirtyLocalesByKey,
      onUpdateTranslation: handleUpdateCsvTranslation,
      onFinishTranslationEdit: handleFinishCoalescedEdit,
      onOpenPopover: handleOpenLocalizationPopover,
      onNotify: notify,
    };
  }, [
    localizationIndex.availableLocales,
    localizationIndex.entriesByKey,
    effectiveActiveLocale,
    dirtyLocalesByKey,
    handleUpdateCsvTranslation,
    handleFinishCoalescedEdit,
    handleOpenLocalizationPopover,
    notify,
  ]);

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
              scanAndIndexProject(config.projectRoot, config.sheets, {
                preserveDirtyCsvs: true,
              });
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
              totalDirtyCount={totalDirtyCount}
              onOpenDiffModal={() => setDiffModalOpen(true)}
              availableLocales={localizationIndex.availableLocales}
              activeLocale={effectiveActiveLocale}
              onActiveLocaleChange={handleActiveLocaleChange}
              onUiLanguageChange={handleUiLanguageChange}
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
                  !!cloneSourceRow ||
                  !!locPopoverTarget
                }
                localization={cellLocalizationContext}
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
                          rowResPath: drawerContext.row.resPath,
                          fileName: drawerContext.row.fileName,
                          field: drawerContext.field,
                          doc: drawerContext.row.doc,
                          dictEntryIndex: drawerContext.dictEntryIndex,
                        }
                      : null
                  }
                  index={index}
                  sheetDocs={activeSheetDocs}
                  sheets={config.sheets}
                  rowsBySheet={rowsBySheet}
                  externalTresCache={externalTresCache}
                  onNavigateToExternalResource={handleNavigateToExternalResource}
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
                data-tooltip={t("app.expandSidebar")}
                aria-label={t("app.expandSidebar")}
                className="absolute top-[7px] left-[7px] h-7 w-7 rounded-md bg-[#242428] hover:bg-[#2c2c34] active:bg-[#32323b] border border-[#34343c] hover:border-[#3c3c46] text-[#9a9aa6] hover:text-[#f4f4f5] flex items-center justify-center transition-colors"
              >
                <PanelLeftOpen className="w-4 h-4" />
              </button>
            )}
            <div className="absolute top-[10px] right-[12px]">
              <UiLanguageSwitcher onChange={handleUiLanguageChange} />
            </div>
            <AppLogo className="w-12 h-12 mb-3.5 drop-shadow-md" />
            <h1 className="text-sm font-semibold text-[#e4e4e7]">
              TresSheet
            </h1>
            <div className="mt-4">
              {!config.projectRoot ? (
                <button
                  type="button"
                  onClick={handlePickProject}
                  className="px-4 py-2 rounded-md bg-[#5c85d6] hover:bg-[#6b91dd] text-xs font-medium text-white flex items-center gap-2 transition-colors whitespace-nowrap"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  {t("app.openProjectBtn")}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!index}
                  onClick={() =>
                    setAddSheetModalState({ open: true, editing: null })
                  }
                  className="px-4 py-2 rounded-md bg-[#5c85d6] hover:bg-[#6b91dd] text-xs font-medium text-white flex items-center gap-2 disabled:opacity-40 transition-colors whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {t("app.newSheetBtn")}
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
          dirtyCsvs={allDirtyCsvs}
          onClose={() => setDiffModalOpen(false)}
          onConfirmSave={handleConfirmBatchSave}
          onNotify={(m) => notify(m)}
        />
      )}

      {closeConfirmOpen && (
        <CloseConfirmModal
          dirtyCount={totalDirtyCount}
          tresDirtyCount={allDirtyRows.length}
          csvDirtyCount={allDirtyCsvs.length}
          onSaveAndClose={handleCloseWithSave}
          onDiscardAndClose={handleCloseWithoutSave}
          onCancel={() => setPendingUnsavedAction(null)}
        />
      )}

      {locPopoverTarget && orderedLocalizationCsvs.length > 0 && (
        <LocalizationPopover
          target={locPopoverTarget}
          activeLocale={effectiveActiveLocale}
          entry={localizationIndex.entriesByKey[locPopoverTarget.rawKey] ?? null}
          dirtyLocales={dirtyLocalesByKey[locPopoverTarget.rawKey] ?? []}
          csvList={orderedLocalizationCsvs}
          defaultTargetCsvResPath={lastAppendCsvResPathRef.current}
          onUpdateTranslation={handleUpdateCsvTranslation}
          onFinishTranslationEdit={handleFinishCoalescedEdit}
          onAppendRow={handleAppendCsvRow}
          onClose={() => setLocPopoverTarget(null)}
          onNotify={(m) => notify(m)}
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
