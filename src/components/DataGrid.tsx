import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  AlignLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  ClipboardPaste,
  Columns3,
  Copy,
  CopyPlus,
  Eraser,
  FileCode2,
  Folder,
  Languages,
  ListPlus,
  Pencil,
  Plus,
  RotateCcw,
  Scissors,
  Trash2,
  Unlink,
  X,
} from "lucide-react";
import {
  GdClassDef,
  GdFieldDef,
  GdProjectIndex,
  TresDocument,
  TresValue,
} from "../godot/types";
import {
  cloneTresDocument,
  createSubResourceForClass,
  ensureExtResource,
  getSubResourceClassChoices,
  getTwoFieldSubResourceSpec,
  inferExtResourceType,
  inlineExternalTresAsSubResource,
  isSubResourceClassDirectlyInstantiable,
  resolveRootResourceClass,
  resolveSingleSubResourceCellMode,
  resolveSubResourceClass,
  setPropertyInList,
} from "../godot/subResourceOps";
import {
  computeFlattenedArrayMaxLength,
  createArrayElementFieldDef,
  executeBatchRemoveFlattenedArrayElements,
  getEffectiveArrayItems,
  isFlattenableSimpleArrayField,
  removeFlattenedArrayIndexAcrossDocs,
  setFlattenedArrayElement,
} from "../godot/flattenedArrayOps";
import { useI18n } from "../i18n";
import {
  appendFlattenedDictEntry,
  collectSheetStringDictKeys,
  computeFlattenedDictMaxLength,
  createDictEntryFieldDef,
  executeBatchFillMissingEnumDictKeys,
  getDictKeyEnumOptions,
  getDictKeyMaxCount,
  getEffectiveDictEntries,
  getMissingEnumDictKeys,
  isDrawerDictField,
  isFlattenableDictField,
  isSimpleDictValueKind,
  updateFlattenedDictEntryKey,
  updateFlattenedDictEntryValue,
} from "../godot/typedDictOps";
import {
  isFlattenedArrayElementDirty,
  isFlattenedDictSlotDirty,
  isFlattenedSubFieldDirty,
  isFlattenedSubResourceHeaderDirty,
  isGroupDirtyForRow,
} from "../godot/dirtyState";
import {
  BatchPasteRowUpdate,
  BatchPasteTargetCell,
  CellClipboardEntry,
  copyCellToClipboard,
  copyDictEntryToClipboard,
  executeBatchPaste,
  GridClipboardPayload,
  planBlockPasteCells,
} from "../godot/cellClipboard";
import {
  BatchResetTargetCell,
  executeBatchClear,
  executeBatchReset,
} from "../godot/cellReset";
import { isEditableContextMenuTarget } from "../utils/editableTarget";
import {
  CellUpdateHistoryOptions,
  CoalescedEditFinishMode,
} from "../utils/editHistory";
import {
  analyzeRectangularSelection,
  applyCtrlClickSelection,
  applyDragRectSelection,
  applyShiftClickSelection,
  CellCoord,
  cellKeyOf,
  computeRectSelectionKeys,
  createGridClickSuppressionController,
  fromVisualPos,
  getRegionEdgeFlags,
  getVisualGridDimensions,
  GridSelectionState,
  parseCellKey,
  toVisualPos,
} from "../utils/gridSelection";
import {
  ColWidthPreset,
  DisplaySettings,
  LoadedTresRow,
  RowDensity,
  SheetConfig,
  SubResourceDrawerTarget,
  TableViewMode,
} from "../types/workspace";
import { findMatchingSheetForTres } from "../utils/sheetNavigation";
import {
  CellEditCompleteAction,
  CellEditor,
  CellEditRequest,
  CellLocalizationContext,
  CellValueUpdater,
} from "./CellEditor";
import { LocalizationPopoverAnchorRect } from "./LocalizationPopover";
import { ExtResourcePicker } from "./ExtResourcePicker";
import {
  FlattenedDictAppendButton,
  FlattenedDictEntryCell,
} from "./TypedDictEditor";
import { usePointerAxisReorder } from "../hooks/usePointerListReorder";
import {
  ContextMenu,
  ContextMenuHeader,
  ContextMenuItem,
  ContextMenuSeparator,
} from "./ContextMenu";
import {
  matchesFieldSearchItem,
  parseFieldSearch,
} from "../utils/fieldSearch";
import {
  buildFlattenedSubResourceGroupKey,
  resolveFlattenedSubResourceHeaderDisplay,
  resolveGroupHeaderDisplay,
} from "../utils/groupLabel";
import {
  filterValidFlattenedFields,
  isFieldFlattenable,
} from "../utils/flattenedFields";
import { fieldTooltipAttrs } from "../utils/tooltipAttrs";

interface DataGridProps {
  projectRoot: string | null;
  sheetId: string;
  viewMode: TableViewMode;
  displaySettings: DisplaySettings;
  fieldAliases: Record<string, Record<string, string>>;
  groupAliases: Record<string, Record<string, string>>;
  fileSearchQuery: string;
  fieldSearchQuery: string;
  fieldSearchGroupOnly: boolean;
  baseClass: GdClassDef;
  rows: LoadedTresRow[];
  sheets?: SheetConfig[];
  rowsBySheet?: Record<string, LoadedTresRow[]>;
  externalTresCache?: Record<string, TresDocument | null>;
  extInlineBaselines?: Record<string, { extPath: string; doc: TresDocument }>;
  locateTarget?: { sheetId: string; resPath: string; token: number } | null;
  index: GdProjectIndex;
  columnWidths: Record<string, number>;
  collapsedGroups: Record<string, boolean>;
  flattenedFields: Record<string, boolean>;
  selectedDrawerCell: SubResourceDrawerTarget | null;
  disableKeyboardScroll?: boolean;
  onColumnWidthChange: (colKey: string, width: number) => void;
  onSetFieldFlattened: (
    sheetId: string,
    fieldName: string,
    flattened: boolean
  ) => void;
  onReorderRows: (fromResPath: string, toResPath: string) => void;
  onToggleGroup: (groupKey: string) => void;
  onExpandGroup?: (groupKey: string) => void;
  onSetFieldAlias: (
    definedInClass: string,
    fieldName: string,
    alias: string
  ) => void;
  onSetGroupAlias: (
    className: string,
    rawGroupName: string,
    customName: string
  ) => void;
  onUpdateRowDoc: (
    rowResPath: string,
    nextDoc: TresDocument,
    dirtyFieldName: string,
    options?: CellUpdateHistoryOptions
  ) => void;
  onBatchUpdateRowDocs?: (
    updates: BatchPasteRowUpdate[],
    options?: CellUpdateHistoryOptions
  ) => void;
  onFinishCoalescedEdit?: (
    mergeKey: string,
    mode: CoalescedEditFinishMode
  ) => void;
  onOpenSubResourceDrawer: (
    rowResPath: string,
    fieldName: string,
    dictEntryIndex?: number
  ) => void;
  onSelectNonSubResource: () => void;
  onCloneRow: (row: LoadedTresRow) => void;
  onCopyFullTres: (row: LoadedTresRow) => void;
  onRevertRow: (row: LoadedTresRow) => void;
  onNotify: (msg: string, isError?: boolean) => void;
  onEnsureExternalTresLoaded?: (resPaths: string[]) => void;
  onRecordExtInlineBaseline?: (
    rowResPath: string,
    parentFieldName: string,
    subResourceId: string,
    extPath: string,
    extDoc: TresDocument
  ) => void;
  onNavigateToExternalResource?: (
    targetSheetId: string,
    targetResPath: string
  ) => void;
  /** Optional App-level structured cell clipboard ref (persists across sheets) */
  cellClipboardRef?: React.MutableRefObject<GridClipboardPayload | null>;
  /** Registers a synchronous commit function so global Ctrl+S commits any active cell edit before saving */
  onRegisterCommitActiveCell?: (commitFn: (() => void) | null) => void;
  /** Optional project-level Godot localization context */
  localization?: CellLocalizationContext;
}

interface FieldItem {
  key: string;
  groupName: string;
  field: GdFieldDef;
  parentSubField?: GdFieldDef;
  parentArrayField?: GdFieldDef;
  arrayIndex?: number;
  parentDictField?: GdFieldDef;
  dictEntryIndex?: number;
  /** Selectable per-file header cell of a flattened SubResource, Array[T], or Dictionary[K, V] group */
  isFlattenedHeader?: boolean;
  defaultWidth: number;
}

interface FieldGroup {
  groupKey: string;
  label: string;
  items: FieldItem[];
  collapsed: boolean;
  parentSubField?: GdFieldDef;
  parentArrayField?: GdFieldDef;
  parentDictField?: GdFieldDef;
  headerItem?: FieldItem;
  arrayDisplayLength?: number;
  arrayMaxDataLength?: number;
  dictDisplayLength?: number;
  dictMaxDataLength?: number;
  dictMaxKeyCount?: number | null;
}

interface CellEditSession extends CellCoord, CellEditRequest {}

function isImeProxyElement(el: Element | null): boolean {
  return el instanceof HTMLElement && el.dataset.imeProxy === "true";
}

function isDirectTypeEditableField(field: GdFieldDef): boolean {
  return (
    field.kind === "int" ||
    field.kind === "float" ||
    field.kind === "String" ||
    field.kind === "StringName"
  );
}

function isMultilineStringField(field: GdFieldDef): boolean {
  return (
    (field.kind === "String" || field.kind === "StringName") &&
    Boolean(field.multiline)
  );
}

function isCompositeFocusableField(field: GdFieldDef): boolean {
  return (
    field.kind === "Vector2" ||
    field.kind === "Vector2i" ||
    field.kind === "Color"
  );
}

function isSpaceTriggerPopoverField(field: GdFieldDef): boolean {
  return (
    field.kind === "enum" ||
    field.kind === "flags" ||
    field.kind === "file" ||
    field.kind === "ext_resource" ||
    isFlattenableSimpleArrayField(field) ||
    (field.kind === "dictionary" && isSimpleDictValueKind(field.valueKind))
  );
}

function getFileColDefaultWidth(preset: ColWidthPreset): number {
  switch (preset) {
    case "compact":
      return 134;
    case "wide":
      return 222;
    default:
      return 172;
  }
}

function getColPresetMultiplier(preset: ColWidthPreset): number {
  switch (preset) {
    case "compact":
      return 0.64;
    case "wide":
      return 1.0;
    default:
      return 0.82;
  }
}

function getDefaultFieldWidth(field: GdFieldDef, preset: ColWidthPreset): number {
  let base = 148;
  let minFloor = 72;
  switch (field.kind) {
    case "bool":
      base = 92;
      minFloor = 72;
      break;
    case "int":
    case "float":
      base = 110;
      minFloor = 72;
      break;
    case "enum":
      base = 155;
      minFloor = 96;
      break;
    case "Vector2":
    case "Vector2i":
      base = 155;
      minFloor = 104;
      break;
    case "Color":
      base = 150;
      minFloor = 108;
      break;
    case "String":
    case "StringName":
      base = field.multiline ? 220 : 170;
      minFloor = 96;
      break;
    case "ext_resource":
    case "file":
      base = 190;
      minFloor = 112;
      break;
    case "sub_resource":
      base = 210;
      minFloor = 120;
      break;
    case "array":
      base = field.elementKind === "sub_resource" ? 250 : 185;
      minFloor = field.elementKind === "sub_resource" ? 136 : 112;
      break;
    case "dictionary":
      base = isDrawerDictField(field) ? 240 : 205;
      minFloor = 128;
      break;
    default:
      base = 145;
      minFloor = 88;
  }
  return Math.max(minFloor, Math.round(base * getColPresetMultiplier(preset)));
}

function getDensityPadding(density: RowDensity): {
  cellPy: string;
  labelPy: string;
  groupPy: string;
} {
  switch (density) {
    case "compact":
      return { cellPy: "py-[2px]", labelPy: "py-[2px]", groupPy: "py-[3px]" };
    case "relaxed":
      return { cellPy: "py-[7px]", labelPy: "py-[7px]", groupPy: "py-[7px]" };
    default:
      return { cellPy: "py-[4px]", labelPy: "py-[4px]", groupPy: "py-[5px]" };
  }
}

function splitFileNameExt(fileName: string): { stem: string; ext: string } {
  if (fileName.toLowerCase().endsWith(".tres")) {
    return {
      stem: fileName.slice(0, -5),
      ext: fileName.slice(-5),
    };
  }
  return { stem: fileName, ext: "" };
}

export const DataGrid: React.FC<DataGridProps> = ({
  projectRoot,
  sheetId,
  viewMode,
  displaySettings,
  fieldAliases,
  groupAliases,
  fileSearchQuery,
  fieldSearchQuery,
  fieldSearchGroupOnly,
  baseClass,
  rows,
  sheets,
  rowsBySheet,
  externalTresCache,
  extInlineBaselines,
  locateTarget,
  index,
  columnWidths,
  collapsedGroups,
  flattenedFields,
  selectedDrawerCell,
  disableKeyboardScroll = false,
  onColumnWidthChange,
  onSetFieldFlattened,
  onReorderRows,
  onToggleGroup,
  onExpandGroup,
  onSetFieldAlias,
  onSetGroupAlias,
  onUpdateRowDoc,
  onBatchUpdateRowDocs,
  onFinishCoalescedEdit,
  onOpenSubResourceDrawer,
  onSelectNonSubResource,
  onCloneRow,
  onCopyFullTres,
  onRevertRow,
  onNotify,
  onEnsureExternalTresLoaded,
  onRecordExtInlineBaseline,
  onNavigateToExternalResource,
  cellClipboardRef,
  onRegisterCommitActiveCell,
  localization,
}) => {
  const { t, tPlural } = useI18n();
  const [virtualArrayDisplayLengths, setVirtualArrayDisplayLengths] = useState<
    Record<string, number>
  >({});
  const [expandedMultilineFields, setExpandedMultilineFields] = useState<
    Record<string, boolean>
  >({});
  const [holdExpandedTarget, setHoldExpandedTarget] = useState<{
    rowResPath: string;
    fieldKey: string;
  } | null>(null);
  const holdExpandedCleanupRef = useRef<(() => void) | null>(null);
  const [selectedCell, setSelectedCell] = useState<CellCoord | null>(null);
  const [selectionAnchor, setSelectionAnchor] = useState<CellCoord | null>(null);
  const [selectionCursor, setSelectionCursor] = useState<CellCoord | null>(null);
  const [selectedCellKeys, setSelectedCellKeys] = useState<Set<string>>(
    () => new Set()
  );
  const [editingCell, setEditingCell] = useState<CellEditSession | null>(null);
  const [pendingDictKeyFocus, setPendingDictKeyFocus] = useState<{
    rowResPath: string;
    fieldKey: string;
    token: number;
  } | null>(null);
  const lastScrolledDictFocusTokenRef = useRef(0);
  const [locatedFile, setLocatedFile] = useState<{
    resPath: string;
    token: number;
  } | null>(null);
  const lastHandledLocateTokenRef = useRef(0);
  const locateCleanupRef = useRef<(() => void) | null>(null);
  const cancelLocatedHighlight = useCallback(() => {
    locateCleanupRef.current?.();
    locateCleanupRef.current = null;
    setLocatedFile((prev) => (prev ? null : prev));
  }, []);
  const fileHeaderRefs = useRef<Map<string, HTMLElement>>(new Map());
  const [copiedSource, setCopiedSource] = useState<{
    keys: Set<string>;
    flashToken: number;
  } | null>(null);
  const localClipboardRef = useRef<GridClipboardPayload | null>(null);
  const activeClipboardRef = cellClipboardRef ?? localClipboardRef;
  const editTokenRef = useRef(1);
  const dragSelectCleanupRef = useRef<(() => void) | null>(null);
  const modifierReleaseCleanupRef = useRef<(() => void) | null>(null);
  const clickSuppressionRef = useRef(createGridClickSuppressionController());
  const cellRefs = useRef<Map<string, HTMLTableCellElement>>(new Map());
  const theadRef = useRef<HTMLTableSectionElement>(null);
  const imeProxyRef = useRef<HTMLInputElement>(null);
  const imeComposingRef = useRef(false);
  const imeAbortOnNextEndRef = useRef(false);
  const [imeProxyPos, setImeProxyPos] = useState<{ left: number; top: number }>({
    left: 0,
    top: 0,
  });
  const [imePreview, setImePreview] = useState<{
    rowResPath: string;
    fieldKey: string;
    text: string;
  } | null>(null);

  // Row / file right-click context menu
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    row: LoadedTresRow;
  } | null>(null);

  // Field / Group right-click context menus & inline custom name editing
  const [fieldContextMenu, setFieldContextMenu] = useState<{
    x: number;
    y: number;
    field: GdFieldDef;
    currentAlias: string;
  } | null>(null);
  const [groupContextMenu, setGroupContextMenu] = useState<{
    x: number;
    y: number;
    rawGroupName: string;
    currentCustomName: string;
  } | null>(null);
  const [cellContextMenu, setCellContextMenu] = useState<{
    x: number;
    y: number;
    rowResPath: string;
    fieldKey: string;
    anchorRect: LocalizationPopoverAnchorRect;
  } | null>(null);
  const [arrayRowContextMenu, setArrayRowContextMenu] = useState<{
    x: number;
    y: number;
    slotKind: "array" | "dict_entry";
    parentField: GdFieldDef;
    slotIndex: number;
    isPureEmptyTrailing: boolean;
    currentDisplayLength: number;
    currentMaxDataLength: number;
  } | null>(null);
  const [editingAlias, setEditingAlias] = useState<{
    fieldKey: string;
    definedIn: string;
    fieldName: string;
    draft: string;
  } | null>(null);
  const [editingGroupName, setEditingGroupName] = useState<{
    rawGroupName: string;
    draft: string;
  } | null>(null);
  const groupClickTimerRef = useRef<number | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [isScrolledX, setIsScrolledX] = useState(false);
  const [isScrolledY, setIsScrolledY] = useState(false);
  const [headerShadowMetrics, setHeaderShadowMetrics] = useState<{
    top: number;
    rightInset: number;
  }>({ top: 0, rightInset: 0 });

  const handleGridScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    const scrolledX = e.currentTarget.scrollLeft > 0;
    const scrolledY = e.currentTarget.scrollTop > 0;
    setIsScrolledX((prev) => (prev === scrolledX ? prev : scrolledX));
    setIsScrolledY((prev) => (prev === scrolledY ? prev : scrolledY));
    setContextMenu((prev) => (prev ? null : prev));
    setFieldContextMenu((prev) => (prev ? null : prev));
    setGroupContextMenu((prev) => (prev ? null : prev));
    setCellContextMenu((prev) => (prev ? null : prev));
    setArrayRowContextMenu((prev) => (prev ? null : prev));
  }, []);

  useEffect(() => {
    const el = scrollContainerRef.current;
    const scrolledX = (el?.scrollLeft ?? 0) > 0;
    const scrolledY = (el?.scrollTop ?? 0) > 0;
    setIsScrolledX((prev) => (prev === scrolledX ? prev : scrolledX));
    setIsScrolledY((prev) => (prev === scrolledY ? prev : scrolledY));
  }, [sheetId, viewMode]);

  // Measure sticky <thead> bottom edge & vertical scrollbar width so the single continuous
  // bottom shadow strip sits seamlessly beneath the entire header without per-<th> bleed.
  useEffect(() => {
    const scroller = scrollContainerRef.current;
    const thead = theadRef.current;
    if (!scroller || !thead) return;

    const syncMetrics = () => {
      const top = thead.offsetHeight;
      const rightInset = Math.max(0, scroller.offsetWidth - scroller.clientWidth);
      setHeaderShadowMetrics((prev) =>
        prev.top === top && prev.rightInset === rightInset
          ? prev
          : { top, rightInset }
      );
    };

    syncMetrics();

    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", syncMetrics);
      return () => window.removeEventListener("resize", syncMetrics);
    }

    const ro = new ResizeObserver(syncMetrics);
    ro.observe(thead);
    ro.observe(scroller);
    return () => ro.disconnect();
  }, [
    viewMode,
    sheetId,
    displaySettings.fontSize,
    displaySettings.rowDensity,
    rows.length,
    collapsedGroups,
  ]);

  // 1. Shift + Mouse Wheel horizontal scrolling (non-passive so preventDefault works cleanly)
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.shiftKey) return;
      let delta =
        Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (delta === 0) return;
      if (e.deltaMode === 1) delta *= 28;
      else if (e.deltaMode === 2) delta *= el.clientWidth * 0.8;
      e.preventDefault();
      el.scrollLeft += delta;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [viewMode]);

  // 2. Middle mouse button drag-to-pan viewport
  const middlePanCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    return () => {
      middlePanCleanupRef.current?.();
      middlePanCleanupRef.current = null;
    };
  }, []);

  const handleMiddleDragStart = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (e.button !== 1) return;
      const el = scrollContainerRef.current;
      if (!el) return;
      e.preventDefault();
      middlePanCleanupRef.current?.();

      const startX = e.clientX;
      const startY = e.clientY;
      const startScrollLeft = el.scrollLeft;
      const startScrollTop = el.scrollTop;
      const prevCursor = document.body.style.cursor;
      const prevSelect = document.body.style.userSelect;
      document.body.style.cursor = "grabbing";
      document.body.style.userSelect = "none";

      const onMove = (me: MouseEvent) => {
        el.scrollLeft = startScrollLeft - (me.clientX - startX);
        el.scrollTop = startScrollTop - (me.clientY - startY);
      };
      const cleanup = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", cleanup);
        window.removeEventListener("blur", cleanup);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevSelect;
        middlePanCleanupRef.current = null;
      };
      middlePanCleanupRef.current = cleanup;
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", cleanup);
      window.addEventListener("blur", cleanup);
    },
    []
  );

  // 3. Smooth frame-1 rAF arrow-key fine-grained scrolling (no initial jump, no hold delay, gentle damping)
  // Automatically yields to cell navigation while any cell is in Selected state; resumes immediately after Esc.
  const keyboardScrollDisabledRef = useRef(false);
  keyboardScrollDisabledRef.current =
    disableKeyboardScroll ||
    !!selectedCell ||
    selectedCellKeys.size > 0 ||
    !!contextMenu ||
    !!fieldContextMenu ||
    !!groupContextMenu ||
    !!cellContextMenu ||
    !!arrayRowContextMenu ||
    !!editingAlias ||
    !!editingGroupName;

  useEffect(() => {
    const ARROW_KEYS = new Set([
      "ArrowUp",
      "ArrowDown",
      "ArrowLeft",
      "ArrowRight",
    ]);
    const MAX_SPEED_X = 460; // px/s — gentle, precise horizontal pan
    const MAX_SPEED_Y = 440; // px/s — gentle, precise vertical pan
    const ACCEL_RATE = 18; // exponential ramp-in rate (1/s)
    const DECEL_RATE = 16; // soft exponential damping tail (1/s)
    const STOP_EPSILON = 4; // px/s cutoff

    const heldKeys = new Set<string>();
    let vx = 0;
    let vy = 0;
    let carryX = 0;
    let carryY = 0;
    let rafId: number | null = null;
    let lastFrameTs = 0;

    const shouldBlockArrowScroll = (e: KeyboardEvent): boolean => {
      if (keyboardScrollDisabledRef.current) return true;
      if (e.ctrlKey || e.metaKey || e.altKey) return true;
      if (e.defaultPrevented || e.isComposing) return true;

      const active = document.activeElement as HTMLElement | null;
      if (active) {
        const tag = active.tagName.toUpperCase();
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          active.isContentEditable
        ) {
          return true;
        }
        if (
          active.closest(
            '[role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"], [role="combobox"], [data-popover-open="true"]'
          )
        ) {
          return true;
        }
      }

      if (
        document.querySelector(
          '[role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"], [data-popover-open="true"]'
        )
      ) {
        return true;
      }

      return false;
    };

    const hardStop = () => {
      heldKeys.clear();
      vx = 0;
      vy = 0;
      carryX = 0;
      carryY = 0;
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const tick = (now: number) => {
      if (keyboardScrollDisabledRef.current) {
        hardStop();
        return;
      }

      const el = scrollContainerRef.current;
      if (!el) {
        hardStop();
        return;
      }

      const dt =
        lastFrameTs > 0
          ? Math.min(0.05, Math.max(0.001, (now - lastFrameTs) / 1000))
          : 1 / 60;
      lastFrameTs = now;

      let inputX =
        (heldKeys.has("ArrowRight") ? 1 : 0) -
        (heldKeys.has("ArrowLeft") ? 1 : 0);
      let inputY =
        (heldKeys.has("ArrowDown") ? 1 : 0) -
        (heldKeys.has("ArrowUp") ? 1 : 0);

      if (inputX !== 0 && inputY !== 0) {
        inputX *= Math.SQRT1_2;
        inputY *= Math.SQRT1_2;
      }

      const targetVx = inputX * MAX_SPEED_X;
      const targetVy = inputY * MAX_SPEED_Y;

      const alphaX = 1 - Math.exp(-(targetVx !== 0 ? ACCEL_RATE : DECEL_RATE) * dt);
      const alphaY = 1 - Math.exp(-(targetVy !== 0 ? ACCEL_RATE : DECEL_RATE) * dt);

      vx += (targetVx - vx) * alphaX;
      vy += (targetVy - vy) * alphaY;

      if (targetVx === 0 && Math.abs(vx) < STOP_EPSILON) {
        vx = 0;
        carryX = 0;
      }
      if (targetVy === 0 && Math.abs(vy) < STOP_EPSILON) {
        vy = 0;
        carryY = 0;
      }

      if (vx !== 0) {
        carryX += vx * dt;
        const stepX = Math.trunc(carryX);
        if (stepX !== 0) {
          const prevLeft = el.scrollLeft;
          el.scrollLeft += stepX;
          carryX -= stepX;
          if (el.scrollLeft === prevLeft) {
            vx = 0;
            carryX = 0;
          }
        }
      }

      if (vy !== 0) {
        carryY += vy * dt;
        const stepY = Math.trunc(carryY);
        if (stepY !== 0) {
          const prevTop = el.scrollTop;
          el.scrollTop += stepY;
          carryY -= stepY;
          if (el.scrollTop === prevTop) {
            vy = 0;
            carryY = 0;
          }
        }
      }

      if (heldKeys.size > 0 || vx !== 0 || vy !== 0) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        rafId = null;
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (!ARROW_KEYS.has(e.key)) return;
      if (shouldBlockArrowScroll(e)) {
        hardStop();
        return;
      }
      if (!scrollContainerRef.current) return;

      // Always prevent native WebView2 arrow scrolling (including repeats) to avoid double-scroll jitter
      e.preventDefault();

      if (!heldKeys.has(e.key)) {
        heldKeys.add(e.key);
        if (rafId === null) {
          lastFrameTs = performance.now();
          rafId = window.requestAnimationFrame(tick);
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (!ARROW_KEYS.has(e.key)) return;
      heldKeys.delete(e.key);
    };

    const onVisibilityOrBlur = () => hardStop();

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onVisibilityOrBlur);
    document.addEventListener("visibilitychange", onVisibilityOrBlur);
    return () => {
      hardStop();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onVisibilityOrBlur);
      document.removeEventListener("visibilitychange", onVisibilityOrBlur);
    };
  }, []);

  const densityPad = getDensityPadding(displaySettings.rowDensity);
  const fontCls = "text-[length:var(--ts-font-size,12px)]";
  const propColWidth = columnWidths["__prop_col__"] ?? 232;

  const fileReorder = usePointerAxisReorder({
    itemCount: rows.length,
    axis: viewMode === "transposed" ? "horizontal" : "vertical",
    thresholdPx: 5,
    scrollContainerRef,
    leadingOffsetPx: viewMode === "transposed" ? propColWidth : 64,
    onReorder: (fromIdx, toIdx) => {
      const fromRow = rows[fromIdx];
      const toRow = rows[toIdx];
      if (fromRow && toRow && fromRow.resPath !== toRow.resPath) {
        onReorderRows(fromRow.resPath, toRow.resPath);
      }
    },
  });

  const frozenRightShadowCls = isScrolledX
    ? "after:content-[''] after:pointer-events-none after:absolute after:top-0 after:bottom-0 after:-right-[10px] after:w-[10px] after:bg-gradient-to-r after:from-black/35 after:to-transparent"
    : "";

  const frozenRightEdgeCls = `${
    isScrolledX
      ? "border-r border-r-[#464654]"
      : "border-r border-r-[#3b3b45]"
  } ${frozenRightShadowCls}`;

  // Use solid opaque bottom borders on sticky header cells (never per-<th> hanging shadows
  // that would bleed over the lower-z-index left sticky column during horizontal scrolling).
  const frozenBottomEdgeCls = isScrolledY
    ? "border-b border-b-[#464654]"
    : "border-b border-b-[#3b3b45]";

  const frozenCornerEdgeCls = `${
    isScrolledX
      ? "border-r border-r-[#464654]"
      : "border-r border-r-[#3b3b45]"
  } ${
    isScrolledY
      ? "border-b border-b-[#464654]"
      : "border-b border-b-[#3b3b45]"
  } ${frozenRightShadowCls}`;

  const getAlias = useCallback(
    (field: GdFieldDef): string => {
      return (
        fieldAliases[field.definedIn]?.[field.name] ??
        fieldAliases[baseClass.className]?.[field.name] ??
        ""
      );
    },
    [fieldAliases, baseClass.className]
  );

  const getGroupCustomName = useCallback(
    (rawGroupName: string): string => {
      if (!rawGroupName) return "";
      return groupAliases[baseClass.className]?.[rawGroupName] ?? "";
    },
    [groupAliases, baseClass.className]
  );

  // Sample res:// paths per Array[String] field across all rows (so empty cells still recognize path arrays)
  const columnSamplePathsByField = useMemo(() => {
    const map: Record<string, string[]> = {};
    for (const row of rows) {
      for (const prop of row.doc.resource.properties) {
        if (
          prop.value.kind === "typed_array" ||
          prop.value.kind === "array"
        ) {
          for (const it of prop.value.items) {
            if (it.kind === "string" && it.value.startsWith("res://")) {
              if (!map[prop.key]) map[prop.key] = [];
              if (map[prop.key].length < 8) map[prop.key].push(it.value);
            }
          }
        }
      }
    }
    return map;
  }, [rows]);

  // Merge fields from baseClass + any subclass fields present in loaded rows
  const allSheetFields = useMemo(() => {
    const merged: GdFieldDef[] = [...baseClass.allFields];
    const seen = new Set(merged.map((f) => f.name));
    for (const row of rows) {
      const cls = resolveRootResourceClass(row.doc, index);
      if (cls && cls.className !== baseClass.className) {
        for (const f of cls.allFields) {
          if (!seen.has(f.name)) {
            seen.add(f.name);
            merged.push(f);
          }
        }
      }
    }
    return merged;
  }, [baseClass, rows, index]);

  // Sheet-wide String / StringName dictionary key candidates sorted by frequency
  const dictKeySuggestionsByField = useMemo(() => {
    const map: Record<string, string[]> = {};
    const rowDocs = rows.map((r) => r.doc);
    for (const f of allSheetFields) {
      if (
        f.kind === "dictionary" &&
        (f.keyKind === "String" || f.keyKind === "StringName")
      ) {
        const keys = collectSheetStringDictKeys(rowDocs, f);
        if (keys.length > 0) {
          map[f.name] = keys;
        }
      }
    }
    return map;
  }, [rows, allSheetFields]);

  const parsedFieldSearch = useMemo(
    () => parseFieldSearch(fieldSearchQuery, fieldSearchGroupOnly),
    [fieldSearchQuery, fieldSearchGroupOnly]
  );

  const addVirtualArraySlot = useCallback(
    (
      arrayField: GdFieldDef,
      currentDisplayLength: number,
      maxLength?: number | null
    ) => {
      const storageKey = `${sheetId}::${arrayField.name}`;
      setVirtualArrayDisplayLengths((prev) => {
        const nextLen =
          Math.max(prev[storageKey] ?? 0, currentDisplayLength) + 1;
        if (maxLength !== null && maxLength !== undefined && nextLen > maxLength) {
          return prev;
        }
        return {
          ...prev,
          [storageKey]: nextLen,
        };
      });
    },
    [sheetId]
  );

  const removeVirtualArraySlot = useCallback(
    (
      arrayField: GdFieldDef,
      currentDisplayLength: number,
      currentMaxDataLength: number
    ) => {
      const storageKey = `${sheetId}::${arrayField.name}`;
      const nextLen = Math.max(currentMaxDataLength, currentDisplayLength - 1);
      setVirtualArrayDisplayLengths((prev) => {
        if (nextLen <= currentMaxDataLength) {
          if (!(storageKey in prev)) return prev;
          const next = { ...prev };
          delete next[storageKey];
          return next;
        }
        return { ...prev, [storageKey]: nextLen };
      });
    },
    [sheetId]
  );

  const pinVirtualArrayDisplayLength = useCallback(
    (arrayFieldName: string, minDisplayLength: number) => {
      if (minDisplayLength <= 0) return;
      const storageKey = `${sheetId}::${arrayFieldName}`;
      setVirtualArrayDisplayLengths((prev) => {
        const cur = prev[storageKey] ?? 0;
        if (cur >= minDisplayLength) return prev;
        return { ...prev, [storageKey]: minDisplayLength };
      });
    },
    [sheetId]
  );

  const effectiveFlattenedFields = useMemo(
    () => filterValidFlattenedFields(flattenedFields, allSheetFields, index),
    [flattenedFields, allSheetFields, index]
  );

  const collapseFlattenedField = useCallback(
    (fieldName: string) => {
      onSetFieldFlattened(sheetId, fieldName, false);
      const storageKey = `${sheetId}::${fieldName}`;
      setVirtualArrayDisplayLengths((prev) => {
        if (!(storageKey in prev)) return prev;
        const next = { ...prev };
        delete next[storageKey];
        return next;
      });
    },
    [onSetFieldFlattened, sheetId]
  );

  // Build field groups directly so 0-length flattened Arrays retain their group header & `+ 新增一项` row,
  // and every flattened SubResource / Array[T] group exposes a selectable `headerItem`.
  const fieldGroups = useMemo<FieldGroup[]>(() => {
    const groups: FieldGroup[] = [];
    const rowDocs = rows.map((r) => r.doc);

    for (const f of allSheetFields) {
      const groupParts = [f.category, f.group].filter(Boolean);
      const baseGroupName = groupParts.length > 0 ? groupParts.join(" / ") : "";

      if (
        f.kind === "sub_resource" &&
        effectiveFlattenedFields[f.name] &&
        f.resourceType &&
        index.classes[f.resourceType] &&
        index.classes[f.resourceType].allFields.length > 0
      ) {
        const subCls = index.classes[f.resourceType];
        const flattenedGroupName = baseGroupName
          ? `${baseGroupName} › ${f.name}`
          : f.name;
        const groupKey = `${sheetId}::${flattenedGroupName}`;
        const rawSubItems: FieldItem[] = subCls.allFields.map((sf) => ({
          key: `${f.name}.${sf.name}`,
          groupName: flattenedGroupName,
          field: sf,
          parentSubField: f,
          defaultWidth: getDefaultFieldWidth(
            sf,
            displaySettings.defaultColWidth
          ),
        }));
        const matchedSubItems = parsedFieldSearch.isActive
          ? rawSubItems.filter((item) =>
              matchesFieldSearchItem(
                {
                  key: item.key,
                  fieldName: item.field.name,
                  fieldAlias: getAlias(item.field),
                  groupName: item.groupName,
                  groupAlias:
                    getGroupCustomName(item.groupName) || getAlias(f),
                },
                parsedFieldSearch
              )
            )
          : rawSubItems;

        if (parsedFieldSearch.isActive && matchedSubItems.length === 0) {
          continue;
        }

        const headerItem: FieldItem = {
          key: `__hdr__:${f.name}`,
          groupName: flattenedGroupName,
          field: f,
          isFlattenedHeader: true,
          defaultWidth: getDefaultFieldWidth(f, displaySettings.defaultColWidth),
        };

        groups.push({
          groupKey,
          label: flattenedGroupName,
          items: matchedSubItems,
          collapsed: parsedFieldSearch.isActive
            ? false
            : !!collapsedGroups[groupKey],
          parentSubField: f,
          headerItem,
        });
        continue;
      }

      if (isFlattenableSimpleArrayField(f) && effectiveFlattenedFields[f.name]) {
        const flattenedGroupName = baseGroupName
          ? `${baseGroupName} › ${f.name}`
          : f.name;
        const groupKey = `${sheetId}::${flattenedGroupName}`;

        if (parsedFieldSearch.isActive) {
          const matchesArray = matchesFieldSearchItem(
            {
              key: f.name,
              fieldName: f.name,
              fieldAlias: getAlias(f),
              groupName: flattenedGroupName,
              groupAlias:
                getGroupCustomName(flattenedGroupName) || getAlias(f),
            },
            parsedFieldSearch
          );
          if (!matchesArray) continue;
        }

        const maxDataLen = computeFlattenedArrayMaxLength(rowDocs, f);
        const virtualMin =
          virtualArrayDisplayLengths[`${sheetId}::${f.name}`] ?? 0;
        const displayLength = Math.max(maxDataLen, virtualMin);
        const arrayItems: FieldItem[] = [];
        for (let i = 0; i < displayLength; i++) {
          const elemField = createArrayElementFieldDef(f, i);
          arrayItems.push({
            key: `${f.name}[${i}]`,
            groupName: flattenedGroupName,
            field: elemField,
            parentArrayField: f,
            arrayIndex: i,
            defaultWidth: getDefaultFieldWidth(
              elemField,
              displaySettings.defaultColWidth
            ),
          });
        }

        const headerItem: FieldItem = {
          key: `__hdr__:${f.name}`,
          groupName: flattenedGroupName,
          field: f,
          isFlattenedHeader: true,
          defaultWidth: getDefaultFieldWidth(f, displaySettings.defaultColWidth),
        };

        groups.push({
          groupKey,
          label: flattenedGroupName,
          items: arrayItems,
          collapsed: parsedFieldSearch.isActive
            ? false
            : !!collapsedGroups[groupKey],
          parentArrayField: f,
          headerItem,
          arrayDisplayLength: displayLength,
          arrayMaxDataLength: maxDataLen,
        });
        continue;
      }

      if (isFlattenableDictField(f) && effectiveFlattenedFields[f.name]) {
        const flattenedGroupName = baseGroupName
          ? `${baseGroupName} › ${f.name}`
          : f.name;
        const groupKey = `${sheetId}::${flattenedGroupName}`;

        if (parsedFieldSearch.isActive) {
          const matchesDict = matchesFieldSearchItem(
            {
              key: f.name,
              fieldName: f.name,
              fieldAlias: getAlias(f),
              groupName: flattenedGroupName,
              groupAlias:
                getGroupCustomName(flattenedGroupName) || getAlias(f),
            },
            parsedFieldSearch
          );
          if (!matchesDict) continue;
        }

        const maxDataLen = computeFlattenedDictMaxLength(rowDocs, f);
        const maxKeyCount = getDictKeyMaxCount(f, index);
        const virtualMin =
          virtualArrayDisplayLengths[`${sheetId}::${f.name}`] ?? 0;
        const cappedVirtualMin =
          maxKeyCount !== null ? Math.min(virtualMin, maxKeyCount) : virtualMin;
        const displayLength = Math.max(maxDataLen, cappedVirtualMin);
        const entryDefaultWidth = Math.max(
          204,
          Math.round(256 * getColPresetMultiplier(displaySettings.defaultColWidth))
        );
        const dictEntryItems: FieldItem[] = [];
        for (let i = 0; i < displayLength; i++) {
          const entryField = createDictEntryFieldDef(f, i);
          dictEntryItems.push({
            key: `${f.name}[entry:${i}]`,
            groupName: flattenedGroupName,
            field: entryField,
            parentDictField: f,
            dictEntryIndex: i,
            defaultWidth: entryDefaultWidth,
          });
        }

        const headerItem: FieldItem = {
          key: `__hdr__:${f.name}`,
          groupName: flattenedGroupName,
          field: f,
          isFlattenedHeader: true,
          defaultWidth: getDefaultFieldWidth(f, displaySettings.defaultColWidth),
        };

        groups.push({
          groupKey,
          label: flattenedGroupName,
          items: dictEntryItems,
          collapsed: parsedFieldSearch.isActive
            ? false
            : !!collapsedGroups[groupKey],
          parentDictField: f,
          headerItem,
          dictDisplayLength: displayLength,
          dictMaxDataLength: maxDataLen,
          dictMaxKeyCount: maxKeyCount,
        });
        continue;
      }

      const item: FieldItem = {
        key: f.name,
        groupName: baseGroupName,
        field: f,
        defaultWidth: getDefaultFieldWidth(f, displaySettings.defaultColWidth),
      };

      if (parsedFieldSearch.isActive) {
        const matched = matchesFieldSearchItem(
          {
            key: item.key,
            fieldName: item.field.name,
            fieldAlias: getAlias(item.field),
            groupName: item.groupName,
            groupAlias: getGroupCustomName(item.groupName),
          },
          parsedFieldSearch
        );
        if (!matched) continue;
      }

      const last = groups[groups.length - 1];
      if (
        last &&
        last.label === baseGroupName &&
        !last.parentSubField &&
        !last.parentArrayField &&
        !last.parentDictField
      ) {
        last.items.push(item);
      } else {
        const groupKey = `${sheetId}::${baseGroupName || "__ungrouped__"}`;
        groups.push({
          groupKey,
          label: baseGroupName,
          items: [item],
          collapsed: parsedFieldSearch.isActive
            ? false
            : baseGroupName
            ? !!collapsedGroups[groupKey]
            : false,
        });
      }
    }

    return groups;
  }, [
    allSheetFields,
    effectiveFlattenedFields,
    virtualArrayDisplayLengths,
    rows,
    index,
    sheetId,
    collapsedGroups,
    displaySettings.defaultColWidth,
    parsedFieldSearch,
    getAlias,
    getGroupCustomName,
  ]);

  const fieldItems = useMemo<FieldItem[]>(
    () => fieldGroups.flatMap((g) => g.items),
    [fieldGroups]
  );

  // Track which rows have unsaved changes inside each collapsed group (indexed by fieldGroups position
  // to avoid collisions when a flattened SubResource/Array splits a normal @export_group into two segments).
  const collapsedGroupDirtyByIndex = useMemo<(Set<string> | null)[]>(() => {
    return fieldGroups.map((g) => {
      if (!g.collapsed || !g.label) return null;
      const checkInput = {
        parentSubFieldName: g.parentSubField?.name,
        parentArrayFieldName: g.parentArrayField?.name,
        parentDictFieldName: g.parentDictField?.name,
        fieldNames: g.items.map((it) => it.field.name),
      };
      const dirtyRows = new Set<string>();
      for (const row of rows) {
        if (isGroupDirtyForRow(row.dirtyFields, checkInput)) {
          dirtyRows.add(row.resPath);
        }
      }
      return dirtyRows.size > 0 ? dirtyRows : null;
    });
  }, [fieldGroups, rows]);

  const startResize = useCallback(
    (colKey: string, initialWidth: number, e: React.MouseEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX;
      const onMove = (me: MouseEvent) => {
        const nextW = Math.max(
          72,
          Math.min(540, initialWidth + (me.clientX - startX))
        );
        onColumnWidthChange(colKey, nextW);
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [onColumnWidthChange]
  );

  useEffect(() => {
    if (
      !contextMenu &&
      !fieldContextMenu &&
      !groupContextMenu &&
      !cellContextMenu &&
      !arrayRowContextMenu
    ) {
      return;
    }
    const close = () => {
      setContextMenu(null);
      setFieldContextMenu(null);
      setGroupContextMenu(null);
      setArrayRowContextMenu(null);
      setCellContextMenu(null);
      setArrayRowContextMenu(null);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("blur", close);
    };
  }, [
    contextMenu,
    fieldContextMenu,
    groupContextMenu,
    cellContextMenu,
    arrayRowContextMenu,
  ]);

  // Flat ordered list of currently visible selectable field items (including flattened group header cells)
  const visibleFieldItems = useMemo<FieldItem[]>(() => {
    const list: FieldItem[] = [];
    for (const g of fieldGroups) {
      if (g.headerItem && (viewMode === "transposed" || !g.collapsed)) {
        list.push(g.headerItem);
      }
      if (!g.collapsed) {
        for (const it of g.items) list.push(it);
      }
    }
    return list;
  }, [fieldGroups, viewMode]);

  const rowResPaths = useMemo(() => rows.map((r) => r.resPath), [rows]);
  const visibleFieldKeys = useMemo(
    () => visibleFieldItems.map((f) => f.key),
    [visibleFieldItems]
  );

  const rowIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    rows.forEach((r, i) => map.set(r.resPath, i));
    return map;
  }, [rows]);

  const visibleFieldIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    visibleFieldItems.forEach((f, i) => map.set(f.key, i));
    return map;
  }, [visibleFieldItems]);

  const isMultilineFieldExpanded = useCallback(
    (fieldKey: string) =>
      Boolean(expandedMultilineFields[`${sheetId}::${fieldKey}`]),
    [expandedMultilineFields, sheetId]
  );

  const toggleMultilineFieldExpanded = useCallback(
    (fieldKey: string) => {
      const storageKey = `${sheetId}::${fieldKey}`;
      setExpandedMultilineFields((prev) => ({
        ...prev,
        [storageKey]: !prev[storageKey],
      }));
    },
    [sheetId]
  );

  const clearHoldExpandedTarget = useCallback(() => {
    holdExpandedCleanupRef.current?.();
    holdExpandedCleanupRef.current = null;
    setHoldExpandedTarget((prev) => (prev ? null : prev));
  }, []);

  const armHoldExpandedTarget = useCallback(
    (target: { rowResPath: string; fieldKey: string }) => {
      holdExpandedCleanupRef.current?.();
      holdExpandedCleanupRef.current = null;
      setHoldExpandedTarget(target);

      let releaseTimer: number | null = null;
      const release = () => {
        window.removeEventListener("mouseup", release, true);
        window.removeEventListener("blur", release);
        // Release after browser click & React selection settle so row collapse never shifts the target row
        releaseTimer = window.setTimeout(() => {
          releaseTimer = null;
          holdExpandedCleanupRef.current = null;
          setHoldExpandedTarget(null);
        }, 0);
      };

      holdExpandedCleanupRef.current = () => {
        window.removeEventListener("mouseup", release, true);
        window.removeEventListener("blur", release);
        if (releaseTimer !== null) {
          window.clearTimeout(releaseTimer);
          releaseTimer = null;
        }
      };

      window.addEventListener("mouseup", release, true);
      window.addEventListener("blur", release);
    },
    []
  );

  // Clear selection & copy highlight when switching sheets
  useEffect(() => {
    setSelectedCell(null);
    setSelectionAnchor(null);
    setSelectionCursor(null);
    setSelectedCellKeys(new Set());
    setEditingCell(null);
    setPendingDictKeyFocus(null);
    setCopiedSource(null);
    clearHoldExpandedTarget();
    cancelLocatedHighlight();
  }, [sheetId, cancelLocatedHighlight, clearHoldExpandedTarget]);

  // Ensure any locate timers/listeners clean up on unmount
  useEffect(() => {
    return () => {
      locateCleanupRef.current?.();
      locateCleanupRef.current = null;
    };
  }, []);

  // Auto-scroll to target file column/row after jumping from an external resource,
  // then play a ~0.8s soft-blue flash & smooth fade-out before clearing highlight state.
  useEffect(() => {
    if (!locateTarget || locateTarget.sheetId !== sheetId) return;
    if (locateTarget.token === lastHandledLocateTokenRef.current) return;
    if (!rows.some((r) => r.resPath === locateTarget.resPath)) return;

    lastHandledLocateTokenRef.current = locateTarget.token;
    cancelLocatedHighlight();

    let cancelled = false;
    let scrollFallbackTimer: number | null = null;
    let fadeClearTimer: number | null = null;
    let scrollEndTarget: HTMLDivElement | null = null;
    let scrollEndHandler: (() => void) | null = null;

    const cleanupPending = () => {
      cancelled = true;
      if (scrollFallbackTimer !== null) {
        window.clearTimeout(scrollFallbackTimer);
        scrollFallbackTimer = null;
      }
      if (fadeClearTimer !== null) {
        window.clearTimeout(fadeClearTimer);
        fadeClearTimer = null;
      }
      if (scrollEndTarget && scrollEndHandler) {
        scrollEndTarget.removeEventListener("scrollend", scrollEndHandler);
        scrollEndTarget = null;
        scrollEndHandler = null;
      }
    };

    const startFlash = () => {
      if (cancelled) return;
      if (scrollFallbackTimer !== null) {
        window.clearTimeout(scrollFallbackTimer);
        scrollFallbackTimer = null;
      }
      if (scrollEndTarget && scrollEndHandler) {
        scrollEndTarget.removeEventListener("scrollend", scrollEndHandler);
        scrollEndTarget = null;
        scrollEndHandler = null;
      }
      setLocatedFile({
        resPath: locateTarget.resPath,
        token: locateTarget.token,
      });
      fadeClearTimer = window.setTimeout(() => {
        fadeClearTimer = null;
        if (!cancelled) {
          setLocatedFile(null);
          locateCleanupRef.current = null;
        }
      }, 820);
    };

    const raf = window.requestAnimationFrame(() => {
      if (cancelled) return;
      const container = scrollContainerRef.current;
      const targetEl = fileHeaderRefs.current.get(locateTarget.resPath);
      if (!container || !targetEl) {
        startFlash();
        return;
      }

      const cRect = container.getBoundingClientRect();
      const elRect = targetEl.getBoundingClientRect();
      if (viewMode === "transposed") {
        const visibleW = Math.max(80, cRect.width - propColWidth);
        const centerX =
          elRect.left - cRect.left + container.scrollLeft + elRect.width / 2;
        const maxLeft = Math.max(0, container.scrollWidth - container.clientWidth);
        const nextLeft = Math.max(
          0,
          Math.min(maxLeft, centerX - propColWidth - visibleW / 2)
        );
        if (Math.abs(container.scrollLeft - nextLeft) <= 2) {
          startFlash();
          return;
        }
        scrollEndTarget = container;
        scrollEndHandler = () => startFlash();
        container.addEventListener("scrollend", scrollEndHandler, { once: true });
        scrollFallbackTimer = window.setTimeout(startFlash, 320);
        container.scrollTo({ left: nextLeft, behavior: "smooth" });
      } else {
        const stickyTop = theadRef.current?.getBoundingClientRect().height ?? 56;
        const visibleH = Math.max(80, cRect.height - stickyTop);
        const centerY =
          elRect.top - cRect.top + container.scrollTop + elRect.height / 2;
        const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
        const nextTop = Math.max(
          0,
          Math.min(maxTop, centerY - stickyTop - visibleH / 2)
        );
        if (Math.abs(container.scrollTop - nextTop) <= 2) {
          startFlash();
          return;
        }
        scrollEndTarget = container;
        scrollEndHandler = () => startFlash();
        container.addEventListener("scrollend", scrollEndHandler, { once: true });
        scrollFallbackTimer = window.setTimeout(startFlash, 320);
        container.scrollTo({ top: nextTop, behavior: "smooth" });
      }
    });

    const fullCleanup = () => {
      window.cancelAnimationFrame(raf);
      cleanupPending();
    };
    locateCleanupRef.current = fullCleanup;
  }, [locateTarget, sheetId, rows, viewMode, propColWidth, cancelLocatedHighlight]);

  // Exit active edit session & copy highlight when switching viewMode, but preserve selection
  useEffect(() => {
    setEditingCell(null);
    setCopiedSource(null);
    clearHoldExpandedTarget();
  }, [viewMode, clearHoldExpandedTarget]);

  // Prune selection & copy highlight if rows/fields disappear due to search, filter, or group collapse
  useEffect(() => {
    if (selectedCellKeys.size > 0 || selectedCell) {
      const validKeys = new Set<string>();
      for (const key of selectedCellKeys) {
        const parsed = parseCellKey(key);
        if (
          parsed &&
          rowIndexMap.has(parsed.rowResPath) &&
          visibleFieldIndexMap.has(parsed.fieldKey)
        ) {
          validKeys.add(key);
        }
      }

      if (validKeys.size !== selectedCellKeys.size) {
        setSelectedCellKeys(validKeys);
      }

      const focusValid =
        selectedCell &&
        rowIndexMap.has(selectedCell.rowResPath) &&
        visibleFieldIndexMap.has(selectedCell.fieldKey);

      if (!focusValid) {
        if (validKeys.size > 0) {
          const first = parseCellKey(Array.from(validKeys)[0]);
          setSelectedCell(first);
          setSelectionAnchor(first);
          setSelectionCursor(first);
        } else {
          setSelectedCell(null);
          setSelectionAnchor(null);
          setSelectionCursor(null);
        }
        setEditingCell(null);
      }
    }

    if (copiedSource) {
      let anyValid = false;
      for (const key of copiedSource.keys) {
        const parsed = parseCellKey(key);
        if (
          parsed &&
          rowIndexMap.has(parsed.rowResPath) &&
          visibleFieldIndexMap.has(parsed.fieldKey)
        ) {
          anyValid = true;
          break;
        }
      }
      if (!anyValid) {
        setCopiedSource(null);
      }
    }
  }, [
    selectedCell,
    selectedCellKeys,
    copiedSource,
    rowIndexMap,
    visibleFieldIndexMap,
  ]);

  // Cleanup drag-select, modifier release listeners & click suppression timers on unmount
  useEffect(() => {
    const controller = clickSuppressionRef.current;
    return () => {
      dragSelectCleanupRef.current?.();
      dragSelectCleanupRef.current = null;
      modifierReleaseCleanupRef.current?.();
      modifierReleaseCleanupRef.current = null;
      holdExpandedCleanupRef.current?.();
      holdExpandedCleanupRef.current = null;
      controller.dispose();
    };
  }, []);

  const armModifierClickSuppression = useCallback(() => {
    dragSelectCleanupRef.current?.();
    dragSelectCleanupRef.current = null;
    modifierReleaseCleanupRef.current?.();
    modifierReleaseCleanupRef.current = null;

    const controller = clickSuppressionRef.current;
    controller.beginModifierMouseDown();

    const onRelease = () => {
      window.removeEventListener("mouseup", onRelease, true);
      window.removeEventListener("blur", onRelease);
      modifierReleaseCleanupRef.current = null;
      controller.endModifierRelease();
    };

    modifierReleaseCleanupRef.current = () => {
      window.removeEventListener("mouseup", onRelease, true);
      window.removeEventListener("blur", onRelease);
    };

    window.addEventListener("mouseup", onRelease, true);
    window.addEventListener("blur", onRelease);
  }, []);

  const applySelectionState = useCallback((next: GridSelectionState) => {
    setSelectedCell(next.selectedCell);
    setSelectionAnchor(next.anchor);
    setSelectionCursor(next.cursor);
    setSelectedCellKeys(next.selectedKeys);
  }, []);

  // Register synchronous active-cell commit handler for global Ctrl+S
  useEffect(() => {
    if (!onRegisterCommitActiveCell) return;
    const commitActive = () => {
      const container = scrollContainerRef.current;
      const activeEl = document.activeElement as HTMLElement | null;
      if (
        activeEl &&
        !isImeProxyElement(activeEl) &&
        (activeEl.tagName === "INPUT" || activeEl.tagName === "TEXTAREA") &&
        ((container && container.contains(activeEl)) ||
          activeEl.dataset.draftInput === "true")
      ) {
        activeEl.blur();
      }
      setEditingCell(null);
    };
    onRegisterCommitActiveCell(commitActive);
    return () => onRegisterCommitActiveCell(null);
  }, [onRegisterCommitActiveCell]);

  const setCellRef = useCallback(
    (cellKey: string) => (el: HTMLTableCellElement | null) => {
      if (el) {
        cellRefs.current.set(cellKey, el);
      } else {
        cellRefs.current.delete(cellKey);
      }
    },
    []
  );

  const blurGridControlFocus = useCallback(() => {
    const container = scrollContainerRef.current;
    const activeEl = document.activeElement as HTMLElement | null;
    if (activeEl && container && container.contains(activeEl)) {
      activeEl.blur();
    }
  }, []);

  const scrollCellIntoView = useCallback(
    (coord: CellCoord, instant = false) => {
      const container = scrollContainerRef.current;
      if (!container) return;
      const cellEl = cellRefs.current.get(
        cellKeyOf(coord.rowResPath, coord.fieldKey)
      );
      if (!cellEl) return;

      const cRect = container.getBoundingClientRect();
      const cellRect = cellEl.getBoundingClientRect();
      const stickyLeft =
        viewMode === "transposed"
          ? propColWidth
          : columnWidths["__frozen__"] ?? 210;
      const stickyTop = theadRef.current?.getBoundingClientRect().height ?? 36;

      const pad = 8;
      const visibleLeft = cRect.left + stickyLeft + pad;
      const visibleRight = cRect.right - pad;
      const visibleTop = cRect.top + stickyTop + pad;
      const visibleBottom = cRect.bottom - pad;

      let nextLeft = container.scrollLeft;
      let nextTop = container.scrollTop;

      if (cellRect.left < visibleLeft) {
        nextLeft -= visibleLeft - cellRect.left;
      } else if (cellRect.right > visibleRight) {
        nextLeft += cellRect.right - visibleRight;
      }

      if (cellRect.top < visibleTop) {
        nextTop -= visibleTop - cellRect.top;
      } else if (cellRect.bottom > visibleBottom) {
        nextTop += cellRect.bottom - visibleBottom;
      }

      if (
        Math.abs(nextLeft - container.scrollLeft) > 0.5 ||
        Math.abs(nextTop - container.scrollTop) > 0.5
      ) {
        container.scrollTo({
          left: Math.max(0, nextLeft),
          top: Math.max(0, nextTop),
          behavior: instant ? "auto" : "smooth",
        });
      }
    },
    [viewMode, propColWidth, columnWidths]
  );

  const loadedRowDocByPath = useMemo(() => {
    const map = new Map<string, TresDocument>();
    if (rowsBySheet) {
      for (const list of Object.values(rowsBySheet)) {
        for (const r of list) {
          map.set(r.resPath, r.doc);
        }
      }
    }
    for (const r of rows) {
      map.set(r.resPath, r.doc);
    }
    return map;
  }, [rowsBySheet, rows]);

  const resolveExternalDoc = useCallback(
    (resPath: string): TresDocument | null | undefined => {
      if (loadedRowDocByPath.has(resPath)) {
        return loadedRowDocByPath.get(resPath);
      }
      if (
        externalTresCache &&
        Object.prototype.hasOwnProperty.call(externalTresCache, resPath)
      ) {
        return externalTresCache[resPath];
      }
      return undefined;
    },
    [loadedRowDocByPath, externalTresCache]
  );

  // Preload external .tres documents referenced by any currently flattened SubResource (both current & baseline)
  useEffect(() => {
    if (!onEnsureExternalTresLoaded) return;
    const flattenedNames = Object.keys(effectiveFlattenedFields).filter(
      (k) => effectiveFlattenedFields[k]
    );
    if (flattenedNames.length === 0) return;

    const needed = new Set<string>();
    const collectFromDoc = (doc: TresDocument) => {
      for (const fname of flattenedNames) {
        const prop = doc.resource.properties.find((p) => p.key === fname);
        if (prop?.value.kind === "ext_resource") {
          const extId = prop.value.id;
          const ext = doc.extResources.find((e) => e.id === extId);
          if (ext?.path) needed.add(ext.path);
        }
      }
    };
    for (const row of rows) {
      collectFromDoc(row.doc);
      collectFromDoc(row.baselineDoc);
    }
    if (needed.size > 0) {
      onEnsureExternalTresLoaded(Array.from(needed));
    }
  }, [effectiveFlattenedFields, rows, onEnsureExternalTresLoaded]);

  const getFlattenedExtInfo = useCallback(
    (row: LoadedTresRow, parentSubField: GdFieldDef) => {
      const parentProp = row.doc.resource.properties.find(
        (p) => p.key === parentSubField.name
      );
      if (parentProp?.value.kind !== "ext_resource") return null;
      const extId = parentProp.value.id;
      const ext = row.doc.extResources.find((e) => e.id === extId);
      if (!ext) return null;
      const resPath = ext.path;
      const fileName = resPath.split("/").pop() || resPath;
      const extDoc = resolveExternalDoc(resPath);
      const matchedSheet = findMatchingSheetForTres(
        resPath,
        sheets ?? [],
        rowsBySheet ?? {},
        index,
        extDoc
      );
      return { extId, resPath, fileName, extDoc, matchedSheet };
    },
    [resolveExternalDoc, sheets, rowsBySheet, index]
  );

  const isLockedExtSubCell = useCallback(
    (row: LoadedTresRow, item: FieldItem): boolean => {
      if (!item.parentSubField) return false;
      const parentProp = row.doc.resource.properties.find(
        (p) => p.key === item.parentSubField!.name
      );
      return parentProp?.value.kind === "ext_resource";
    },
    []
  );

  const isNullFlattenedSubCell = useCallback(
    (row: LoadedTresRow, item: FieldItem): boolean => {
      if (!item.parentSubField) return false;
      const parentProp = row.doc.resource.properties.find(
        (p) => p.key === item.parentSubField!.name
      );
      if (parentProp?.value.kind === "sub_resource") {
        const subId = parentProp.value.id;
        return !row.doc.subResources.some((s) => s.id === subId);
      }
      if (parentProp?.value.kind === "ext_resource") return false;
      return true;
    },
    []
  );

  const isBlankFlattenedArrayCell = useCallback(
    (row: LoadedTresRow, item: FieldItem): boolean => {
      if (!item.parentArrayField || item.arrayIndex === undefined) return false;
      const items = getEffectiveArrayItems(row.doc, item.parentArrayField);
      return item.arrayIndex >= items.length;
    },
    []
  );

  const isBlankFlattenedDictCell = useCallback(
    (row: LoadedTresRow, item: FieldItem): boolean => {
      if (!item.parentDictField || item.dictEntryIndex === undefined) {
        return false;
      }
      const entries = getEffectiveDictEntries(row.doc, item.parentDictField);
      return item.dictEntryIndex >= entries.length;
    },
    []
  );

  const isBlankVirtualCell = useCallback(
    (row: LoadedTresRow, item: FieldItem): boolean => {
      return (
        isNullFlattenedSubCell(row, item) ||
        isBlankFlattenedArrayCell(row, item) ||
        isBlankFlattenedDictCell(row, item)
      );
    },
    [
      isNullFlattenedSubCell,
      isBlankFlattenedArrayCell,
      isBlankFlattenedDictCell,
    ]
  );

  const isNonInstantiableNullSubCell = useCallback(
    (row: LoadedTresRow, item: FieldItem): boolean => {
      if (!item.parentSubField || !isNullFlattenedSubCell(row, item)) {
        return false;
      }
      return !isSubResourceClassDirectlyInstantiable(
        item.parentSubField.resourceType,
        index
      );
    },
    [index, isNullFlattenedSubCell]
  );

  const notifyAbstractSubGuidance = useCallback(() => {
    onNotify(t("grid.toast.abstractSub"), true);
  }, [onNotify, t]);

  const isCellReadOnly = useCallback(
    (row: LoadedTresRow, item: FieldItem): boolean => {
      return (
        item.field.kind === "readonly" ||
        isLockedExtSubCell(row, item) ||
        isNonInstantiableNullSubCell(row, item)
      );
    },
    [isLockedExtSubCell, isNonInstantiableNullSubCell]
  );

  const getCellDoc = useCallback(
    (row: LoadedTresRow, item: FieldItem): TresDocument => {
      if (item.parentSubField) {
        const extInfo = getFlattenedExtInfo(row, item.parentSubField);
        if (extInfo?.extDoc) return extInfo.extDoc;
      }
      return row.doc;
    },
    [getFlattenedExtInfo]
  );

  const getCellValue = useCallback(
    (row: LoadedTresRow, item: FieldItem): TresValue | undefined => {
      if (item.parentArrayField && item.arrayIndex !== undefined) {
        const items = getEffectiveArrayItems(row.doc, item.parentArrayField);
        return item.arrayIndex < items.length
          ? items[item.arrayIndex]
          : undefined;
      }
      if (item.parentSubField) {
        const parentProp = row.doc.resource.properties.find(
          (p) => p.key === item.parentSubField!.name
        );
        if (parentProp?.value.kind === "sub_resource") {
          const subId = parentProp.value.id;
          const sub = row.doc.subResources.find((s) => s.id === subId);
          return sub?.properties.find((p) => p.key === item.field.name)?.value;
        }
        if (parentProp?.value.kind === "ext_resource") {
          const extInfo = getFlattenedExtInfo(row, item.parentSubField);
          return extInfo?.extDoc?.resource.properties.find(
            (p) => p.key === item.field.name
          )?.value;
        }
        return undefined;
      }
      return row.doc.resource.properties.find((p) => p.key === item.field.name)
        ?.value;
    },
    [getFlattenedExtInfo]
  );

  const isFieldItemDirtyForRow = useCallback(
    (row: LoadedTresRow, item: FieldItem): boolean => {
      let tresDirty = false;
      if (item.isFlattenedHeader) {
        tresDirty = row.dirtyFields.includes(item.field.name);
      } else if (item.parentDictField && item.dictEntryIndex !== undefined) {
        if (row.dirtyFields.includes(item.parentDictField.name)) {
          tresDirty = isFlattenedDictSlotDirty(
            row.baselineDoc,
            row.doc,
            item.parentDictField,
            item.dictEntryIndex,
            index
          );
        }
      } else if (item.parentArrayField && item.arrayIndex !== undefined) {
        if (row.dirtyFields.includes(item.parentArrayField.name)) {
          tresDirty = isFlattenedArrayElementDirty(
            row.baselineDoc,
            row.doc,
            item.parentArrayField,
            item.arrayIndex,
            index
          );
        }
      } else if (item.parentSubField) {
        if (row.dirtyFields.includes(item.parentSubField.name)) {
          const currParentProp = row.doc.resource.properties.find(
            (p) => p.key === item.parentSubField!.name
          );
          const currSubId =
            currParentProp?.value.kind === "sub_resource"
              ? currParentProp.value.id
              : undefined;
          const snap = currSubId
            ? extInlineBaselines?.[
                `${row.resPath}::${item.parentSubField.name}::${currSubId}`
              ]
            : undefined;
          tresDirty = isFlattenedSubFieldDirty(
            row.baselineDoc,
            row.doc,
            item.parentSubField,
            item.field,
            index,
            {
              resolveExternalDoc,
              convertedFromExtDoc: snap?.doc ?? null,
            }
          );
        }
      } else {
        tresDirty = row.dirtyFields.includes(item.field.name);
      }

      if (tresDirty) return true;

      // In translation mode, also highlight cells whose matched CSV Key has unsaved localization edits
      if (localization?.activeLocale) {
        let rawKey = "";
        if (item.parentDictField && item.dictEntryIndex !== undefined) {
          if (
            item.parentDictField.valueKind === "String" ||
            item.parentDictField.valueKind === "StringName"
          ) {
            const entries = getEffectiveDictEntries(
              row.doc,
              item.parentDictField
            );
            const slot = entries[item.dictEntryIndex];
            if (
              slot &&
              (slot.value.kind === "string" ||
                slot.value.kind === "string_name")
            ) {
              rawKey = slot.value.value;
            }
          }
        } else if (
          !item.isFlattenedHeader &&
          (item.field.kind === "String" || item.field.kind === "StringName")
        ) {
          const val = getCellValue(row, item) ?? item.field.defaultValue;
          if (val && (val.kind === "string" || val.kind === "string_name")) {
            rawKey = val.value;
          }
        }

        if (
          rawKey &&
          localization.entriesByKey[rawKey] &&
          (localization.dirtyLocalesByKey[rawKey]?.length ?? 0) > 0
        ) {
          return true;
        }
      }

      return false;
    },
    [index, extInlineBaselines, resolveExternalDoc, localization, getCellValue]
  );

  const handleConvertExtToInline = useCallback(
    (row: LoadedTresRow, parentSubField: GdFieldDef) => {
      const extInfo = getFlattenedExtInfo(row, parentSubField);
      if (!extInfo) return;
      if (!extInfo.extDoc) {
        onNotify(t("grid.toast.extReadFailed", { fileName: extInfo.fileName }), true);
        return;
      }
      setCopiedSource(null);
      setEditingCell(null);
      const draft = cloneTresDocument(row.doc);
      const created = inlineExternalTresAsSubResource(
        draft,
        extInfo.extDoc,
        parentSubField.resourceType,
        index
      );
      if (!created) {
        onNotify(t("grid.toast.extConvertFailed", { fileName: extInfo.fileName }), true);
        return;
      }
      onRecordExtInlineBaseline?.(
        row.resPath,
        parentSubField.name,
        created.id,
        extInfo.resPath,
        extInfo.extDoc
      );
      setPropertyInList(draft.resource.properties, parentSubField.name, {
        kind: "sub_resource",
        id: created.id,
      });
      onUpdateRowDoc(row.resPath, draft, parentSubField.name);
      onNotify(t("grid.toast.extConverted", { fileName: extInfo.fileName }));
    },
    [
      getFlattenedExtInfo,
      index,
      onNotify,
      onRecordExtInlineBaseline,
      onUpdateRowDoc,
      t,
    ]
  );

  const isDrawerSubResourceCell = useCallback(
    (row: LoadedTresRow, item: FieldItem): boolean => {
      if (item.parentSubField || item.parentDictField) return false;
      if (item.field.kind === "sub_resource") {
        return (
          resolveSingleSubResourceCellMode(
            item.field,
            getCellValue(row, item),
            index,
            true
          ) === "sub_resource_drawer"
        );
      }
      if (
        item.field.kind === "array" &&
        item.field.elementKind === "sub_resource"
      ) {
        // Two-field inline structs are edited directly in the cell; clicking cell itself doesn't force drawer
        return getTwoFieldSubResourceSpec(item.field, index) === null;
      }
      if (isDrawerDictField(item.field)) {
        return true;
      }
      return false;
    },
    [getCellValue, index]
  );

  const isExtResourcePickerCell = useCallback(
    (row: LoadedTresRow, item: FieldItem): boolean => {
      if (item.field.kind === "ext_resource" || item.field.kind === "file") {
        return true;
      }
      if (item.field.kind === "sub_resource") {
        return (
          resolveSingleSubResourceCellMode(
            item.field,
            getCellValue(row, item),
            index,
            true
          ) === "inline_ext_picker"
        );
      }
      return false;
    },
    [getCellValue, index]
  );

  const isSpaceTriggerPopoverCell = useCallback(
    (row: LoadedTresRow, item: FieldItem): boolean => {
      if (isSpaceTriggerPopoverField(item.field)) return true;
      return isExtResourcePickerCell(row, item);
    },
    [isExtResourcePickerCell]
  );

  const clearSelection = useCallback(() => {
    setSelectedCell(null);
    setSelectionAnchor(null);
    setSelectionCursor(null);
    setSelectedCellKeys(new Set());
    setEditingCell(null);
  }, []);

  const selectCell = useCallback(
    (row: LoadedTresRow, item: FieldItem, opts?: { preserveDrawer?: boolean }) => {
      cancelLocatedHighlight();
      const coord: CellCoord = { rowResPath: row.resPath, fieldKey: item.key };
      const key = cellKeyOf(row.resPath, item.key);
      setSelectedCell((prev) =>
        prev?.rowResPath === coord.rowResPath && prev?.fieldKey === coord.fieldKey
          ? prev
          : coord
      );
      setSelectionAnchor(coord);
      setSelectionCursor(coord);
      setSelectedCellKeys((prev) =>
        prev.size === 1 && prev.has(key) ? prev : new Set([key])
      );
      setEditingCell((prev) =>
        prev && (prev.rowResPath !== row.resPath || prev.fieldKey !== item.key)
          ? null
          : prev
      );
      if (!opts?.preserveDrawer && !isDrawerSubResourceCell(row, item)) {
        onSelectNonSubResource();
      }
    },
    [cancelLocatedHighlight, isDrawerSubResourceCell, onSelectNonSubResource]
  );

  const requestEditCell = useCallback(
    (
      row: LoadedTresRow,
      item: FieldItem,
      mode: "edit" | "replace" | "trigger" = "edit",
      initialDraft?: string
    ) => {
      if (isLockedExtSubCell(row, item)) return;
      if (isNonInstantiableNullSubCell(row, item)) {
        notifyAbstractSubGuidance();
        return;
      }
      clearHoldExpandedTarget();
      const coord: CellCoord = { rowResPath: row.resPath, fieldKey: item.key };
      const key = cellKeyOf(row.resPath, item.key);
      setSelectedCell(coord);
      setSelectionAnchor(coord);
      setSelectionCursor(coord);
      setSelectedCellKeys(new Set([key]));
      if (mode === "edit" || mode === "replace") {
        setCopiedSource(null);
      }
      setEditingCell({
        rowResPath: row.resPath,
        fieldKey: item.key,
        mode,
        initialDraft,
        token: ++editTokenRef.current,
      });
      if (
        (mode === "edit" || mode === "replace") &&
        isMultilineStringField(item.field)
      ) {
        window.requestAnimationFrame(() => {
          scrollCellIntoView(coord, true);
        });
      }
    },
    [
      clearHoldExpandedTarget,
      isLockedExtSubCell,
      isNonInstantiableNullSubCell,
      notifyAbstractSubGuidance,
      scrollCellIntoView,
    ]
  );

  const moveSelection = useCallback(
    (
      fromCoord: CellCoord,
      dir: "up" | "down" | "left" | "right",
      skipReadonly: boolean,
      instantScroll = false,
      extendRect = false
    ) => {
      if (rows.length === 0 || visibleFieldItems.length === 0) return;
      const baseCoord = extendRect ? selectionCursor ?? fromCoord : fromCoord;
      const rIdx = rowIndexMap.get(baseCoord.rowResPath);
      const fIdx = visibleFieldIndexMap.get(baseCoord.fieldKey);
      if (rIdx === undefined || fIdx === undefined) return;

      let dRow = 0;
      let dField = 0;
      if (viewMode === "transposed") {
        // Fields are vertical rows, .tres files are horizontal columns
        if (dir === "up") dField = -1;
        else if (dir === "down") dField = 1;
        else if (dir === "left") dRow = -1;
        else if (dir === "right") dRow = 1;
      } else {
        // .tres files are vertical rows, fields are horizontal columns
        if (dir === "up") dRow = -1;
        else if (dir === "down") dRow = 1;
        else if (dir === "left") dField = -1;
        else if (dir === "right") dField = 1;
      }

      let nr = rIdx + dRow;
      let nf = fIdx + dField;
      while (
        nr >= 0 &&
        nr < rows.length &&
        nf >= 0 &&
        nf < visibleFieldItems.length
      ) {
        const candidateItem = visibleFieldItems[nf];
        const nextRow = rows[nr];
        if (!skipReadonly || !isCellReadOnly(nextRow, candidateItem)) {
          const nextCoord: CellCoord = {
            rowResPath: nextRow.resPath,
            fieldKey: candidateItem.key,
          };
          blurGridControlFocus();
          setEditingCell(null);

          if (extendRect) {
            const anchor = selectionAnchor ?? selectedCell ?? baseCoord;
            const anchorRowIdx = rowIndexMap.get(anchor.rowResPath) ?? rIdx;
            const anchorFieldIdx = visibleFieldIndexMap.get(anchor.fieldKey) ?? fIdx;
            const anchorPos = toVisualPos(anchorRowIdx, anchorFieldIdx, viewMode);
            const nextPos = toVisualPos(nr, nf, viewMode);
            const rectKeys = computeRectSelectionKeys(
              anchorPos,
              nextPos,
              rowResPaths,
              visibleFieldKeys,
              viewMode
            );
            setSelectionAnchor(anchor);
            setSelectionCursor(nextCoord);
            setSelectedCell(anchor);
            setSelectedCellKeys(rectKeys);
            if (rectKeys.size > 1 || !isDrawerSubResourceCell(nextRow, candidateItem)) {
              onSelectNonSubResource();
            }
          } else {
            setSelectedCell(nextCoord);
            setSelectionAnchor(nextCoord);
            setSelectionCursor(nextCoord);
            setSelectedCellKeys(
              new Set([cellKeyOf(nextCoord.rowResPath, nextCoord.fieldKey)])
            );
            if (!isDrawerSubResourceCell(nextRow, candidateItem)) {
              onSelectNonSubResource();
            }
          }
          scrollCellIntoView(nextCoord, instantScroll);
          return;
        }
        nr += dRow;
        nf += dField;
      }
    },
    [
      rows,
      visibleFieldItems,
      rowResPaths,
      visibleFieldKeys,
      rowIndexMap,
      visibleFieldIndexMap,
      viewMode,
      selectionAnchor,
      selectionCursor,
      selectedCell,
      blurGridControlFocus,
      isCellReadOnly,
      isDrawerSubResourceCell,
      onSelectNonSubResource,
      scrollCellIntoView,
    ]
  );

  const handleCellEditComplete = useCallback(
    (row: LoadedTresRow, item: FieldItem, action: CellEditCompleteAction) => {
      const coord: CellCoord = {
        rowResPath: row.resPath,
        fieldKey: item.key,
      };
      setEditingCell((prev) =>
        prev &&
        prev.rowResPath === row.resPath &&
        prev.fieldKey === item.key
          ? null
          : prev
      );
      if (action === "enter") {
        moveSelection(coord, "down", false);
      } else if (action === "shift-enter") {
        moveSelection(coord, "up", false);
      } else if (action === "tab") {
        moveSelection(coord, "right", true);
      } else if (action === "shift-tab") {
        moveSelection(coord, "left", true);
      }
      // "escape" & "blur": exit Editing mode and keep current Selected state
    },
    [moveSelection]
  );

  const closeDrawerIfDictEntryAffected = useCallback(
    (
      affected: readonly {
        rowResPath: string;
        fieldName: string;
        deletedIndex: number | "whole";
      }[]
    ) => {
      if (!selectedDrawerCell || selectedDrawerCell.dictEntryIndex === undefined) {
        return;
      }
      for (const hit of affected) {
        if (
          hit.rowResPath === selectedDrawerCell.rowResPath &&
          hit.fieldName === selectedDrawerCell.fieldName &&
          (hit.deletedIndex === "whole" ||
            hit.deletedIndex <= selectedDrawerCell.dictEntryIndex)
        ) {
          onSelectNonSubResource();
          return;
        }
      }
    },
    [onSelectNonSubResource, selectedDrawerCell]
  );

  const handleCellChange = useCallback(
    (
      row: LoadedTresRow,
      item: FieldItem,
      updater: CellValueUpdater,
      options?: CellUpdateHistoryOptions
    ) => {
      if (isLockedExtSubCell(row, item)) return;
      if (isNonInstantiableNullSubCell(row, item)) {
        notifyAbstractSubGuidance();
        return;
      }
      setCopiedSource(null);
      const draft = cloneTresDocument(row.doc);
      if (item.parentArrayField && item.arrayIndex !== undefined) {
        const nextVal =
          typeof updater === "function" ? updater(draft) : updater;
        setFlattenedArrayElement(
          draft,
          item.parentArrayField,
          item.arrayIndex,
          nextVal,
          index
        );
        onUpdateRowDoc(row.resPath, draft, item.parentArrayField.name, options);
        return;
      }
      if (item.parentSubField) {
        const parentName = item.parentSubField.name;
        const parentProp = draft.resource.properties.find(
          (p) => p.key === parentName
        );
        let subId: string | undefined =
          parentProp?.value.kind === "sub_resource"
            ? parentProp.value.id
            : undefined;
        if (subId && !draft.subResources.some((s) => s.id === subId)) {
          subId = undefined;
        }

        if (!subId) {
          if (
            !isSubResourceClassDirectlyInstantiable(
              item.parentSubField.resourceType,
              index
            )
          ) {
            notifyAbstractSubGuidance();
            return;
          }
          const created = createSubResourceForClass(
            draft,
            item.parentSubField.resourceType!,
            index
          );
          subId = created.id;
          setPropertyInList(draft.resource.properties, parentName, {
            kind: "sub_resource",
            id: subId,
          });
        }
        const sub = draft.subResources.find((s) => s.id === subId);
        if (!sub) return;
        const nextVal =
          typeof updater === "function" ? updater(draft) : updater;
        setPropertyInList(sub.properties, item.field.name, nextVal);
        onUpdateRowDoc(row.resPath, draft, parentName, options);
      } else {
        const nextVal =
          typeof updater === "function" ? updater(draft) : updater;
        setPropertyInList(draft.resource.properties, item.field.name, nextVal);
        if (item.field.kind === "dictionary") {
          closeDrawerIfDictEntryAffected([
            {
              rowResPath: row.resPath,
              fieldName: item.field.name,
              deletedIndex: "whole",
            },
          ]);
        }
        onUpdateRowDoc(row.resPath, draft, item.field.name, options);
      }
    },
    [
      closeDrawerIfDictEntryAffected,
      index,
      isLockedExtSubCell,
      isNonInstantiableNullSubCell,
      notifyAbstractSubGuidance,
      onUpdateRowDoc,
    ]
  );

  const handleMutateRowDoc = useCallback(
    (
      row: LoadedTresRow,
      item: FieldItem,
      mutator: (draft: TresDocument) => void
    ) => {
      if (isLockedExtSubCell(row, item)) return;
      if (isNonInstantiableNullSubCell(row, item)) {
        notifyAbstractSubGuidance();
        return;
      }
      setCopiedSource(null);
      const draft = cloneTresDocument(row.doc);
      mutator(draft);
      const dirtyKey =
        item.parentSubField?.name ??
        item.parentArrayField?.name ??
        item.parentDictField?.name ??
        item.field.name;
      onUpdateRowDoc(row.resPath, draft, dirtyKey);
    },
    [
      isLockedExtSubCell,
      isNonInstantiableNullSubCell,
      notifyAbstractSubGuidance,
      onUpdateRowDoc,
    ]
  );

  const appendDictEntryForRow = useCallback(
    (row: LoadedTresRow, dictField: GdFieldDef) => {
      const curEntries = getEffectiveDictEntries(row.doc, dictField);
      const maxKeyCount = getDictKeyMaxCount(dictField, index);
      if (maxKeyCount !== null && curEntries.length >= maxKeyCount) return;

      const draft = cloneTresDocument(row.doc);
      const res = appendFlattenedDictEntry(draft, dictField, index);
      if (!res.appended || res.newIndex < 0) {
        if (dictField.keyKind !== "enum" && dictField.keyKind !== "bool") {
          onNotify(res.exhaustedReason ?? t("common.cannotAddMore"), true);
        }
        return;
      }

      const targetFieldKey = `${dictField.name}[entry:${res.newIndex}]`;
      setCopiedSource(null);
      cancelLocatedHighlight();
      onSelectNonSubResource();
      onUpdateRowDoc(row.resPath, draft, dictField.name);
      setPendingDictKeyFocus({
        rowResPath: row.resPath,
        fieldKey: targetFieldKey,
        token: ++editTokenRef.current,
      });
    },
    [
      cancelLocatedHighlight,
      index,
      onNotify,
      onSelectNonSubResource,
      onUpdateRowDoc,
      t,
    ]
  );

  // After appending a flattened dict entry (including expanding a new row/col from `+ 新增一行` / `array_add`),
  // wait until the new slot is committed into `visibleFieldIndexMap` & mounted in DOM before selecting & scrolling.
  useEffect(() => {
    if (!pendingDictKeyFocus) return;
    if (pendingDictKeyFocus.token === lastScrolledDictFocusTokenRef.current) {
      return;
    }
    if (
      !rowIndexMap.has(pendingDictKeyFocus.rowResPath) ||
      !visibleFieldIndexMap.has(pendingDictKeyFocus.fieldKey)
    ) {
      return;
    }
    lastScrolledDictFocusTokenRef.current = pendingDictKeyFocus.token;
    const coord: CellCoord = {
      rowResPath: pendingDictKeyFocus.rowResPath,
      fieldKey: pendingDictKeyFocus.fieldKey,
    };
    const key = cellKeyOf(coord.rowResPath, coord.fieldKey);
    setSelectedCell((prev) =>
      prev?.rowResPath === coord.rowResPath && prev?.fieldKey === coord.fieldKey
        ? prev
        : coord
    );
    setSelectionAnchor(coord);
    setSelectionCursor(coord);
    setSelectedCellKeys((prev) =>
      prev.size === 1 && prev.has(key) ? prev : new Set([key])
    );
    setEditingCell(null);
    scrollCellIntoView(coord, true);
  }, [
    pendingDictKeyFocus,
    rowIndexMap,
    visibleFieldIndexMap,
    scrollCellIntoView,
  ]);

  const handleAppendDictEntryCell = useCallback(
    (row: LoadedTresRow, item: FieldItem) => {
      if (!item.parentDictField || item.dictEntryIndex === undefined) return;
      const curEntries = getEffectiveDictEntries(row.doc, item.parentDictField);
      if (item.dictEntryIndex < curEntries.length) return;
      appendDictEntryForRow(row, item.parentDictField);
    },
    [appendDictEntryForRow]
  );

  const handleDictEntryCommitKey = useCallback(
    (row: LoadedTresRow, item: FieldItem, nextKey: TresValue) => {
      if (!item.parentDictField || item.dictEntryIndex === undefined) return;
      setCopiedSource(null);
      const draft = cloneTresDocument(row.doc);
      if (
        !updateFlattenedDictEntryKey(
          draft,
          item.parentDictField,
          item.dictEntryIndex,
          nextKey,
          index
        )
      ) {
        return;
      }
      onUpdateRowDoc(row.resPath, draft, item.parentDictField.name);
    },
    [index, onUpdateRowDoc]
  );

  const handleDictEntryCommitKeyWithDraft = useCallback(
    (
      row: LoadedTresRow,
      item: FieldItem,
      updater: (draftDoc: TresDocument) => TresValue
    ) => {
      if (!item.parentDictField || item.dictEntryIndex === undefined) return;
      setCopiedSource(null);
      const draft = cloneTresDocument(row.doc);
      const nextKey = updater(draft);
      if (
        !updateFlattenedDictEntryKey(
          draft,
          item.parentDictField,
          item.dictEntryIndex,
          nextKey,
          index
        )
      ) {
        return;
      }
      onUpdateRowDoc(row.resPath, draft, item.parentDictField.name);
    },
    [index, onUpdateRowDoc]
  );

  const handleDictEntryCommitValue = useCallback(
    (row: LoadedTresRow, item: FieldItem, updater: CellValueUpdater) => {
      if (!item.parentDictField || item.dictEntryIndex === undefined) return;
      setCopiedSource(null);
      const draft = cloneTresDocument(row.doc);
      const nextVal = typeof updater === "function" ? updater(draft) : updater;
      if (
        !updateFlattenedDictEntryValue(
          draft,
          item.parentDictField,
          item.dictEntryIndex,
          nextVal,
          index
        )
      ) {
        return;
      }
      onUpdateRowDoc(row.resPath, draft, item.parentDictField.name);
    },
    [index, onUpdateRowDoc]
  );

  // Shared cell actions used by both keyboard shortcuts and data cell context menu
  const performEditCell = useCallback(
    (row: LoadedTresRow, item: FieldItem) => {
      if (isNonInstantiableNullSubCell(row, item)) {
        notifyAbstractSubGuidance();
        return;
      }
      if (isCellReadOnly(row, item)) return;
      if (item.parentDictField && item.dictEntryIndex !== undefined) {
        const curEntries = getEffectiveDictEntries(
          row.doc,
          item.parentDictField
        );
        if (item.dictEntryIndex >= curEntries.length) {
          handleAppendDictEntryCell(row, item);
        } else {
          requestEditCell(row, item, "edit");
        }
        return;
      }
      if (item.field.kind === "bool") {
        if (isBlankVirtualCell(row, item)) {
          handleCellChange(row, item, { kind: "bool", value: true });
          return;
        }
        const curVal = getCellValue(row, item) ?? item.field.defaultValue;
        const curBool = curVal?.kind === "bool" ? curVal.value : false;
        handleCellChange(row, item, { kind: "bool", value: !curBool });
        return;
      }
      if (
        isDirectTypeEditableField(item.field) ||
        isCompositeFocusableField(item.field)
      ) {
        requestEditCell(row, item, "edit");
      } else if (isSpaceTriggerPopoverCell(row, item)) {
        requestEditCell(row, item, "trigger");
      } else if (
        isDrawerSubResourceCell(row, item) ||
        item.field.kind === "sub_resource" ||
        (item.field.kind === "array" &&
          item.field.elementKind === "sub_resource")
      ) {
        const dirtyKey = item.parentSubField?.name ?? item.field.name;
        onOpenSubResourceDrawer(row.resPath, dirtyKey);
      }
    },
    [
      getCellValue,
      handleAppendDictEntryCell,
      handleCellChange,
      isBlankVirtualCell,
      isCellReadOnly,
      isDrawerSubResourceCell,
      isNonInstantiableNullSubCell,
      isSpaceTriggerPopoverCell,
      notifyAbstractSubGuidance,
      onOpenSubResourceDrawer,
      requestEditCell,
    ]
  );

  const writeSelectionToClipboard = useCallback(
    (
      effectiveSelectedKeys: Set<string>,
      effectiveFocus: CellCoord,
      options?: {
        action?: "copy" | "cut";
        highlightSource?: boolean;
        silent?: boolean;
      }
    ): {
      handled: boolean;
      copied: boolean;
      isSingle: boolean;
      rowCount: number;
      colCount: number;
      validCopied: number;
      totalSubResources: number;
      focusRow?: LoadedTresRow;
      focusItem?: FieldItem;
    } => {
      const action = options?.action ?? "copy";
      const highlightSource = options?.highlightSource ?? true;
      const silent = options?.silent ?? false;

      const analysis = analyzeRectangularSelection(
        effectiveSelectedKeys,
        rowResPaths,
        visibleFieldKeys,
        viewMode
      );
      if (!analysis) {
        return {
          handled: false,
          copied: false,
          isSingle: false,
          rowCount: 0,
          colCount: 0,
          validCopied: 0,
          totalSubResources: 0,
        };
      }

      if (!analysis.isRectangular) {
        onNotify(
          action === "cut"
            ? t("grid.toast.cutRectOnly")
            : t("grid.toast.copyRectOnly"),
          true
        );
        return {
          handled: true,
          copied: false,
          isSingle: false,
          rowCount: analysis.rowCount,
          colCount: analysis.colCount,
          validCopied: 0,
          totalSubResources: 0,
        };
      }

      const matrix: (CellClipboardEntry | null)[][] = [];
      let validCopied = 0;
      let totalSubResources = 0;

      for (let dr = 0; dr < analysis.rowCount; dr++) {
        const rowEntries: (CellClipboardEntry | null)[] = [];
        for (let dc = 0; dc < analysis.colCount; dc++) {
          const { rowIdx, fieldIdx } = fromVisualPos(
            analysis.minVisRow + dr,
            analysis.minVisCol + dc,
            viewMode
          );
          const srcRow = rows[rowIdx];
          const srcItem = visibleFieldItems[fieldIdx];
          if (!srcRow || !srcItem) {
            rowEntries.push(null);
            continue;
          }
          if (isBlankVirtualCell(srcRow, srcItem)) {
            rowEntries.push(null);
            continue;
          }
          const entry =
            srcItem.parentDictField && srcItem.dictEntryIndex !== undefined
              ? copyDictEntryToClipboard(
                  srcRow.doc,
                  srcItem.parentDictField,
                  srcItem.dictEntryIndex,
                  index,
                  srcRow.fileName
                )
              : copyCellToClipboard(
                  getCellDoc(srcRow, srcItem),
                  srcItem.field,
                  getCellValue(srcRow, srcItem),
                  index,
                  srcRow.fileName
                );
          rowEntries.push(entry);
          if (entry) {
            validCopied++;
            totalSubResources += entry.bundle.subResources.length;
          }
        }
        matrix.push(rowEntries);
      }

      if (validCopied === 0) {
        if (!silent) {
          onNotify(t("grid.toast.blankCopy"));
        }
        return {
          handled: true,
          copied: false,
          isSingle: false,
          rowCount: analysis.rowCount,
          colCount: analysis.colCount,
          validCopied: 0,
          totalSubResources: 0,
        };
      }

      const isSingle = analysis.rowCount === 1 && analysis.colCount === 1;
      const singleEntry = isSingle ? matrix[0]?.[0] ?? undefined : undefined;
      activeClipboardRef.current = {
        rowCount: analysis.rowCount,
        colCount: analysis.colCount,
        cells: matrix,
        singleEntry,
      };

      if (highlightSource) {
        setCopiedSource({
          keys: new Set(effectiveSelectedKeys),
          flashToken: ++editTokenRef.current,
        });
      }

      const focusRow = rows.find((r) => r.resPath === effectiveFocus.rowResPath);
      const focusItem = visibleFieldItems.find(
        (f) => f.key === effectiveFocus.fieldKey
      );

      if (!silent) {
        if (isSingle && singleEntry && focusRow && focusItem) {
          if (totalSubResources > 0) {
            onNotify(
              tPlural(
                totalSubResources,
                "grid.toast.deepCopiedOne",
                "grid.toast.deepCopied",
                { file: focusRow.fileName, field: focusItem.field.name }
              )
            );
          } else {
            onNotify(
              t("grid.toast.copiedCell", { field: focusItem.field.name })
            );
          }
        } else {
          onNotify(
            t("grid.toast.copiedRange", {
              rows: analysis.rowCount,
              cols: analysis.colCount,
              count: validCopied,
            })
          );
        }
      }

      return {
        handled: true,
        copied: true,
        isSingle,
        rowCount: analysis.rowCount,
        colCount: analysis.colCount,
        validCopied,
        totalSubResources,
        focusRow,
        focusItem,
      };
    },
    [
      activeClipboardRef,
      getCellDoc,
      getCellValue,
      index,
      isBlankVirtualCell,
      onNotify,
      rowResPaths,
      rows,
      t,
      tPlural,
      viewMode,
      visibleFieldItems,
      visibleFieldKeys,
    ]
  );

  const performCopySelection = useCallback(
    (effectiveSelectedKeys: Set<string>, effectiveFocus: CellCoord): boolean => {
      return writeSelectionToClipboard(effectiveSelectedKeys, effectiveFocus, {
        action: "copy",
        highlightSource: true,
        silent: false,
      }).handled;
    },
    [writeSelectionToClipboard]
  );

  const performPasteSelection = useCallback(
    (effectiveSelectedKeys: Set<string>, effectiveFocus: CellCoord): boolean => {
      const clip = activeClipboardRef.current;
      if (!clip) return false;

      const docsByResPath = new Map<string, TresDocument>();
      const rowByResPath = new Map<string, LoadedTresRow>();
      for (const r of rows) {
        docsByResPath.set(r.resPath, r.doc);
        rowByResPath.set(r.resPath, r);
      }
      const fieldByKey = new Map<string, FieldItem>();
      for (const f of visibleFieldItems) fieldByKey.set(f.key, f);

      const targets: BatchPasteTargetCell[] = [];
      const pastedKeys = new Set<string>();
      let lockedSkippedCount = 0;
      const isSingleBroadcast =
        clip.rowCount === 1 && clip.colCount === 1 && !!clip.singleEntry;

      let blockStartCoord: CellCoord | null = null;
      let blockEndCoord: CellCoord | null = null;

      if (isSingleBroadcast && clip.singleEntry) {
        for (const key of effectiveSelectedKeys) {
          const parsed = parseCellKey(key);
          if (!parsed) continue;
          const targetRow = rowByResPath.get(parsed.rowResPath);
          const targetItem = fieldByKey.get(parsed.fieldKey);
          if (!targetItem || !targetRow) continue;
          if (isLockedExtSubCell(targetRow, targetItem)) {
            lockedSkippedCount++;
            continue;
          }
          targets.push({
            rowResPath: parsed.rowResPath,
            field: targetItem.field,
            parentSubField: targetItem.parentSubField,
            parentArrayField: targetItem.parentArrayField,
            arrayIndex: targetItem.arrayIndex,
            parentDictField: targetItem.parentDictField,
            dictEntryIndex: targetItem.dictEntryIndex,
            entry: clip.singleEntry,
          });
          pastedKeys.add(key);
        }
      } else {
        const targetAnalysis = analyzeRectangularSelection(
          effectiveSelectedKeys,
          rowResPaths,
          visibleFieldKeys,
          viewMode
        );
        if (!targetAnalysis) return false;

        const { visRowCount, visColCount } = getVisualGridDimensions(
          rows.length,
          visibleFieldItems.length,
          viewMode
        );

        const { cells: plannedCells } = planBlockPasteCells(
          clip.rowCount,
          clip.colCount,
          targetAnalysis.minVisRow,
          targetAnalysis.minVisCol,
          targetAnalysis.rowCount,
          targetAnalysis.colCount,
          targetAnalysis.isRectangular,
          visRowCount,
          visColCount
        );

        for (const planned of plannedCells) {
          const entry = clip.cells[planned.srcRow]?.[planned.srcCol];
          if (!entry) continue;
          const { rowIdx, fieldIdx } = fromVisualPos(
            planned.visRow,
            planned.visCol,
            viewMode
          );
          const targetRow = rows[rowIdx];
          const targetItem = visibleFieldItems[fieldIdx];
          if (!targetRow || !targetItem) continue;
          if (isLockedExtSubCell(targetRow, targetItem)) {
            lockedSkippedCount++;
            continue;
          }
          const coord: CellCoord = {
            rowResPath: targetRow.resPath,
            fieldKey: targetItem.key,
          };
          if (!blockStartCoord) blockStartCoord = coord;
          blockEndCoord = coord;
          targets.push({
            rowResPath: targetRow.resPath,
            field: targetItem.field,
            parentSubField: targetItem.parentSubField,
            parentArrayField: targetItem.parentArrayField,
            arrayIndex: targetItem.arrayIndex,
            parentDictField: targetItem.parentDictField,
            dictEntryIndex: targetItem.dictEntryIndex,
            entry,
          });
          pastedKeys.add(cellKeyOf(targetRow.resPath, targetItem.key));
        }
      }

      if (targets.length === 0) {
        if (lockedSkippedCount > 0) {
          onNotify(t("grid.toast.readonlyExtSub"), true);
          return true;
        }
        return false;
      }

      const result = executeBatchPaste(docsByResPath, targets, index);
      const totalSkipped = result.skippedCount + lockedSkippedCount;

      if (result.updates.length > 0) {
        if (onBatchUpdateRowDocs) {
          onBatchUpdateRowDocs(result.updates);
        } else {
          for (const upd of result.updates) {
            onUpdateRowDoc(
              upd.rowResPath,
              upd.nextDoc,
              upd.dirtyFieldNames[0] ?? ""
            );
          }
        }

        if (copiedSource) {
          for (const pk of pastedKeys) {
            if (copiedSource.keys.has(pk)) {
              setCopiedSource(null);
              break;
            }
          }
        }

        if (!isSingleBroadcast && pastedKeys.size > 0 && blockStartCoord) {
          setSelectedCell(blockStartCoord);
          setSelectionAnchor(blockStartCoord);
          setSelectionCursor(blockEndCoord ?? blockStartCoord);
          setSelectedCellKeys(pastedKeys);
        }
      }

      const focusRow = rows.find((r) => r.resPath === effectiveFocus.rowResPath);
      const focusItem = visibleFieldItems.find(
        (f) => f.key === effectiveFocus.fieldKey
      );

      if (targets.length === 1 && lockedSkippedCount === 0 && focusRow && focusItem) {
        if (result.pastedCount === 1) {
          if (result.clonedSubResourceCount > 0) {
            onNotify(
              t("grid.toast.deepPasted", {
                file: focusRow.fileName,
                field: focusItem.field.name,
              })
            );
          } else {
            onNotify(
              t("grid.toast.pastedCell", {
                file: focusRow.fileName,
                field: focusItem.field.name,
              })
            );
          }
        } else {
          onNotify(
            result.firstErrorReason ?? t("grid.toast.pasteTypeMismatch"),
            true
          );
        }
      } else {
        if (result.pastedCount > 0 && totalSkipped > 0) {
          onNotify(
            lockedSkippedCount > 0 && result.skippedCount === 0
              ? t("grid.toast.pastedSkippedLocked", {
                  pasted: result.pastedCount,
                  skipped: lockedSkippedCount,
                })
              : t("grid.toast.pastedSkipped", {
                  pasted: result.pastedCount,
                  skipped: totalSkipped,
                })
          );
        } else if (result.pastedCount > 0) {
          onNotify(
            tPlural(
              result.pastedCount,
              "grid.toast.pastedCountOne",
              "grid.toast.pastedCount"
            )
          );
        } else if (totalSkipped > 0) {
          onNotify(
            t("grid.toast.pastedZero", { skipped: totalSkipped }),
            true
          );
        }
      }
      return true;
    },
    [
      activeClipboardRef,
      copiedSource,
      index,
      isLockedExtSubCell,
      onBatchUpdateRowDocs,
      onNotify,
      onUpdateRowDoc,
      rowResPaths,
      rows,
      t,
      tPlural,
      viewMode,
      visibleFieldItems,
      visibleFieldKeys,
    ]
  );

  const performClearSelection = useCallback(
    (effectiveSelectedKeys: Set<string>, opts?: { silent?: boolean }) => {
      const docsByResPath = new Map<string, TresDocument>();
      const rowByResPath = new Map<string, LoadedTresRow>();
      for (const r of rows) {
        docsByResPath.set(r.resPath, r.doc);
        rowByResPath.set(r.resPath, r);
      }
      const fieldByKey = new Map<string, FieldItem>();
      for (const f of visibleFieldItems) fieldByKey.set(f.key, f);

      const targets: BatchResetTargetCell[] = [];
      const affectedArrayFields = new Set<string>();
      const affectedDictEntryFields = new Set<string>();
      const deletedDictHits: {
        rowResPath: string;
        fieldName: string;
        deletedIndex: number | "whole";
      }[] = [];
      let lockedSkippedCount = 0;
      for (const key of effectiveSelectedKeys) {
        const parsed = parseCellKey(key);
        if (!parsed) continue;
        const targetRow = rowByResPath.get(parsed.rowResPath);
        const targetItem = fieldByKey.get(parsed.fieldKey);
        if (!targetItem || !targetRow) continue;
        if (isLockedExtSubCell(targetRow, targetItem)) {
          lockedSkippedCount++;
          continue;
        }
        if (targetItem.parentArrayField) {
          affectedArrayFields.add(targetItem.parentArrayField.name);
        }
        if (targetItem.parentDictField && targetItem.dictEntryIndex !== undefined) {
          affectedDictEntryFields.add(targetItem.parentDictField.name);
          const curEntries = getEffectiveDictEntries(
            targetRow.doc,
            targetItem.parentDictField
          );
          if (targetItem.dictEntryIndex < curEntries.length) {
            deletedDictHits.push({
              rowResPath: targetRow.resPath,
              fieldName: targetItem.parentDictField.name,
              deletedIndex: targetItem.dictEntryIndex,
            });
          }
        } else if (
          !targetItem.parentDictField &&
          targetItem.field.kind === "dictionary"
        ) {
          deletedDictHits.push({
            rowResPath: targetRow.resPath,
            fieldName: targetItem.field.name,
            deletedIndex: "whole",
          });
        }
        targets.push({
          rowResPath: parsed.rowResPath,
          field: targetItem.field,
          parentSubField: targetItem.parentSubField,
          parentArrayField: targetItem.parentArrayField,
          arrayIndex: targetItem.arrayIndex,
          parentDictField: targetItem.parentDictField,
          dictEntryIndex: targetItem.dictEntryIndex,
        });
      }

      if (targets.length === 0) {
        if (lockedSkippedCount > 0 && !opts?.silent) {
          onNotify(t("grid.toast.readonlyExtClear"), true);
        }
        return null;
      }

      const result = executeBatchClear(docsByResPath, targets, index);
      if (result.updates.length > 0) {
        // Keep current flattened array/dict row counts stable while editing after deletion so focus does not jump
        for (const arrFieldName of affectedArrayFields) {
          const grp = fieldGroups.find(
            (g) => g.parentArrayField?.name === arrFieldName
          );
          if (grp) {
            pinVirtualArrayDisplayLength(
              arrFieldName,
              grp.arrayDisplayLength ?? grp.items.length
            );
          }
        }
        for (const dictFieldName of affectedDictEntryFields) {
          const grp = fieldGroups.find(
            (g) => g.parentDictField?.name === dictFieldName
          );
          if (grp) {
            pinVirtualArrayDisplayLength(
              dictFieldName,
              grp.dictDisplayLength ?? grp.items.length
            );
          }
        }
        closeDrawerIfDictEntryAffected(deletedDictHits);
        if (onBatchUpdateRowDocs) {
          onBatchUpdateRowDocs(result.updates);
        } else {
          for (const upd of result.updates) {
            onUpdateRowDoc(
              upd.rowResPath,
              upd.nextDoc,
              upd.dirtyFieldNames[0] ?? ""
            );
          }
        }
        if (copiedSource) {
          for (const k of effectiveSelectedKeys) {
            if (copiedSource.keys.has(k)) {
              setCopiedSource(null);
              break;
            }
          }
        }
      }

      if (!opts?.silent) {
        const allDictEntries =
          targets.length > 0 &&
          targets.every(
            (t) => t.parentDictField && t.dictEntryIndex !== undefined
          );
        if (result.clearedCount > 0) {
          if (allDictEntries) {
            onNotify(
              tPlural(
                result.clearedCount,
                "grid.toast.deletedEntryOne",
                "grid.toast.deletedEntry"
              )
            );
          } else {
            onNotify(
              tPlural(
                result.clearedCount,
                "grid.toast.clearedCellOne",
                "grid.toast.clearedCell"
              )
            );
          }
        } else if (result.alreadyClearedCount > 0 && result.skippedCount === 0) {
          if (!allDictEntries) {
            onNotify(t("grid.toast.alreadyEmpty"));
          }
        } else if (result.skippedCount > 0 && result.alreadyClearedCount === 0) {
          onNotify(t("grid.toast.clearUnsupported"), true);
        } else if (result.alreadyClearedCount > 0 && result.skippedCount > 0) {
          onNotify(t("grid.toast.alreadyEmptyOrUnsupported"));
        }
      }

      return result;
    },
    [
      closeDrawerIfDictEntryAffected,
      copiedSource,
      index,
      isLockedExtSubCell,
      onBatchUpdateRowDocs,
      onNotify,
      onUpdateRowDoc,
      rows,
      t,
      tPlural,
      visibleFieldItems,
      fieldGroups,
      pinVirtualArrayDisplayLength,
    ]
  );

  const performShiftDeleteArrayItems = useCallback(
    (effectiveSelectedKeys: Set<string>) => {
      const docsByResPath = new Map<string, TresDocument>();
      const rowByResPath = new Map<string, LoadedTresRow>();
      for (const r of rows) {
        docsByResPath.set(r.resPath, r.doc);
        rowByResPath.set(r.resPath, r);
      }
      const fieldByKey = new Map<string, FieldItem>();
      for (const f of visibleFieldItems) fieldByKey.set(f.key, f);

      const targets: {
        rowResPath: string;
        parentArrayField: GdFieldDef;
        arrayIndex: number;
      }[] = [];
      const affectedArrayFields = new Set<string>();

      for (const key of effectiveSelectedKeys) {
        const parsed = parseCellKey(key);
        if (!parsed) continue;
        const targetRow = rowByResPath.get(parsed.rowResPath);
        const targetItem = fieldByKey.get(parsed.fieldKey);
        if (
          !targetRow ||
          !targetItem ||
          !targetItem.parentArrayField ||
          targetItem.arrayIndex === undefined
        ) {
          continue;
        }
        affectedArrayFields.add(targetItem.parentArrayField.name);
        targets.push({
          rowResPath: targetRow.resPath,
          parentArrayField: targetItem.parentArrayField,
          arrayIndex: targetItem.arrayIndex,
        });
      }

      if (targets.length === 0) return;

      const result = executeBatchRemoveFlattenedArrayElements(
        docsByResPath,
        targets,
        index
      );
      if (result.updates.length === 0) {
        // Safe no-op on blank slots
        return;
      }

      for (const arrFieldName of affectedArrayFields) {
        const grp = fieldGroups.find(
          (g) => g.parentArrayField?.name === arrFieldName
        );
        if (grp) {
          pinVirtualArrayDisplayLength(
            arrFieldName,
            grp.arrayDisplayLength ?? grp.items.length
          );
        }
      }

      if (onBatchUpdateRowDocs) {
        onBatchUpdateRowDocs(result.updates);
      } else {
        for (const upd of result.updates) {
          onUpdateRowDoc(
            upd.rowResPath,
            upd.nextDoc,
            upd.dirtyFieldNames[0] ?? ""
          );
        }
      }
      setCopiedSource(null);
      onNotify(
        tPlural(
          result.removedCount,
          "grid.toast.removedArrayItemOne",
          "grid.toast.removedArrayItem"
        )
      );
    },
    [
      fieldGroups,
      index,
      onBatchUpdateRowDocs,
      onNotify,
      onUpdateRowDoc,
      pinVirtualArrayDisplayLength,
      rows,
      tPlural,
      visibleFieldItems,
    ]
  );

  const handleRemoveArrayIndexAcrossAllFiles = useCallback(
    (parentArrayField: GdFieldDef, arrayIndex: number) => {
      const docsByResPath = new Map<string, TresDocument>();
      for (const r of rows) {
        docsByResPath.set(r.resPath, r.doc);
      }
      const updates = removeFlattenedArrayIndexAcrossDocs(
        docsByResPath,
        parentArrayField,
        arrayIndex,
        index
      );
      if (updates.length === 0) return;
      setCopiedSource(null);
      const storageKey = `${sheetId}::${parentArrayField.name}`;
      setVirtualArrayDisplayLengths((prev) => {
        const cur = prev[storageKey];
        if (cur === undefined) return prev;
        const nextLen = Math.max(0, cur - 1);
        const next = { ...prev };
        if (nextLen === 0) delete next[storageKey];
        else next[storageKey] = nextLen;
        return next;
      });
      if (onBatchUpdateRowDocs) {
        onBatchUpdateRowDocs(updates);
      } else {
        for (const upd of updates) {
          onUpdateRowDoc(
            upd.rowResPath,
            upd.nextDoc,
            upd.dirtyFieldNames[0] ?? parentArrayField.name
          );
        }
      }
      onNotify(
        tPlural(
          updates.length,
          "grid.toast.deletedArraySlotOne",
          "grid.toast.deletedArraySlot",
          { field: parentArrayField.name, index: arrayIndex }
        )
      );
    },
    [index, onBatchUpdateRowDocs, onNotify, onUpdateRowDoc, rows, sheetId, tPlural]
  );

  const performCutSelection = useCallback(
    (effectiveSelectedKeys: Set<string>, effectiveFocus: CellCoord): boolean => {
      const rowByResPath = new Map(rows.map((r) => [r.resPath, r]));
      const fieldByKey = new Map(visibleFieldItems.map((f) => [f.key, f]));
      let totalCells = 0;
      let lockedCells = 0;
      for (const key of effectiveSelectedKeys) {
        const parsed = parseCellKey(key);
        if (!parsed) continue;
        const r = rowByResPath.get(parsed.rowResPath);
        const it = fieldByKey.get(parsed.fieldKey);
        if (!r || !it) continue;
        totalCells++;
        if (isLockedExtSubCell(r, it)) lockedCells++;
      }
      if (totalCells > 0 && lockedCells === totalCells) {
        onNotify(t("grid.toast.readonlyExtCut"), true);
        return true;
      }

      const copyRes = writeSelectionToClipboard(
        effectiveSelectedKeys,
        effectiveFocus,
        {
          action: "cut",
          highlightSource: false,
          silent: true,
        }
      );
      if (!copyRes.copied) {
        return copyRes.handled;
      }

      setCopiedSource(null);
      performClearSelection(effectiveSelectedKeys, { silent: true });

      if (copyRes.isSingle && copyRes.focusRow && copyRes.focusItem) {
        if (copyRes.totalSubResources > 0) {
          onNotify(
            tPlural(
              copyRes.totalSubResources,
              "grid.toast.cutDeepOne",
              "grid.toast.cutDeep",
              {
                file: copyRes.focusRow.fileName,
                field: copyRes.focusItem.field.name,
              }
            )
          );
        } else {
          onNotify(
            t("grid.toast.cutCell", { field: copyRes.focusItem.field.name })
          );
        }
      } else {
        onNotify(
          t("grid.toast.cutRange", {
            rows: copyRes.rowCount,
            cols: copyRes.colCount,
            count: copyRes.validCopied,
          })
        );
      }
      return true;
    },
    [
      isLockedExtSubCell,
      onNotify,
      performClearSelection,
      rows,
      t,
      tPlural,
      visibleFieldItems,
      writeSelectionToClipboard,
    ]
  );

  const performResetSelection = useCallback(
    (effectiveSelectedKeys: Set<string>) => {
      const docsByResPath = new Map<string, TresDocument>();
      const rowByResPath = new Map<string, LoadedTresRow>();
      for (const r of rows) {
        docsByResPath.set(r.resPath, r.doc);
        rowByResPath.set(r.resPath, r);
      }
      const fieldByKey = new Map<string, FieldItem>();
      for (const f of visibleFieldItems) fieldByKey.set(f.key, f);

      const targets: BatchResetTargetCell[] = [];
      let lockedSkippedCount = 0;
      for (const key of effectiveSelectedKeys) {
        const parsed = parseCellKey(key);
        if (!parsed) continue;
        const targetRow = rowByResPath.get(parsed.rowResPath);
        const targetItem = fieldByKey.get(parsed.fieldKey);
        if (!targetItem || !targetRow) continue;
        if (isLockedExtSubCell(targetRow, targetItem)) {
          lockedSkippedCount++;
          continue;
        }
        targets.push({
          rowResPath: parsed.rowResPath,
          field: targetItem.field,
          parentSubField: targetItem.parentSubField,
          parentArrayField: targetItem.parentArrayField,
          arrayIndex: targetItem.arrayIndex,
          parentDictField: targetItem.parentDictField,
          dictEntryIndex: targetItem.dictEntryIndex,
        });
      }

      if (targets.length === 0) {
        if (lockedSkippedCount > 0) {
          onNotify(t("grid.toast.readonlyExtReset"), true);
        }
        return;
      }

      const result = executeBatchReset(docsByResPath, targets, index);
      if (result.updates.length > 0) {
        if (onBatchUpdateRowDocs) {
          onBatchUpdateRowDocs(result.updates);
        } else {
          for (const upd of result.updates) {
            onUpdateRowDoc(
              upd.rowResPath,
              upd.nextDoc,
              upd.dirtyFieldNames[0] ?? ""
            );
          }
        }
        if (copiedSource) {
          for (const k of effectiveSelectedKeys) {
            if (copiedSource.keys.has(k)) {
              setCopiedSource(null);
              break;
            }
          }
        }
      }

      if (result.resetCount > 0) {
        onNotify(
          tPlural(
            result.resetCount,
            "grid.toast.resetOne",
            "grid.toast.resetMany"
          )
        );
      } else if (result.alreadyDefaultCount > 0 && result.skippedCount === 0) {
        onNotify(t("grid.toast.alreadyDefault"));
      } else if (result.skippedCount > 0 && result.alreadyDefaultCount === 0) {
        onNotify(t("grid.toast.resetUnsupported"), true);
      } else if (result.alreadyDefaultCount > 0 && result.skippedCount > 0) {
        onNotify(t("grid.toast.alreadyDefaultOrUnsupported"));
      }
    },
    [
      copiedSource,
      index,
      isLockedExtSubCell,
      onBatchUpdateRowDocs,
      onNotify,
      onUpdateRowDoc,
      rows,
      t,
      tPlural,
      visibleFieldItems,
    ]
  );

  const syncImeProxyPosition = useCallback((coord: CellCoord) => {
    const cellEl = cellRefs.current.get(
      cellKeyOf(coord.rowResPath, coord.fieldKey)
    );
    if (!cellEl) return;
    const rect = cellEl.getBoundingClientRect();
    const left = Math.max(0, Math.round(rect.left + 6));
    const top = Math.max(0, Math.round(rect.top + 4));
    setImeProxyPos((prev) =>
      prev.left === left && prev.top === top ? prev : { left, top }
    );
  }, []);

  const imeArmedTarget = useMemo<{
    row: LoadedTresRow;
    item: FieldItem;
  } | null>(() => {
    if (
      disableKeyboardScroll ||
      !selectedCell ||
      selectedCellKeys.size > 1 ||
      editingCell ||
      contextMenu ||
      fieldContextMenu ||
      groupContextMenu ||
      cellContextMenu ||
      arrayRowContextMenu ||
      editingAlias ||
      editingGroupName
    ) {
      return null;
    }
    const row = rows.find((r) => r.resPath === selectedCell.rowResPath);
    const item = visibleFieldItems.find((f) => f.key === selectedCell.fieldKey);
    if (
      !row ||
      !item ||
      !isDirectTypeEditableField(item.field) ||
      isLockedExtSubCell(row, item) ||
      isNonInstantiableNullSubCell(row, item)
    ) {
      return null;
    }
    return { row, item };
  }, [
    disableKeyboardScroll,
    selectedCell,
    selectedCellKeys.size,
    editingCell,
    contextMenu,
    fieldContextMenu,
    groupContextMenu,
    cellContextMenu,
    arrayRowContextMenu,
    editingAlias,
    editingGroupName,
    rows,
    visibleFieldItems,
    isLockedExtSubCell,
    isNonInstantiableNullSubCell,
  ]);

  // Keep a hidden IME proxy <input> focused at the selected direct-editable cell so Windows WebView2
  // activates Chinese IME cleanly on the very first keystroke without dropping or leaking Latin letters.
  useLayoutEffect(() => {
    const proxy = imeProxyRef.current;
    if (!proxy) return;

    if (!imeArmedTarget) {
      if (imeComposingRef.current) {
        imeComposingRef.current = false;
        imeAbortOnNextEndRef.current = false;
        setImePreview(null);
      }
      if (proxy.value) proxy.value = "";
      if (document.activeElement === proxy) {
        proxy.blur();
      }
      return;
    }

    const hasOpenPopover = Boolean(
      document.querySelector(
        '[role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"], [data-popover-open="true"]'
      )
    );
    if (hasOpenPopover) return;

    const activeEl = document.activeElement as HTMLElement | null;
    const isExternalFocusable =
      activeEl !== null &&
      activeEl !== document.body &&
      activeEl !== document.documentElement &&
      activeEl !== proxy &&
      !scrollContainerRef.current?.contains(activeEl);
    if (isExternalFocusable) return;

    syncImeProxyPosition({
      rowResPath: imeArmedTarget.row.resPath,
      fieldKey: imeArmedTarget.item.key,
    });
    if (!imeComposingRef.current && proxy.value) {
      proxy.value = "";
    }
    if (document.activeElement !== proxy) {
      proxy.focus({ preventScroll: true });
    }
  }, [imeArmedTarget, viewMode, syncImeProxyPosition]);

  // Unified Selected-state keyboard workflow:
  // - Escape chain (context menus / alias editing -> Editing -> Copied source highlight -> Selection -> falls through to App)
  // - Grid navigation: Arrows (+ Shift+Arrows), Tab/Shift+Tab, Enter/Shift+Enter
  // - Bool cells: Space or Enter toggles value directly
  // - Quick edit triggers: F2, Space (enum / picker / drawer), direct printable overwrite
  // - Multi-cell Ctrl+C (1x1 or rectangular block with emerald highlight + 190ms flash)
  // - Multi-cell Ctrl+V (1-to-many broadcast & block-to-block paste with strict type safety, deep clone & single-step undo)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (disableKeyboardScroll) return;
      if (
        imeComposingRef.current ||
        e.isComposing ||
        e.key === "Process" ||
        e.keyCode === 229
      ) {
        return;
      }

      // 1. Escape handling (before App-level Escape)
      if (e.key === "Escape") {
        if (
          contextMenu ||
          fieldContextMenu ||
          groupContextMenu ||
          cellContextMenu ||
          arrayRowContextMenu ||
          editingAlias ||
          editingGroupName
        ) {
          e.preventDefault();
          setContextMenu(null);
          setFieldContextMenu(null);
          setGroupContextMenu(null);
          setCellContextMenu(null);
          setArrayRowContextMenu(null);
          setEditingAlias(null);
          setEditingGroupName(null);
          return;
        }

        const hasOpenPopover = Boolean(
          document.querySelector(
            '[role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"], [data-popover-open="true"]'
          )
        );
        if (hasOpenPopover) return;

        if (
          editingCell &&
          (editingCell.mode === "edit" || editingCell.mode === "replace")
        ) {
          e.preventDefault();
          blurGridControlFocus();
          setEditingCell(null);
          return;
        }

        if (copiedSource) {
          e.preventDefault();
          setCopiedSource(null);
          return;
        }

        if (selectedCell || selectedCellKeys.size > 0) {
          e.preventDefault();
          blurGridControlFocus();
          clearSelection();
          return;
        }
        return;
      }

      if (!selectedCell && selectedCellKeys.size === 0) return;
      if (
        contextMenu ||
        fieldContextMenu ||
        groupContextMenu ||
        cellContextMenu ||
        arrayRowContextMenu ||
        editingAlias ||
        editingGroupName
      ) {
        return;
      }

      const hasOpenPopover = Boolean(
        document.querySelector(
          '[role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"], [data-popover-open="true"]'
        )
      );
      if (hasOpenPopover) return;

      // Never hijack keyboard when a text input / textarea / select is focused (Editing mode, search bar, or drawer)
      // Exclude our hidden IME proxy input so Selected-state navigation & shortcuts keep working seamlessly.
      const activeEl = document.activeElement as HTMLElement | null;
      const activeIsImeProxy = isImeProxyElement(activeEl);
      const activeTag = (activeEl?.tagName ?? "").toUpperCase();
      const activeInputType =
        activeTag === "INPUT"
          ? ((activeEl as HTMLInputElement).type || "").toLowerCase()
          : "";
      const isTextInputFocused =
        !activeIsImeProxy &&
        (activeTag === "TEXTAREA" ||
          activeTag === "SELECT" ||
          Boolean(activeEl?.isContentEditable) ||
          (activeTag === "INPUT" &&
            activeInputType !== "checkbox" &&
            activeInputType !== "button" &&
            activeInputType !== "color"));

      if (isTextInputFocused) return;
      if (
        editingCell &&
        (editingCell.mode === "edit" || editingCell.mode === "replace")
      ) {
        return;
      }

      const effectiveFocus =
        selectedCell ??
        (selectedCellKeys.size > 0
          ? parseCellKey(Array.from(selectedCellKeys)[0])
          : null);
      if (!effectiveFocus) return;

      const row = rows.find((r) => r.resPath === effectiveFocus.rowResPath);
      const item = visibleFieldItems.find(
        (f) => f.key === effectiveFocus.fieldKey
      );
      if (!row || !item) return;

      const effectiveSelectedKeys =
        selectedCellKeys.size > 0
          ? selectedCellKeys
          : new Set([cellKeyOf(effectiveFocus.rowResPath, effectiveFocus.fieldKey)]);

      const isMod = e.ctrlKey || e.metaKey;

      // 2. Single-cell & Rectangular-block Ctrl+C / Ctrl+X / Batch Ctrl+V
      if (isMod && !e.altKey) {
        const lowerKey = e.key.toLowerCase();
        if (lowerKey === "c") {
          if (performCopySelection(effectiveSelectedKeys, effectiveFocus)) {
            e.preventDefault();
          }
          return;
        }

        if (lowerKey === "x") {
          if (performCutSelection(effectiveSelectedKeys, effectiveFocus)) {
            e.preventDefault();
          }
          return;
        }

        if (lowerKey === "v") {
          if (performPasteSelection(effectiveSelectedKeys, effectiveFocus)) {
            e.preventDefault();
          }
          return;
        }

        if (lowerKey === "z" || lowerKey === "y") {
          if (copiedSource) setCopiedSource(null);
          return;
        }
        return;
      }

      if (e.altKey) return;

      // 3. Arrow key cell navigation (Shift+Arrow extends rectangular selection)
      if (e.key === "ArrowUp") {
        e.preventDefault();
        moveSelection(effectiveFocus, "up", false, e.repeat, e.shiftKey);
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        moveSelection(effectiveFocus, "down", false, e.repeat, e.shiftKey);
        return;
      }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        moveSelection(effectiveFocus, "left", false, e.repeat, e.shiftKey);
        return;
      }
      if (e.key === "ArrowRight") {
        e.preventDefault();
        moveSelection(effectiveFocus, "right", false, e.repeat, e.shiftKey);
        return;
      }

      // 4. Tab / Shift+Tab (skip non-editable columns & group headers)
      if (e.key === "Tab") {
        e.preventDefault();
        moveSelection(effectiveFocus, e.shiftKey ? "left" : "right", true);
        return;
      }

      // 5. Enter / Shift+Enter:
      //    - Boolean toggles checkbox (blank virtual commits `true`)
      //    - @export_multiline enters in-cell textarea editing
      //    - ExtResource / File / Flattened Array header / Blank virtual popover field opens picker/popover
      //    - Otherwise move down / up
      if (e.key === "Enter") {
        e.preventDefault();
        const isLocked = isLockedExtSubCell(row, item);
        const isNonInstNull = isNonInstantiableNullSubCell(row, item);
        const isBlank = isBlankVirtualCell(row, item);
        if (!e.shiftKey && !isLocked && isNonInstNull) {
          notifyAbstractSubGuidance();
          return;
        }
        if (
          !e.shiftKey &&
          !isLocked &&
          effectiveSelectedKeys.size <= 1 &&
          item.parentDictField &&
          item.dictEntryIndex !== undefined
        ) {
          const curEntries = getEffectiveDictEntries(
            row.doc,
            item.parentDictField
          );
          if (item.dictEntryIndex >= curEntries.length) {
            const maxKeyCount = getDictKeyMaxCount(
              item.parentDictField,
              index
            );
            if (maxKeyCount === null || curEntries.length < maxKeyCount) {
              handleAppendDictEntryCell(row, item);
              return;
            }
          }
          moveSelection(effectiveFocus, "down", false);
          return;
        }
        if (!e.shiftKey && !isLocked && item.field.kind === "bool") {
          if (isBlank) {
            handleCellChange(row, item, { kind: "bool", value: true });
          } else {
            const curVal = getCellValue(row, item) ?? item.field.defaultValue;
            const curBool = curVal?.kind === "bool" ? curVal.value : false;
            handleCellChange(row, item, { kind: "bool", value: !curBool });
          }
          return;
        }
        if (
          !e.shiftKey &&
          !isLocked &&
          effectiveSelectedKeys.size <= 1 &&
          (item.field.kind === "String" || item.field.kind === "StringName") &&
          item.field.multiline
        ) {
          requestEditCell(row, item, "edit");
          return;
        }
        if (
          !e.shiftKey &&
          !isLocked &&
          effectiveSelectedKeys.size <= 1 &&
          (isExtResourcePickerCell(row, item) ||
            isFlattenableSimpleArrayField(item.field) ||
            (item.field.kind === "dictionary" &&
              isSimpleDictValueKind(item.field.valueKind)) ||
            (isBlank && isSpaceTriggerPopoverCell(row, item)))
        ) {
          requestEditCell(row, item, "trigger");
          return;
        }
        if (
          !e.shiftKey &&
          !isLocked &&
          effectiveSelectedKeys.size <= 1 &&
          ((item.isFlattenedHeader && isDrawerSubResourceCell(row, item)) ||
            (item.field.kind === "array" &&
              item.field.elementKind === "sub_resource" &&
              isDrawerSubResourceCell(row, item)) ||
            isDrawerDictField(item.field))
        ) {
          onOpenSubResourceDrawer(row.resPath, item.field.name);
          return;
        }
        moveSelection(effectiveFocus, e.shiftKey ? "up" : "down", false);
        return;
      }

      // 5b. Delete / Shift+Delete:
      // - Shift+Delete: directly splice flattened Array[T] element slot(s) (atomic Undo/Redo, pins row count)
      // - Delete: type-safe clear / reset (or delete entry in flattened Dictionary) across selected cells
      if (e.key === "Delete") {
        e.preventDefault();
        if (e.shiftKey) {
          performShiftDeleteArrayItems(effectiveSelectedKeys);
        } else {
          performClearSelection(effectiveSelectedKeys);
        }
        return;
      }

      // 6. F2: enter Editing mode keeping original value with caret at end
      if (e.key === "F2") {
        e.preventDefault();
        if (isLockedExtSubCell(row, item)) return;
        if (isNonInstantiableNullSubCell(row, item)) {
          notifyAbstractSubGuidance();
          return;
        }
        if (item.parentDictField && item.dictEntryIndex !== undefined) {
          const curEntries = getEffectiveDictEntries(
            row.doc,
            item.parentDictField
          );
          if (item.dictEntryIndex >= curEntries.length) {
            handleAppendDictEntryCell(row, item);
          } else {
            requestEditCell(row, item, "edit");
          }
          return;
        }
        if (
          isDirectTypeEditableField(item.field) ||
          isCompositeFocusableField(item.field)
        ) {
          requestEditCell(row, item, "edit");
        } else if (isSpaceTriggerPopoverCell(row, item)) {
          requestEditCell(row, item, "trigger");
        } else if (isDrawerSubResourceCell(row, item)) {
          const dirtyKey = item.parentSubField?.name ?? item.field.name;
          onOpenSubResourceDrawer(row.resPath, dirtyKey);
        }
        return;
      }

      // 7. Space: toggle bool / open enum or resource picker / open drawer
      if (e.key === " ") {
        if (isLockedExtSubCell(row, item)) {
          e.preventDefault();
          return;
        }
        if (isNonInstantiableNullSubCell(row, item)) {
          e.preventDefault();
          notifyAbstractSubGuidance();
          return;
        }
        if (item.field.kind === "bool") {
          e.preventDefault();
          if (isBlankVirtualCell(row, item)) {
            handleCellChange(row, item, { kind: "bool", value: true });
          } else {
            const curVal = getCellValue(row, item) ?? item.field.defaultValue;
            const curBool = curVal?.kind === "bool" ? curVal.value : false;
            handleCellChange(row, item, { kind: "bool", value: !curBool });
          }
          return;
        }
        if (isSpaceTriggerPopoverCell(row, item)) {
          e.preventDefault();
          requestEditCell(row, item, "trigger");
          return;
        }
        if (isDrawerSubResourceCell(row, item)) {
          e.preventDefault();
          const dirtyKey = item.parentSubField?.name ?? item.field.name;
          onOpenSubResourceDrawer(row.resPath, dirtyKey);
          return;
        }
        if (activeIsImeProxy) {
          e.preventDefault();
        }
        return;
      }

      // 8. Direct printable character overwrite on int / float / String / StringName
      if (
        !e.isComposing &&
        e.key !== "Process" &&
        e.keyCode !== 229 &&
        e.key.length === 1 &&
        isDirectTypeEditableField(item.field) &&
        !isLockedExtSubCell(row, item)
      ) {
        if (isNonInstantiableNullSubCell(row, item)) {
          e.preventDefault();
          notifyAbstractSubGuidance();
          return;
        }
        e.preventDefault();
        if (imeProxyRef.current) imeProxyRef.current.value = "";
        requestEditCell(row, item, "replace", e.key);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    disableKeyboardScroll,
    selectedCell,
    selectedCellKeys,
    editingCell,
    copiedSource,
    contextMenu,
    fieldContextMenu,
    groupContextMenu,
    cellContextMenu,
    arrayRowContextMenu,
    editingAlias,
    editingGroupName,
    rows,
    visibleFieldItems,
    blurGridControlFocus,
    clearSelection,
    getCellValue,
    handleAppendDictEntryCell,
    handleCellChange,
    isBlankVirtualCell,
    isDrawerSubResourceCell,
    isExtResourcePickerCell,
    isLockedExtSubCell,
    isNonInstantiableNullSubCell,
    isSpaceTriggerPopoverCell,
    moveSelection,
    notifyAbstractSubGuidance,
    requestEditCell,
    onOpenSubResourceDrawer,
    performClearSelection,
    performCopySelection,
    performCutSelection,
    performPasteSelection,
    performShiftDeleteArrayItems,
  ]);

  const handleGridMouseDownCapture = useCallback(
    (e: React.MouseEvent) => {
      if (imeComposingRef.current) {
        imeAbortOnNextEndRef.current = true;
        imeComposingRef.current = false;
        setImePreview(null);
        if (imeProxyRef.current) imeProxyRef.current.value = "";
      }
      if (e.button !== 0) return;

      // Prevent layout-shift misclick: when exiting a temporarily-expanded @export_multiline
      // editor via mouse click anywhere outside its textarea, hold the row height steady until
      // after mouseup/click finishes selecting the target cell below.
      if (
        editingCell &&
        (editingCell.mode === "edit" || editingCell.mode === "replace")
      ) {
        const editingItem = visibleFieldItems.find(
          (f) => f.key === editingCell.fieldKey
        );
        if (
          editingItem &&
          isMultilineStringField(editingItem.field) &&
          !isMultilineFieldExpanded(editingItem.key)
        ) {
          const targetEl = e.target as HTMLElement | null;
          if (!targetEl?.closest('textarea[data-multiline-inline="true"]')) {
            armHoldExpandedTarget({
              rowResPath: editingCell.rowResPath,
              fieldKey: editingCell.fieldKey,
            });
          }
        }
      }

      if (e.shiftKey || e.ctrlKey || e.metaKey) return;
      if (!modifierReleaseCleanupRef.current && !dragSelectCleanupRef.current) {
        clickSuppressionRef.current.onPlainMouseDown(e.detail);
      }
    },
    [
      armHoldExpandedTarget,
      editingCell,
      isMultilineFieldExpanded,
      visibleFieldItems,
    ]
  );

  const handleGridClickCapture = useCallback((e: React.MouseEvent) => {
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest('[role="menu"]')) return;
    if (clickSuppressionRef.current.consumeClickCapture()) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, []);

  const handleGridDoubleClickCapture = useCallback((e: React.MouseEvent) => {
    const hasModifier = e.shiftKey || e.ctrlKey || e.metaKey;
    if (clickSuppressionRef.current.consumeDoubleClickCapture(hasModifier)) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, []);

  const handleCellMouseDownCapture = useCallback(
    (
      e: React.MouseEvent<HTMLTableCellElement>,
      row: LoadedTresRow,
      item: FieldItem
    ) => {
      if (e.button !== 0) return;
      cancelLocatedHighlight();
      if (
        contextMenu ||
        fieldContextMenu ||
        groupContextMenu ||
        cellContextMenu ||
        arrayRowContextMenu ||
        editingAlias ||
        editingGroupName
      ) {
        return;
      }

      const targetEl = e.target as HTMLElement | null;
      if (targetEl?.closest('[data-no-cell-select="true"]')) return;

      const isCurrentlyEditingThisCell =
        editingCell?.rowResPath === row.resPath &&
        editingCell?.fieldKey === item.key &&
        (editingCell.mode === "edit" || editingCell.mode === "replace");

      // Inside an active text editor for this cell, let native cursor/text-selection work
      if (isCurrentlyEditingThisCell && targetEl?.closest("input, textarea")) {
        return;
      }

      // Let native scrollbar dragging work inside expanded @export_multiline cells without starting box-select
      const multilineScrollEl = targetEl?.closest(
        '[data-multiline-scroll="true"]'
      ) as HTMLElement | null;
      if (
        multilineScrollEl &&
        multilineScrollEl.scrollHeight > multilineScrollEl.clientHeight &&
        e.clientX >=
          multilineScrollEl.getBoundingClientRect().left +
            multilineScrollEl.clientWidth
      ) {
        return;
      }

      const coord: CellCoord = { rowResPath: row.resPath, fieldKey: item.key };
      const key = cellKeyOf(row.resPath, item.key);
      const currentSelectionState: GridSelectionState = {
        selectedCell,
        anchor: selectionAnchor,
        cursor: selectionCursor,
        selectedKeys: selectedCellKeys,
      };

      // 1. Shift + Click: rectangular range from anchor to clicked cell
      if (e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        armModifierClickSuppression();
        blurGridControlFocus();
        setEditingCell(null);

        const next = applyShiftClickSelection(
          currentSelectionState,
          coord,
          rowResPaths,
          visibleFieldKeys,
          viewMode
        );
        applySelectionState(next);
        if (next.selectedKeys.size > 1 || !isDrawerSubResourceCell(row, item)) {
          onSelectNonSubResource();
        }
        return;
      }

      // 2. Ctrl / Cmd + Click: discrete toggle of a single cell
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        armModifierClickSuppression();
        blurGridControlFocus();
        setEditingCell(null);

        const next = applyCtrlClickSelection(
          currentSelectionState,
          coord,
          rowResPaths,
          visibleFieldKeys
        );
        applySelectionState(next);
        if (next.selectedKeys.size > 1 || !isDrawerSubResourceCell(row, item)) {
          onSelectNonSubResource();
        }
        return;
      }

      // 3. Plain left mousedown on a boolean checkbox square: let checkbox toggle cleanly without drag-select
      if (targetEl?.closest('[data-bool-checkbox="true"]')) {
        return;
      }

      // 4. Plain left mousedown: track mouse drag across cells for Excel-style box selection
      dragSelectCleanupRef.current?.();
      let isDragging = false;
      let lastHoverKey = key;
      const prevUserSelect = document.body.style.userSelect;

      const onMove = (me: MouseEvent) => {
        if ((me.buttons & 1) === 0) {
          cleanup();
          return;
        }
        const elAtPoint = document.elementFromPoint(
          me.clientX,
          me.clientY
        ) as HTMLElement | null;
        const td = elAtPoint?.closest("td[data-cell-key]") as HTMLElement | null;
        const hoverKey = td?.getAttribute("data-cell-key") ?? null;

        if (!isDragging && hoverKey && hoverKey !== key) {
          isDragging = true;
          blurGridControlFocus();
          setEditingCell(null);
          document.body.style.userSelect = "none";
          window.getSelection()?.removeAllRanges();
          onSelectNonSubResource();
        }

        if (!isDragging) return;

        // Soft edge auto-scroll inside grid viewport
        const container = scrollContainerRef.current;
        if (container) {
          const rect = container.getBoundingClientRect();
          const stickyLeft =
            viewMode === "transposed"
              ? propColWidth
              : columnWidths["__frozen__"] ?? 210;
          const stickyTop = theadRef.current?.getBoundingClientRect().height ?? 36;
          const edge = 26;
          const step = 18;
          if (me.clientX > rect.right - edge) container.scrollLeft += step;
          else if (me.clientX < rect.left + stickyLeft + edge)
            container.scrollLeft -= step;
          if (me.clientY > rect.bottom - edge) container.scrollTop += step;
          else if (me.clientY < rect.top + stickyTop + edge)
            container.scrollTop -= step;
        }

        if (hoverKey && hoverKey !== lastHoverKey) {
          const parsed = parseCellKey(hoverKey);
          if (!parsed) return;
          if (
            !rowIndexMap.has(parsed.rowResPath) ||
            !visibleFieldIndexMap.has(parsed.fieldKey)
          ) {
            return;
          }
          const next = applyDragRectSelection(
            coord,
            parsed,
            rowResPaths,
            visibleFieldKeys,
            viewMode
          );
          applySelectionState(next);
          lastHoverKey = hoverKey;
        }
      };

      const cleanup = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", cleanup, true);
        window.removeEventListener("blur", cleanup);
        document.body.style.userSelect = prevUserSelect;
        dragSelectCleanupRef.current = null;
        if (isDragging) {
          clickSuppressionRef.current.armAfterDragMouseUp();
        }
      };

      dragSelectCleanupRef.current = cleanup;
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", cleanup, true);
      window.addEventListener("blur", cleanup);
    },
    [
      contextMenu,
      fieldContextMenu,
      groupContextMenu,
      cellContextMenu,
      arrayRowContextMenu,
      editingAlias,
      editingGroupName,
      editingCell,
      selectionAnchor,
      selectionCursor,
      selectedCell,
      selectedCellKeys,
      rowIndexMap,
      visibleFieldIndexMap,
      rowResPaths,
      visibleFieldKeys,
      viewMode,
      propColWidth,
      columnWidths,
      applySelectionState,
      armModifierClickSuppression,
      blurGridControlFocus,
      cancelLocatedHighlight,
      isCellReadOnly,
      isDrawerSubResourceCell,
      onSelectNonSubResource,
    ]
  );

  const handleCellClick = (
    e: React.MouseEvent,
    row: LoadedTresRow,
    item: FieldItem
  ) => {
    e.stopPropagation();
    if (e.shiftKey || e.ctrlKey || e.metaKey) return;
    const activeEl = document.activeElement as HTMLElement | null;
    if (
      activeEl &&
      activeEl !== imeProxyRef.current &&
      !scrollContainerRef.current?.contains(activeEl)
    ) {
      activeEl.blur();
    }
    selectCell(row, item);
  };

  const handleCellDoubleClick = (
    e: React.MouseEvent,
    row: LoadedTresRow,
    item: FieldItem
  ) => {
    e.stopPropagation();
    if (e.shiftKey || e.ctrlKey || e.metaKey) return;
    if (isLockedExtSubCell(row, item)) return;
    if (isNonInstantiableNullSubCell(row, item)) {
      notifyAbstractSubGuidance();
      return;
    }
    if (item.parentDictField && item.dictEntryIndex !== undefined) {
      const curEntries = getEffectiveDictEntries(row.doc, item.parentDictField);
      if (item.dictEntryIndex >= curEntries.length) {
        handleAppendDictEntryCell(row, item);
      }
      return;
    }
    if (isBlankVirtualCell(row, item) && item.field.kind === "bool") {
      handleCellChange(row, item, { kind: "bool", value: true });
      return;
    }
    if (
      isDirectTypeEditableField(item.field) ||
      isCompositeFocusableField(item.field)
    ) {
      requestEditCell(row, item, "edit");
    } else if (
      item.field.kind === "enum" ||
      isExtResourcePickerCell(row, item) ||
      isFlattenableSimpleArrayField(item.field) ||
      (item.field.kind === "dictionary" &&
        isSimpleDictValueKind(item.field.valueKind)) ||
      (isBlankVirtualCell(row, item) && isSpaceTriggerPopoverCell(row, item))
    ) {
      requestEditCell(row, item, "trigger");
    } else if (
      (item.isFlattenedHeader && isDrawerSubResourceCell(row, item)) ||
      (item.field.kind === "array" &&
        item.field.elementKind === "sub_resource" &&
        isDrawerSubResourceCell(row, item)) ||
      isDrawerDictField(item.field)
    ) {
      onOpenSubResourceDrawer(row.resPath, item.field.name);
    }
  };

  const handleBlankAreaClick = () => {
    clearSelection();
    cancelLocatedHighlight();
    setEditingAlias(null);
    setEditingGroupName(null);
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    onSelectNonSubResource();
  };

  const renderCellOverlays = (
    visRow: number,
    visCol: number,
    isCellInSelection: boolean,
    isSingleSelected: boolean,
    isFocusCell: boolean,
    isCellEditing: boolean,
    isCellInCopiedSource: boolean
  ) => {
    const showMultiSelection =
      isCellInSelection && !isSingleSelected && !isCellEditing;
    if (!showMultiSelection && !isCellInCopiedSource) return null;

    const selEdges = showMultiSelection
      ? getRegionEdgeFlags(
          visRow,
          visCol,
          selectedCellKeys,
          rowResPaths,
          visibleFieldKeys,
          viewMode
        )
      : null;

    const copyEdges =
      isCellInCopiedSource && copiedSource
        ? getRegionEdgeFlags(
            visRow,
            visCol,
            copiedSource.keys,
            rowResPaths,
            visibleFieldKeys,
            viewMode
          )
        : null;

    return (
      <>
        {selEdges && (
          <span
            aria-hidden="true"
            style={{
              borderTopWidth: selEdges.top ? 1.5 : 0,
              borderBottomWidth: selEdges.bottom ? 1.5 : 0,
              borderLeftWidth: selEdges.left ? 1.5 : 0,
              borderRightWidth: selEdges.right ? 1.5 : 0,
            }}
            className={`pointer-events-none absolute inset-0 z-[3] border-solid border-[#5c85d6] ${
              isFocusCell
                ? "bg-[#5c85d6]/[0.11] shadow-[inset_0_0_0_1px_rgba(126,161,232,0.45)]"
                : "bg-[#5c85d6]/[0.17]"
            }`}
          />
        )}
        {copyEdges && copiedSource && (
          <span
            key={`copy-src-${copiedSource.flashToken}`}
            aria-hidden="true"
            style={{
              borderTopWidth: copyEdges.top ? 1.5 : 0,
              borderBottomWidth: copyEdges.bottom ? 1.5 : 0,
              borderLeftWidth: copyEdges.left ? 1.5 : 0,
              borderRightWidth: copyEdges.right ? 1.5 : 0,
            }}
            className="pointer-events-none absolute inset-0 z-[4] border-solid ts-copy-source-overlay ts-copy-source-flash"
          />
        )}
      </>
    );
  };

  const beginEditGroupName = (rawGroupName: string) => {
    if (!rawGroupName) return;
    setEditingGroupName({
      rawGroupName,
      draft: getGroupCustomName(rawGroupName),
    });
  };

  const commitGroupName = () => {
    if (!editingGroupName) return;
    onSetGroupAlias(
      baseClass.className,
      editingGroupName.rawGroupName,
      editingGroupName.draft.trim()
    );
    setEditingGroupName(null);
  };

  const beginEditAlias = (item: FieldItem) => {
    const cur = getAlias(item.field);
    setEditingAlias({
      fieldKey: item.key,
      definedIn: item.field.definedIn,
      fieldName: item.field.name,
      draft: cur,
    });
  };

  const commitAlias = () => {
    if (!editingAlias) return;
    onSetFieldAlias(
      editingAlias.definedIn,
      editingAlias.fieldName,
      editingAlias.draft.trim()
    );
    setEditingAlias(null);
  };

  const renderGroupTitleText = (
    rawLabel: string,
    customGroupName: string,
    showRawAlias: boolean,
    parentSubField?: GdFieldDef,
    parentArrayField?: GdFieldDef,
    parentDictField?: GdFieldDef
  ) => {
    const flattenedParent = parentSubField ?? parentArrayField ?? parentDictField;
    if (flattenedParent) {
      const effectiveCustom = customGroupName || getAlias(flattenedParent);
      const rawParentGroup = [flattenedParent.category, flattenedParent.group]
        .filter(Boolean)
        .join(" / ");
      const parentGroupDisplay = rawParentGroup
        ? getGroupCustomName(rawParentGroup) || rawParentGroup
        : null;
      const { primaryTitle, rawTitle, parentGroupLabel } =
        resolveFlattenedSubResourceHeaderDisplay(
          flattenedParent.name,
          effectiveCustom,
          parentGroupDisplay
        );

      return (
        <>
          <span
            aria-hidden="true"
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              parentDictField
                ? "bg-[#6ba587]"
                : parentArrayField
                ? "bg-[#6c9fb0]"
                : "bg-[#9a86c8]"
            }`}
          />
          <span className="font-semibold text-[#ececf0] shrink-0 max-w-[calc(100%-12px)] truncate">
            {primaryTitle}
          </span>
          {rawTitle &&
            showRawAlias &&
            displaySettings.aliasDisplayMode === "alias_with_raw" && (
              <span className="text-[0.85em] font-mono font-normal text-[#6b6b76] min-w-0 shrink truncate">
                {rawTitle}
              </span>
            )}
          {parentGroupLabel !== null && (
            <span className="text-[0.88em] font-normal text-[#7e7e8c] min-w-0 shrink truncate">
              · {parentGroupLabel}
            </span>
          )}
        </>
      );
    }

    const { primaryTitle, rawTitle, categoryBadge } = resolveGroupHeaderDisplay(
      rawLabel,
      customGroupName
    );
    return (
      <>
        <span className="font-semibold text-[#ececf0] truncate">
          {primaryTitle}
        </span>
        {rawTitle &&
          showRawAlias &&
          displaySettings.aliasDisplayMode === "alias_with_raw" && (
            <span className="text-[0.85em] font-mono font-normal text-[#6b6b76] truncate">
              {rawTitle}
            </span>
          )}
        {categoryBadge !== null && (
          <span className="inline-block px-1.5 py-[1px] rounded-full text-[0.76em] leading-[1.3] font-normal text-[#9494a2] bg-[#2a2a31] border border-[#35353f] shrink-0 max-w-[140px] truncate">
            {categoryBadge}
          </span>
        )}
      </>
    );
  };

  // Render the single-line field header content (Alias + optional rawName on left, inline right-aligned Type on right!)
  const renderFieldLabelSingleLine = (
    item: FieldItem,
    canFlatten: boolean,
    emptyArraySlotRemove?: () => void
  ) => {
    const isArrayElem = Boolean(item.parentArrayField);
    const isDictElem = Boolean(item.parentDictField);
    const isFixedChild = isArrayElem || isDictElem;
    const alias = isFixedChild ? "" : getAlias(item.field);
    const isEditing = !isFixedChild && editingAlias?.fieldKey === item.key;

    if (isEditing && editingAlias) {
      return (
        <input
          autoFocus
          value={editingAlias.draft}
          placeholder={item.field.name}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) =>
            setEditingAlias({ ...editingAlias, draft: e.target.value })
          }
          onBlur={commitAlias}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commitAlias();
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setEditingAlias(null);
            }
          }}
          className={`w-full h-[1.75em] min-h-[22px] px-1.5 rounded bg-[#2a2a2f] border border-[#5c85d6] ${fontCls} text-left text-[#f4f4f5] placeholder-[#71717a]`}
        />
      );
    }

    const isCompactTypeLabel = item.field.rawType.length <= 6;
    const hasRightAction = Boolean(
      emptyArraySlotRemove || canFlatten || isMultilineStringField(item.field)
    );

    return (
      <div className="flex items-center justify-between gap-2 min-w-0 w-full">
        {/* Left: Fixed child slots (`↳ #1`, `↳ [0]`) stay shrink-0 so right type uses all remaining space;
            regular/sub-field rows keep natural width without prematurely truncating right type labels */}
        <div
          className={`flex items-center gap-1.5 ${
            isFixedChild ? "shrink-0" : "min-w-0 shrink overflow-hidden"
          }`}
        >
          {(item.parentSubField ||
            item.parentArrayField ||
            item.parentDictField) && (
            <span className="text-[0.83em] text-[#63636e] shrink-0">↳</span>
          )}
          {alias ? (
            <>
              <span
                className={`${fontCls} text-[#e4e4e7] font-medium shrink-0 max-w-full truncate`}
              >
                {alias}
              </span>
              {displaySettings.aliasDisplayMode === "alias_with_raw" && (
                <span className="font-mono text-[0.83em] text-[#6b6b76] truncate min-w-0 shrink">
                  {item.field.name}
                </span>
              )}
            </>
          ) : (
            <span
              className={`font-mono ${fontCls} ${
                isArrayElem
                  ? "text-[#a1a1aa] tabular-nums"
                  : isDictElem
                  ? "text-[#c8c8d2]"
                  : "text-[#d4d4d8]"
              } ${isFixedChild ? "whitespace-nowrap" : "truncate"}`}
            >
              {item.field.name}
            </span>
          )}
        </div>

        {/* Right: Single-line Right-Aligned Type Tag + optional Flatten / Empty Slot Remove / Multiline Expand Icon */}
        <div
          className={`flex items-center justify-end gap-1 ${
            isFixedChild
              ? "min-w-0 flex-1 overflow-hidden"
              : !displaySettings.showFieldType || isCompactTypeLabel
              ? "shrink-0"
              : hasRightAction
              ? "shrink-[999] overflow-hidden min-w-[calc(5ch+24px)]"
              : "shrink-[999] overflow-hidden min-w-[5ch]"
          }`}
        >
          {displaySettings.showFieldType && (
            <span
              className={`text-[0.83em] font-mono text-[#6b6b76] truncate text-right ${
                isFixedChild
                  ? "min-w-0 flex-1"
                  : isCompactTypeLabel
                  ? "shrink-0"
                  : "min-w-0 shrink"
              }`}
            >
              {item.field.rawType}
            </span>
          )}

          {emptyArraySlotRemove && (
            <button
              type="button"
              data-no-cell-select="true"
              data-no-drag
              data-tooltip={t("grid.action.removeEmptySlot")}
              aria-label={t("grid.action.removeEmptySlot")}
              onMouseDown={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                emptyArraySlotRemove();
              }}
              onDoubleClick={(e) => e.stopPropagation()}
              className="p-0.5 rounded text-[#8a8a96] hover:text-[#e58585] hover:bg-[#322426] shrink-0 opacity-0 group-hover:opacity-100 group-hover/colhdr:opacity-100 focus:opacity-100 transition-opacity cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          )}

          {canFlatten && (
            <button
              type="button"
              data-tooltip={
                item.field.kind === "array"
                  ? t("grid.action.flattenArray")
                  : item.field.kind === "dictionary"
                  ? t("grid.action.flattenDict")
                  : t("grid.action.flattenSub")
              }
              onClick={(e) => {
                e.stopPropagation();
                onExpandGroup?.(
                  buildFlattenedSubResourceGroupKey(sheetId, item.field)
                );
                onSetFieldFlattened(sheetId, item.field.name, true);
              }}
              className="p-0.5 rounded text-[#71717a] hover:text-[#e4e4e7] hover:bg-[#2c2c34] shrink-0"
            >
              <Columns3 className="w-3 h-3" />
            </button>
          )}

          {isMultilineStringField(item.field) && (() => {
            const isExpanded = isMultilineFieldExpanded(item.key);
            return (
              <button
                type="button"
                data-no-cell-select="true"
                data-tooltip={
                  isExpanded
                    ? t("grid.action.collapseMultiline")
                    : t("grid.action.expandMultiline")
                }
                aria-label={
                  isExpanded
                    ? t("grid.action.collapseMultiline")
                    : t("grid.action.expandMultiline")
                }
                aria-pressed={isExpanded}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleMultilineFieldExpanded(item.key);
                }}
                onDoubleClick={(e) => e.stopPropagation()}
                className={`p-0.5 rounded shrink-0 transition-colors cursor-pointer ${
                  isExpanded
                    ? "text-[#7ea1e8] bg-[#5c85d6]/15 hover:text-[#a5c0f5] hover:bg-[#5c85d6]/25"
                    : "text-[#71717a] hover:text-[#e4e4e7] hover:bg-[#2c2c34]"
                }`}
              >
                <AlignLeft className="w-3 h-3" />
              </button>
            );
          })()}
        </div>
      </div>
    );
  };

  const handleCellContextMenu = useCallback(
    (
      e: React.MouseEvent<HTMLTableCellElement>,
      row: LoadedTresRow,
      item: FieldItem
    ) => {
      // Allow native text-editing context menu when right-clicking directly inside an active text input
      if (isEditableContextMenuTarget(e.target)) {
        return;
      }

      e.preventDefault();
      e.stopPropagation();

      setContextMenu(null);
      setFieldContextMenu(null);
      setGroupContextMenu(null);
      setArrayRowContextMenu(null);

      const cellKey = cellKeyOf(row.resPath, item.key);
      const isAlreadyInSelection =
        selectedCellKeys.has(cellKey) ||
        (selectedCell?.rowResPath === row.resPath &&
          selectedCell?.fieldKey === item.key);

      if (!isAlreadyInSelection) {
        blurGridControlFocus();
        selectCell(row, item);
      }

      const rect = e.currentTarget.getBoundingClientRect();
      setCellContextMenu({
        x: e.clientX,
        y: e.clientY,
        rowResPath: row.resPath,
        fieldKey: item.key,
        anchorRect: {
          top: rect.top,
          bottom: rect.bottom,
          left: rect.left,
          width: rect.width,
        },
      });
    },
    [blurGridControlFocus, selectCell, selectedCell, selectedCellKeys]
  );

  // Context menus portal (unified visual spec via ContextMenu primitives)
  const contextMenuPortals = (
    <>
      {contextMenu && (
        <ContextMenu x={contextMenu.x} y={contextMenu.y}>
          <ContextMenuHeader
            icon={<FileCode2 className="w-3 h-3 text-[#8a8a96]" />}
          >
            {contextMenu.row.fileName}
          </ContextMenuHeader>
          <ContextMenuItem
            icon={<CopyPlus className="w-3 h-3" />}
            onClick={() => {
              onCloneRow(contextMenu.row);
              setContextMenu(null);
            }}
          >
            {t("grid.menu.cloneRow")}
          </ContextMenuItem>
          <ContextMenuItem
            icon={<ClipboardCopy className="w-3 h-3" />}
            onClick={() => {
              onCopyFullTres(contextMenu.row);
              setContextMenu(null);
            }}
          >
            {t("grid.menu.copyFullTres")}
          </ContextMenuItem>
          {contextMenu.row.isDirty && !contextMenu.row.isNew && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem
                danger
                icon={<RotateCcw className="w-3 h-3" />}
                onClick={() => {
                  onRevertRow(contextMenu.row);
                  setContextMenu(null);
                }}
              >
                {t("grid.menu.revertRow")}
              </ContextMenuItem>
            </>
          )}
        </ContextMenu>
      )}

      {fieldContextMenu && (
        <ContextMenu x={fieldContextMenu.x} y={fieldContextMenu.y}>
          <ContextMenuHeader mono>
            {fieldContextMenu.field.name}
          </ContextMenuHeader>
          <ContextMenuItem
            icon={<Pencil className="w-3 h-3" />}
            onClick={() => {
              const hit = fieldItems.find(
                (i) => i.field.name === fieldContextMenu.field.name
              );
              if (hit) beginEditAlias(hit);
              setFieldContextMenu(null);
            }}
          >
            {t("grid.menu.setCustomName")}
          </ContextMenuItem>
          {fieldContextMenu.currentAlias && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem
                danger
                icon={<Trash2 className="w-3 h-3" />}
                onClick={() => {
                  onSetFieldAlias(
                    fieldContextMenu.field.definedIn,
                    fieldContextMenu.field.name,
                    ""
                  );
                  setFieldContextMenu(null);
                }}
              >
                {t("grid.menu.clearCustomName")}
              </ContextMenuItem>
            </>
          )}
        </ContextMenu>
      )}

      {groupContextMenu && (
        <ContextMenu x={groupContextMenu.x} y={groupContextMenu.y}>
          <ContextMenuHeader>{groupContextMenu.rawGroupName}</ContextMenuHeader>
          <ContextMenuItem
            icon={<Pencil className="w-3 h-3" />}
            onClick={() => {
              beginEditGroupName(groupContextMenu.rawGroupName);
              setGroupContextMenu(null);
            }}
          >
            {t("grid.menu.setCustomName")}
          </ContextMenuItem>
          {groupContextMenu.currentCustomName && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem
                danger
                icon={<Trash2 className="w-3 h-3" />}
                onClick={() => {
                  onSetGroupAlias(
                    baseClass.className,
                    groupContextMenu.rawGroupName,
                    ""
                  );
                  setGroupContextMenu(null);
                }}
              >
                {t("grid.menu.clearCustomName")}
              </ContextMenuItem>
            </>
          )}
        </ContextMenu>
      )}

      {cellContextMenu && (() => {
        const clickedKey = cellKeyOf(
          cellContextMenu.rowResPath,
          cellContextMenu.fieldKey
        );
        const effectiveSelectedKeys =
          selectedCellKeys.size > 0 && selectedCellKeys.has(clickedKey)
            ? selectedCellKeys
            : new Set([clickedKey]);
        const effectiveFocus: CellCoord =
          selectedCell &&
          effectiveSelectedKeys.has(
            cellKeyOf(selectedCell.rowResPath, selectedCell.fieldKey)
          )
            ? selectedCell
            : {
                rowResPath: cellContextMenu.rowResPath,
                fieldKey: cellContextMenu.fieldKey,
              };
        const targetRow = rows.find(
          (r) => r.resPath === effectiveFocus.rowResPath
        );
        const targetItem = visibleFieldItems.find(
          (f) => f.key === effectiveFocus.fieldKey
        );
        const isSingle = effectiveSelectedKeys.size <= 1;
        const canEdit =
          isSingle &&
          !!targetRow &&
          !!targetItem &&
          !isCellReadOnly(targetRow, targetItem);
        const allSelectedLocked = Array.from(effectiveSelectedKeys).every((k) => {
          const parsed = parseCellKey(k);
          if (!parsed) return false;
          const r = rows.find((rr) => rr.resPath === parsed.rowResPath);
          const it = visibleFieldItems.find((fi) => fi.key === parsed.fieldKey);
          return Boolean(r && it && isLockedExtSubCell(r, it));
        });
        const hasClipboard = Boolean(activeClipboardRef.current);
        let hasPopulatedArrayItemRemoval = false;
        let allSelectedDictEntry = effectiveSelectedKeys.size > 0;
        let hasPopulatedDictEntry = false;
        let allSelectedEnumDictWhole = effectiveSelectedKeys.size > 0;
        const enumDictFillTargets: {
          rowResPath: string;
          dictField: GdFieldDef;
        }[] = [];
        let totalMissingEnumDictKeys = 0;
        for (const k of effectiveSelectedKeys) {
          const parsed = parseCellKey(k);
          if (!parsed) {
            allSelectedDictEntry = false;
            allSelectedEnumDictWhole = false;
            continue;
          }
          const r = rows.find((rr) => rr.resPath === parsed.rowResPath);
          const it = visibleFieldItems.find((fi) => fi.key === parsed.fieldKey);
          if (!r || !it) {
            allSelectedDictEntry = false;
            allSelectedEnumDictWhole = false;
            continue;
          }
          if (it.parentArrayField && it.arrayIndex !== undefined) {
            const curItems = getEffectiveArrayItems(r.doc, it.parentArrayField);
            if (it.arrayIndex < curItems.length) {
              hasPopulatedArrayItemRemoval = true;
            }
          }
          if (it.parentDictField && it.dictEntryIndex !== undefined) {
            const curEntries = getEffectiveDictEntries(
              r.doc,
              it.parentDictField
            );
            if (it.dictEntryIndex < curEntries.length) {
              hasPopulatedDictEntry = true;
            }
          } else {
            allSelectedDictEntry = false;
          }
          if (
            it.field.kind === "dictionary" &&
            it.field.keyKind === "enum" &&
            !it.parentDictField &&
            !it.parentSubField &&
            !isLockedExtSubCell(r, it) &&
            getDictKeyEnumOptions(it.field, index).length > 0
          ) {
            enumDictFillTargets.push({
              rowResPath: r.resPath,
              dictField: it.field,
            });
            totalMissingEnumDictKeys += getMissingEnumDictKeys(
              r.doc,
              it.field,
              index
            ).length;
          } else {
            allSelectedEnumDictWhole = false;
          }
        }

        const showFillEnumDictItem =
          allSelectedEnumDictWhole && enumDictFillTargets.length > 0;

        const canOpenDictEntryDrawer = Boolean(
          isSingle &&
            targetRow &&
            targetItem?.parentDictField &&
            targetItem.dictEntryIndex !== undefined &&
            hasPopulatedDictEntry &&
            isDrawerDictField(targetItem.parentDictField)
        );

        let locMenuEligible = false;
        let locMenuRawKey = "";
        let locMenuIsMultiline = false;
        if (
          localization &&
          localization.availableLocales.length > 0 &&
          isSingle &&
          targetRow &&
          targetItem
        ) {
          if (
            targetItem.parentDictField &&
            targetItem.dictEntryIndex !== undefined
          ) {
            if (
              (targetItem.parentDictField.valueKind === "String" ||
                targetItem.parentDictField.valueKind === "StringName") &&
              hasPopulatedDictEntry
            ) {
              const entries = getEffectiveDictEntries(
                targetRow.doc,
                targetItem.parentDictField
              );
              const slot = entries[targetItem.dictEntryIndex];
              if (slot) {
                locMenuEligible = true;
                locMenuRawKey =
                  slot.value.kind === "string" ||
                  slot.value.kind === "string_name"
                    ? slot.value.value
                    : "";
              }
            }
          } else if (
            !targetItem.isFlattenedHeader &&
            (targetItem.field.kind === "String" ||
              targetItem.field.kind === "StringName") &&
            !isBlankVirtualCell(targetRow, targetItem)
          ) {
            locMenuEligible = true;
            const val =
              getCellValue(targetRow, targetItem) ??
              targetItem.field.defaultValue;
            locMenuRawKey =
              val && (val.kind === "string" || val.kind === "string_name")
                ? val.value
                : "";
            locMenuIsMultiline = Boolean(targetItem.field.multiline);
          }
        }

        const handleFillMissingEnumDictSelection = () => {
          if (totalMissingEnumDictKeys <= 0 || enumDictFillTargets.length === 0) {
            return;
          }
          const docsMap = new Map<string, TresDocument>();
          for (const r of rows) {
            docsMap.set(r.resPath, r.doc);
          }
          const res = executeBatchFillMissingEnumDictKeys(
            docsMap,
            enumDictFillTargets,
            index
          );
          if (res.updates.length > 0) {
            if (onBatchUpdateRowDocs) {
              onBatchUpdateRowDocs(res.updates);
            } else {
              for (const upd of res.updates) {
                onUpdateRowDoc(
                  upd.rowResPath,
                  upd.nextDoc,
                  upd.dirtyFieldNames[0] ?? ""
                );
              }
            }
            onNotify(
              res.updatedFileCount > 1
                ? t("grid.toast.filledEnumKeysMulti", {
                    keys: res.totalAddedKeys,
                    files: res.updatedFileCount,
                  })
                : tPlural(
                    res.totalAddedKeys,
                    "grid.toast.filledEnumKeysOne",
                    "grid.toast.filledEnumKeys",
                    { keys: res.totalAddedKeys }
                  )
            );
          }
        };

        return (
          <ContextMenu x={cellContextMenu.x} y={cellContextMenu.y}>
            <ContextMenuItem
              icon={<Pencil className="w-3 h-3" />}
              shortcut="F2"
              disabled={!canEdit}
              onClick={() => {
                if (canEdit && targetRow && targetItem) {
                  performEditCell(targetRow, targetItem);
                }
                setCellContextMenu(null);
              }}
            >
              {t("common.edit")}
            </ContextMenuItem>
            {locMenuEligible && localization && (
              <ContextMenuItem
                icon={<Languages className="w-3 h-3" />}
                disabled={!locMenuRawKey.trim()}
                onClick={() => {
                  if (locMenuRawKey.trim()) {
                    localization.onOpenPopover(
                      locMenuRawKey,
                      locMenuIsMultiline,
                      cellContextMenu.anchorRect
                    );
                  }
                  setCellContextMenu(null);
                }}
              >
                {t("grid.menu.translations")}
              </ContextMenuItem>
            )}
            {canOpenDictEntryDrawer && targetRow && targetItem?.parentDictField && (
              <ContextMenuItem
                icon={<ChevronRight className="w-3 h-3" />}
                onClick={() => {
                  selectCell(targetRow, targetItem, { preserveDrawer: true });
                  onOpenSubResourceDrawer(
                    targetRow.resPath,
                    targetItem.parentDictField!.name,
                    targetItem.dictEntryIndex
                  );
                  setCellContextMenu(null);
                }}
              >
                {t("grid.menu.openDrawer")}
              </ContextMenuItem>
            )}
            {showFillEnumDictItem && (
              <ContextMenuItem
                icon={<ListPlus className="w-3 h-3" />}
                disabled={totalMissingEnumDictKeys === 0}
                onClick={() => {
                  if (totalMissingEnumDictKeys > 0) {
                    handleFillMissingEnumDictSelection();
                  }
                  setCellContextMenu(null);
                }}
              >
                {totalMissingEnumDictKeys === 0
                  ? t("grid.menu.fillAllEnumKeysNone")
                  : t("grid.menu.fillAllEnumKeys")}
              </ContextMenuItem>
            )}
            <ContextMenuItem
              icon={<Copy className="w-3 h-3" />}
              shortcut="Ctrl+C"
              onClick={() => {
                performCopySelection(effectiveSelectedKeys, effectiveFocus);
                setCellContextMenu(null);
              }}
            >
              {t("common.copy")}
            </ContextMenuItem>
            <ContextMenuItem
              icon={<Scissors className="w-3 h-3" />}
              shortcut="Ctrl+X"
              disabled={allSelectedLocked}
              onClick={() => {
                if (!allSelectedLocked) {
                  performCutSelection(effectiveSelectedKeys, effectiveFocus);
                }
                setCellContextMenu(null);
              }}
            >
              {t("common.cut")}
            </ContextMenuItem>
            <ContextMenuItem
              icon={<ClipboardPaste className="w-3 h-3" />}
              shortcut="Ctrl+V"
              disabled={!hasClipboard || allSelectedLocked}
              onClick={() => {
                if (hasClipboard && !allSelectedLocked) {
                  performPasteSelection(effectiveSelectedKeys, effectiveFocus);
                }
                setCellContextMenu(null);
              }}
            >
              {t("common.paste")}
            </ContextMenuItem>
            <ContextMenuSeparator />
            {allSelectedDictEntry ? (
              <ContextMenuItem
                danger
                icon={<Trash2 className="w-3 h-3" />}
                shortcut="Delete"
                disabled={!hasPopulatedDictEntry}
                onClick={() => {
                  if (hasPopulatedDictEntry) {
                    performClearSelection(effectiveSelectedKeys);
                  }
                  setCellContextMenu(null);
                }}
              >
                {t("grid.menu.deleteEntry")}
              </ContextMenuItem>
            ) : (
              <>
                <ContextMenuItem
                  icon={<Eraser className="w-3 h-3" />}
                  shortcut="Delete"
                  disabled={allSelectedLocked}
                  onClick={() => {
                    if (!allSelectedLocked) {
                      performClearSelection(effectiveSelectedKeys);
                    }
                    setCellContextMenu(null);
                  }}
                >
                  {t("common.clear")}
                </ContextMenuItem>
                <ContextMenuItem
                  icon={<RotateCcw className="w-3 h-3" />}
                  disabled={allSelectedLocked}
                  onClick={() => {
                    if (!allSelectedLocked) {
                      performResetSelection(effectiveSelectedKeys);
                    }
                    setCellContextMenu(null);
                  }}
                >
                  {t("common.reset")}
                </ContextMenuItem>
              </>
            )}
            {hasPopulatedArrayItemRemoval && (
              <>
                <ContextMenuSeparator />
                <ContextMenuItem
                  danger
                  icon={<Trash2 className="w-3 h-3" />}
                  shortcut="Shift+Del"
                  onClick={() => {
                    performShiftDeleteArrayItems(effectiveSelectedKeys);
                    setCellContextMenu(null);
                  }}
                >
                  {t("grid.menu.removeItem")}
                </ContextMenuItem>
              </>
            )}
          </ContextMenu>
        );
      })()}

      {arrayRowContextMenu && (
        <ContextMenu
          x={arrayRowContextMenu.x}
          y={arrayRowContextMenu.y}
          widthClass="min-w-52 w-max max-w-[300px]"
        >
          <ContextMenuHeader mono>
            {arrayRowContextMenu.slotKind === "dict_entry"
              ? `${arrayRowContextMenu.parentField.name} #${arrayRowContextMenu.slotIndex + 1}`
              : `${arrayRowContextMenu.parentField.name}[${arrayRowContextMenu.slotIndex}]`}
          </ContextMenuHeader>
          {arrayRowContextMenu.isPureEmptyTrailing ? (
            <ContextMenuItem
              icon={<X className="w-3 h-3" />}
              onClick={() => {
                removeVirtualArraySlot(
                  arrayRowContextMenu.parentField,
                  arrayRowContextMenu.currentDisplayLength,
                  arrayRowContextMenu.currentMaxDataLength
                );
                setArrayRowContextMenu(null);
              }}
            >
              {t("grid.action.removeEmptySlot")}
            </ContextMenuItem>
          ) : (
            <ContextMenuItem
              danger
              icon={<Trash2 className="w-3 h-3" />}
              onClick={() => {
                handleRemoveArrayIndexAcrossAllFiles(
                  arrayRowContextMenu.parentField,
                  arrayRowContextMenu.slotIndex
                );
                setArrayRowContextMenu(null);
              }}
            >
              {t("grid.menu.deleteArrayIndexAll", {
                index: arrayRowContextMenu.slotIndex,
              })}
            </ContextMenuItem>
          )}
        </ContextMenu>
      )}

      {fileReorder.draggingIdx !== null &&
        fileReorder.pointerPos &&
        rows[fileReorder.draggingIdx] &&
        createPortal(
          <div
            style={{
              left: fileReorder.pointerPos.x + 14,
              top: fileReorder.pointerPos.y + 12,
            }}
            className="fixed z-50 pointer-events-none px-2.5 py-1 rounded border border-[#5c85d6]/80 bg-[#232634]/95 text-xs font-medium text-[#eef2ff] shadow-xl shadow-black/60 flex items-center gap-1.5 max-w-[240px]"
          >
            <FileCode2 className="w-3.5 h-3.5 text-[#7ea1e8] shrink-0" />
            <span className="truncate">
              {rows[fileReorder.draggingIdx].fileName}
            </span>
          </div>,
          document.body
        )}
    </>
  );

  const stickyHeaderBottomShadow = (
    <div
      aria-hidden="true"
      style={{
        top: headerShadowMetrics.top,
        left: 0,
        right: headerShadowMetrics.rightInset,
        background:
          "linear-gradient(to bottom, rgba(0, 0, 0, 0.28), transparent)",
      }}
      className={`pointer-events-none absolute h-[10px] z-[25] transition-opacity duration-150 ${
        isScrolledY && headerShadowMetrics.top > 0
          ? "opacity-100"
          : "opacity-0"
      }`}
    />
  );

  const imeProxyInput = (
    <input
      ref={imeProxyRef}
      type="text"
      aria-hidden="true"
      tabIndex={-1}
      data-ime-proxy="true"
      autoComplete="off"
      autoCorrect="off"
      autoCapitalize="off"
      spellCheck={false}
      style={{
        position: "fixed",
        left: imeProxyPos.left,
        top: imeProxyPos.top,
        width: 1,
        height: 20,
        opacity: 0,
        pointerEvents: "none",
        zIndex: -1,
        padding: 0,
        margin: 0,
        border: 0,
      }}
      onCompositionStart={() => {
        if (!imeArmedTarget) return;
        imeAbortOnNextEndRef.current = false;
        imeComposingRef.current = true;
        syncImeProxyPosition({
          rowResPath: imeArmedTarget.row.resPath,
          fieldKey: imeArmedTarget.item.key,
        });
        setImePreview({
          rowResPath: imeArmedTarget.row.resPath,
          fieldKey: imeArmedTarget.item.key,
          text: "",
        });
      }}
      onCompositionUpdate={(e) => {
        if (!imeArmedTarget || !imeComposingRef.current) return;
        const text = e.currentTarget.value || e.data || "";
        setImePreview({
          rowResPath: imeArmedTarget.row.resPath,
          fieldKey: imeArmedTarget.item.key,
          text,
        });
      }}
      onCompositionEnd={(e) => {
        const aborted = imeAbortOnNextEndRef.current;
        imeAbortOnNextEndRef.current = false;
        imeComposingRef.current = false;
        const committed = e.currentTarget.value || e.data || "";
        e.currentTarget.value = "";
        setImePreview(null);
        if (!aborted && committed.length > 0 && imeArmedTarget) {
          requestEditCell(
            imeArmedTarget.row,
            imeArmedTarget.item,
            "replace",
            committed
          );
        }
      }}
      onInput={(e) => {
        if (!imeArmedTarget) {
          e.currentTarget.value = "";
          return;
        }
        if (imeComposingRef.current) {
          setImePreview({
            rowResPath: imeArmedTarget.row.resPath,
            fieldKey: imeArmedTarget.item.key,
            text: e.currentTarget.value,
          });
          return;
        }
        const typed = e.currentTarget.value;
        if (!typed) return;
        e.currentTarget.value = "";
        setImePreview(null);
        requestEditCell(
          imeArmedTarget.row,
          imeArmedTarget.item,
          "replace",
          typed
        );
      }}
      onPaste={(e) => e.preventDefault()}
      onCut={(e) => e.preventDefault()}
      onBlur={(e) => {
        if (imeComposingRef.current) {
          imeComposingRef.current = false;
          imeAbortOnNextEndRef.current = false;
          setImePreview(null);
        }
        if (e.currentTarget.value) {
          e.currentTarget.value = "";
        }
      }}
    />
  );

  const renderFlattenedHeaderCellContent = (
    row: LoadedTresRow,
    group: FieldGroup,
    headerItem: FieldItem,
    isSingleSelected: boolean,
    cellEditReq: CellEditRequest | null
  ) => {
    if (group.parentArrayField) {
      const cellVal = getCellValue(row, headerItem);
      return (
        <CellEditor
          projectRoot={projectRoot}
          field={group.parentArrayField}
          value={cellVal}
          doc={row.doc}
          index={index}
          columnSamplePaths={columnSamplePathsByField[group.parentArrayField.name]}
          compact
          rowDensity={displaySettings.rowDensity}
          gridManaged
          arraySelectOnlyOnClick
          isSelected={isSingleSelected}
          editRequest={cellEditReq}
          onSelectCell={() => selectCell(row, headerItem)}
          onRequestEdit={(mode, initialDraft) =>
            requestEditCell(row, headerItem, mode ?? "trigger", initialDraft)
          }
          onEditComplete={(action) =>
            handleCellEditComplete(row, headerItem, action)
          }
          onChange={(updater) => handleCellChange(row, headerItem, updater)}
          onMutateDoc={(mutator) => handleMutateRowDoc(row, headerItem, mutator)}
        />
      );
    }

    if (group.parentDictField) {
      const cellVal = getCellValue(row, headerItem);
      return (
        <CellEditor
          projectRoot={projectRoot}
          field={group.parentDictField}
          value={cellVal}
          doc={row.doc}
          index={index}
          dictKeySuggestions={dictKeySuggestionsByField[group.parentDictField.name]}
          compact
          rowDensity={displaySettings.rowDensity}
          gridManaged
          isSelected={isSingleSelected}
          editRequest={cellEditReq}
          onSelectCell={() => selectCell(row, headerItem)}
          onRequestEdit={(mode, initialDraft) =>
            requestEditCell(row, headerItem, mode ?? "trigger", initialDraft)
          }
          onEditComplete={(action) =>
            handleCellEditComplete(row, headerItem, action)
          }
          onChange={(updater) => handleCellChange(row, headerItem, updater)}
          onMutateDoc={(mutator) => handleMutateRowDoc(row, headerItem, mutator)}
          onOpenSubResourceDrawer={() =>
            onOpenSubResourceDrawer(row.resPath, group.parentDictField!.name)
          }
        />
      );
    }

    const parentSubField = group.parentSubField;
    if (!parentSubField) return null;

    const extInfo = getFlattenedExtInfo(row, parentSubField);
    if (extInfo) {
      const { resPath, fileName, matchedSheet } = extInfo;
      return (
        <div className="flex items-center justify-between gap-1 min-w-0 w-full">
          <div
            data-tooltip={resPath}
            className="flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-[#6ba587] shrink-0" />
            <span className="truncate font-normal text-[0.92em] text-[#b4b4c0]">
              {fileName}
            </span>
          </div>
          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              data-no-cell-select="true"
              data-tooltip={t("grid.action.makeUnique")}
              aria-label={t("grid.action.makeUnique")}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                handleConvertExtToInline(row, parentSubField);
              }}
              onDoubleClick={(e) => e.stopPropagation()}
              className="p-0.5 rounded text-[#8a8a96] hover:text-[#f4f4f5] hover:bg-[#32323c] transition-colors cursor-pointer"
            >
              <Unlink className="w-3 h-3" />
            </button>
            <button
              type="button"
              data-no-cell-select="true"
              aria-disabled={!matchedSheet}
              data-tooltip={
                matchedSheet
                  ? t("grid.action.jumpToSheet", { name: matchedSheet.name })
                  : t("grid.action.unmappedSheet")
              }
              aria-label={
                matchedSheet
                  ? t("grid.action.jumpToSheet", { name: matchedSheet.name })
                  : t("grid.action.unmappedSheet")
              }
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                if (matchedSheet) {
                  onNavigateToExternalResource?.(matchedSheet.id, resPath);
                }
              }}
              onDoubleClick={(e) => e.stopPropagation()}
              className={`p-0.5 rounded transition-colors ${
                matchedSheet
                  ? "text-[#7ea1e8] hover:text-[#e4e4e7] hover:bg-[#32323c] cursor-pointer"
                  : "text-[#52525b] opacity-45 cursor-not-allowed"
              }`}
            >
              <ArrowUpRight className="w-3 h-3" />
            </button>
          </div>
        </div>
      );
    }

    const parentProp = row.doc.resource.properties.find(
      (p) => p.key === parentSubField.name
    );
    if (parentProp?.value.kind === "sub_resource") {
      const subId = parentProp.value.id;
      const sub = row.doc.subResources.find((s) => s.id === subId);
      if (sub) {
        const subCls = resolveSubResourceClass(row.doc, sub, index);
        const typeName =
          subCls?.className ??
          sub.type ??
          parentSubField.resourceType ??
          `SubResource(${subId})`;
        return (
          <div
            data-tooltip={typeName}
            className="flex items-center gap-1.5 min-w-0 w-full overflow-hidden"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-[#9a86c8] shrink-0" />
            <span className="truncate font-normal text-[0.92em] text-[#b4b4c0]">
              {typeName}
            </span>
          </div>
        );
      }
    }

    // `null` column: reuse the exact collapsed-state ExtResourcePicker entry
    // (hover/selected folder icon, click/double-click/Enter opens picker with external .tres + "+ 新建内联 SubResource")
    const subChoices = getSubResourceClassChoices(
      parentSubField.resourceType,
      index
    );
    const triggerToken =
      cellEditReq?.mode === "trigger" ? cellEditReq.token : 0;
    const compactH =
      displaySettings.rowDensity === "compact"
        ? "h-[22px]"
        : displaySettings.rowDensity === "relaxed"
        ? "h-[30px]"
        : "h-[26px]";

    return (
      <ExtResourcePicker
        projectRoot={projectRoot}
        currentPath=""
        resourceType={parentSubField.resourceType}
        index={index}
        compact
        controlHeightClass={compactH}
        fontCls={fontCls}
        triggerOpenToken={triggerToken}
        onTriggerClick={() => selectCell(row, headerItem)}
        selectOnlyOnClick
        isSelected={isSingleSelected}
        isDefaultValue
        leadingIndicator="dot"
        inlineSubResourceChoices={subChoices}
        onCreateSubResource={(className) => {
          selectCell(row, headerItem);
          handleCellChange(row, headerItem, (draftDoc) => {
            const created = createSubResourceForClass(
              draftDoc,
              className,
              index
            );
            return { kind: "sub_resource", id: created.id };
          });
          onExpandGroup?.(group.groupKey);
        }}
        onSelect={(resPath) => {
          if (!resPath) {
            handleCellChange(row, headerItem, { kind: "null" });
            return;
          }
          const resType = inferExtResourceType(resPath, "Resource");
          handleCellChange(row, headerItem, (draftDoc) => {
            const extId = ensureExtResource(draftDoc, resPath, resType, index);
            return { kind: "ext_resource", id: extId };
          });
        }}
      />
    );
  };

  // =========================================================================
  // VIEW 1 (DEFAULT): TRANSPOSED — Fields as Rows, .tres Files as Columns
  // =========================================================================
  if (viewMode === "transposed") {
    const defaultFileColW = getFileColDefaultWidth(
      displaySettings.defaultColWidth
    );
    const fileColWidths = rows.map(
      (row) => columnWidths[`__file__:${row.resPath}`] ?? defaultFileColW
    );
    const totalTableWidth =
      propColWidth + fileColWidths.reduce((sum, w) => sum + w, 0);

    return (
      <div className="relative isolate flex-1 min-w-0 h-full overflow-hidden flex flex-col bg-[#18181b]">
        <div
          ref={scrollContainerRef}
          data-grid-scroll
          onScroll={handleGridScroll}
          onMouseDownCapture={handleGridMouseDownCapture}
          onMouseDown={handleMiddleDragStart}
          onClickCapture={handleGridClickCapture}
          onDoubleClickCapture={handleGridDoubleClickCapture}
          onClick={handleBlankAreaClick}
          className="flex-1 min-w-0 h-full overflow-auto relative bg-[#18181b]"
        >
        <table
          style={rows.length > 0 ? { width: totalTableWidth } : undefined}
          className={`border-separate border-spacing-0 table-fixed ${
            rows.length === 0 ? "w-full" : ""
          } ${fontCls}`}
        >
          <colgroup>
            <col style={{ width: propColWidth }} />
            {rows.length === 0 ? (
              <col />
            ) : (
              rows.map((row, idx) => (
                <col key={row.resPath} style={{ width: fileColWidths[idx] }} />
              ))
            )}
          </colgroup>
          <thead ref={theadRef} className="sticky top-0 z-20 select-none">
            <tr className="bg-[#242428]">
              <th
                style={{
                  width: propColWidth,
                  minWidth: propColWidth,
                  maxWidth: propColWidth,
                }}
                className={`sticky top-0 left-0 z-30 bg-[#242428] px-3 py-1.5 text-left align-middle ${frozenCornerEdgeCls}`}
              >
                <div className="flex items-center justify-between gap-2 min-w-0">
                  <span className={`${fontCls} font-semibold leading-snug text-[#e4e4e7] whitespace-nowrap`}>
                    {t("grid.header.fields")}
                  </span>
                  <span className="text-[0.83em] text-[#71717a] tabular-nums truncate">
                    {t(
                      fieldItems.length === 1 && rows.length === 1
                        ? "grid.header.fieldsAndFilesOneEach"
                        : fieldItems.length === 1
                        ? "grid.header.fieldsAndFilesOneField"
                        : rows.length === 1
                        ? "grid.header.fieldsAndFilesOneFile"
                        : "grid.header.fieldsAndFiles",
                      { fields: fieldItems.length, files: rows.length }
                    )}
                  </span>
                </div>
                <div
                  data-no-drag
                  onPointerDown={(e) => e.stopPropagation()}
                  onMouseDown={(e) => startResize("__prop_col__", propColWidth, e)}
                  className="absolute top-0 right-0 w-1.5 h-full cursor-col-resize hover:bg-[#5c85d6]/60 transition-colors"
                />
              </th>

              {rows.length === 0 ? (
                <th
                  className={`relative bg-[#242428] px-4 py-1.5 text-left ${fontCls} font-normal text-[#71717a] ${frozenBottomEdgeCls}`}
                >
                  {t("grid.header.noMatchingFiles")}
                </th>
              ) : (
                rows.map((row, rowIdx) => {
                  const colKey = `__file__:${row.resPath}`;
                  const colW = columnWidths[colKey] ?? defaultFileColW;
                  const { stem, ext } = splitFileNameExt(row.fileName);
                  const subDir = row.relToDir.includes("/")
                    ? row.relToDir.slice(0, row.relToDir.lastIndexOf("/"))
                    : "";
                  const rowClass = resolveRootResourceClass(row.doc, index);
                  const isSubclass =
                    rowClass && rowClass.className !== baseClass.className;
                  const isDraggingCol = fileReorder.draggingIdx === rowIdx;
                  const isDropBefore =
                    fileReorder.draggingIdx !== null &&
                    fileReorder.overIdx === rowIdx &&
                    fileReorder.draggingIdx > rowIdx;
                  const isDropAfter =
                    fileReorder.draggingIdx !== null &&
                    fileReorder.overIdx === rowIdx &&
                    fileReorder.draggingIdx < rowIdx;
                  const isLocatedCol = locatedFile?.resPath === row.resPath;

                  return (
                    <th
                      key={row.resPath}
                      ref={(el) => {
                        fileReorder.setItemRef(rowIdx)(el);
                        if (el) {
                          fileHeaderRefs.current.set(row.resPath, el);
                        } else {
                          fileHeaderRefs.current.delete(row.resPath);
                        }
                      }}
                      style={{ width: colW, minWidth: colW, maxWidth: colW }}
                      data-tooltip={
                        rows.length > 1
                          ? `${row.resPath}\n${t("grid.hint.dragHorizontal")}`
                          : row.resPath
                      }
                      onPointerDown={(e) => fileReorder.startDrag(rowIdx, e)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setContextMenu({ x: e.clientX, y: e.clientY, row });
                      }}
                      className={`relative border-r border-r-[#303036] px-2.5 py-1.5 text-left align-middle transition-colors touch-none ${
                        rows.length > 1
                          ? "cursor-grab active:cursor-grabbing"
                          : "cursor-default"
                      } ${
                        isDraggingCol
                          ? "opacity-55 bg-[#2c3142]"
                          : "bg-[#242428] hover:bg-[#2a2a30]"
                      } ${
                        !isDraggingCol && isLocatedCol
                          ? "ts-locate-header-col"
                          : ""
                      } ${frozenBottomEdgeCls}`}
                    >
                      {isDropBefore && (
                        <div className="pointer-events-none absolute top-0 bottom-0 left-0 w-[2px] bg-[#5c85d6] z-20" />
                      )}
                      {isDropAfter && (
                        <div className="pointer-events-none absolute top-0 bottom-0 right-0 w-[2px] bg-[#5c85d6] z-20" />
                      )}
                      <div className="flex items-center gap-1.5 min-w-0 leading-snug">
                        <span
                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                            row.isNew
                              ? "bg-[#6ba587]"
                              : row.isDirty
                              ? "bg-[#d99b43]"
                              : "bg-transparent"
                          }`}
                        />
                        <span className="truncate font-medium text-[#e4e4e7]">
                          {stem}
                          {ext && (
                            <span className="text-[#63636e] font-normal">
                              {ext}
                            </span>
                          )}
                        </span>
                        {isSubclass && (
                          <span className="text-[0.83em] font-mono px-1 rounded bg-[#2d2d35] text-[#a1a1aa] border border-[#3a3a44] shrink-0">
                            {rowClass.className}
                          </span>
                        )}
                      </div>
                      {subDir && (
                        <div className="text-[0.83em] text-[#71717a] truncate flex items-center gap-1 mt-0.5 pl-3">
                          <Folder className="w-[0.95em] h-[0.95em] shrink-0" />
                          <span className="truncate">{subDir}</span>
                        </div>
                      )}

                      <div
                        data-no-drag
                        onPointerDown={(e) => e.stopPropagation()}
                        onMouseDown={(e) => startResize(colKey, colW, e)}
                        className="absolute top-0 right-0 w-1.5 h-full cursor-col-resize hover:bg-[#5c85d6]/60 transition-colors"
                      />
                    </th>
                  );
                })
              )}
            </tr>
          </thead>

          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td
                  colSpan={2}
                  className="py-16 text-center text-xs text-[#71717a]"
                >
                  {fileSearchQuery.trim() ? (
                    <>
                      {t("grid.empty.noMatchingFilesBefore")}
                      <span className="font-mono text-[#d4d4d8]">
                        {fileSearchQuery.trim()}
                      </span>
                      {t("grid.empty.noMatchingFilesAfter")}
                    </>
                  ) : (
                    <>
                      {t("grid.empty.noTresForClassBefore")}{" "}
                      <span className="font-mono text-[#d4d4d8]">
                        {baseClass.className}
                      </span>{" "}
                      {t("grid.empty.noTresForClassAfter")}
                    </>
                  )}
                </td>
              </tr>
            ) : fieldGroups.length === 0 ? (
              <tr>
                <td
                  colSpan={rows.length + 1}
                  className="py-16 text-center text-xs text-[#71717a]"
                >
                  {parsedFieldSearch.isActive ? (
                    parsedFieldSearch.mode === "group" ? (
                      <>
                        {t("grid.empty.noMatchingGroupBefore")}
                        <span className="font-mono text-[#d4d4d8]">
                          {parsedFieldSearch.displayTerm}
                        </span>
                        {t("grid.empty.noMatchingGroupAfter")}
                      </>
                    ) : (
                      <>
                        {t("grid.empty.noMatchingFieldBefore")}
                        <span className="font-mono text-[#d4d4d8]">
                          {parsedFieldSearch.displayTerm}
                        </span>
                        {t("grid.empty.noMatchingFieldAfter")}
                      </>
                    )
                  ) : (
                    t("grid.empty.noDisplayableFields")
                  )}
                </td>
              </tr>
            ) : (
              fieldGroups.map((group, groupIdx) => {
                const customGroupName = getGroupCustomName(group.label);
                const isEditingGroup =
                  group.label !== "" &&
                  editingGroupName?.rawGroupName === group.label;
                const isCollapsedGroupDirty =
                  group.collapsed &&
                  collapsedGroupDirtyByIndex[groupIdx] !== null;

                return (
                <React.Fragment key={group.groupKey}>
                  {/* Full-width Collapsible Group Header Row (omitted for ungrouped top-level fields) */}
                  {group.label !== "" && (
                  <tr
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setGroupContextMenu({
                        x: e.clientX,
                        y: e.clientY,
                        rawGroupName: group.label,
                        currentCustomName: customGroupName,
                      });
                    }}
                    className="bg-[#222226] select-none"
                  >
                    {group.parentSubField ||
                    group.parentArrayField ||
                    group.parentDictField ? (() => {
                      const flattenedParent = (group.parentSubField ??
                        group.parentArrayField ??
                        group.parentDictField)!;
                      const headerItem = group.headerItem!;
                      const headerFieldIdx =
                        visibleFieldIndexMap.get(headerItem.key) ?? 0;

                      return (
                      <>
                        {/* Left sticky property-name area for flattened SubResource / Array[T] group:
                            keeps 2px yellow left bar ONLY when collapsed AND dirty */}
                        <td
                          style={{
                            width: propColWidth,
                            minWidth: propColWidth,
                            maxWidth: propColWidth,
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!isEditingGroup) {
                              onToggleGroup(group.groupKey);
                            }
                          }}
                          className={`sticky left-0 z-10 p-0 border-b border-b-[#303036] cursor-pointer transition-colors ${
                            isCollapsedGroupDirty
                              ? "bg-[#292621] hover:bg-[#2f2b25] shadow-[inset_2px_0_0_#d99b43]"
                              : "bg-[#222226] hover:bg-[#28282e]"
                          } ${frozenRightEdgeCls}`}
                        >
                          <div
                            className={`flex justify-between pl-3 pr-[13px] items-center gap-1.5 max-w-full overflow-hidden ${densityPad.groupPy} ${fontCls} font-semibold leading-snug text-[#c8c8d2]`}
                          >
                            <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
                              <span
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onToggleGroup(group.groupKey);
                                }}
                                className="inline-flex items-center justify-center shrink-0"
                              >
                                {group.collapsed ? (
                                  <ChevronRight className="w-[1.1em] h-[1.1em] text-[#8a8a96] shrink-0" />
                                ) : (
                                  <ChevronDown className="w-[1.1em] h-[1.1em] text-[#8a8a96] shrink-0" />
                                )}
                              </span>

                              {isEditingGroup && editingGroupName ? (
                                <input
                                  autoFocus
                                  value={editingGroupName.draft}
                                  placeholder={flattenedParent.name}
                                  onClick={(e) => e.stopPropagation()}
                                  onDoubleClick={(e) => e.stopPropagation()}
                                  onChange={(e) =>
                                    setEditingGroupName({
                                      ...editingGroupName,
                                      draft: e.target.value,
                                    })
                                  }
                                  onBlur={commitGroupName}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      e.preventDefault();
                                      commitGroupName();
                                    } else if (e.key === "Escape") {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      setEditingGroupName(null);
                                    }
                                  }}
                                  className={`min-w-0 flex-1 max-w-48 h-[1.7em] min-h-[22px] px-1.5 rounded bg-[#2a2a2f] border border-[#5c85d6] ${fontCls} font-normal text-left text-[#f4f4f5] placeholder-[#71717a]`}
                                />
                              ) : (
                                <span
                                  data-tooltip={
                                    customGroupName ||
                                    getAlias(flattenedParent) ||
                                    group.label.includes(" › ")
                                      ? group.label
                                      : undefined
                                  }
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (groupClickTimerRef.current) {
                                      window.clearTimeout(
                                        groupClickTimerRef.current
                                      );
                                    }
                                    groupClickTimerRef.current =
                                      window.setTimeout(() => {
                                        groupClickTimerRef.current = null;
                                        onToggleGroup(group.groupKey);
                                      }, 210);
                                  }}
                                  onDoubleClick={(e) => {
                                    e.stopPropagation();
                                    if (groupClickTimerRef.current) {
                                      window.clearTimeout(
                                        groupClickTimerRef.current
                                      );
                                      groupClickTimerRef.current = null;
                                    }
                                    beginEditGroupName(group.label);
                                  }}
                                  className="inline-flex items-center gap-1.5 min-w-0 overflow-hidden"
                                >
                                  {renderGroupTitleText(
                                    group.label,
                                    customGroupName,
                                    true,
                                    group.parentSubField,
                                    group.parentArrayField,
                                    group.parentDictField
                                  )}
                                </span>
                              )}

                              <span className="text-[0.85em] font-mono font-normal tabular-nums text-[#787886] ml-0.5 shrink-0">
                                ({group.items.length})
                              </span>
                            </div>

                            <button
                              type="button"
                              data-tooltip={
                                group.parentArrayField || group.parentDictField
                                  ? t("grid.action.collapseFlattened")
                                  : t("grid.action.collapseFlattenedSub")
                              }
                              onClick={(e) => {
                                e.stopPropagation();
                                collapseFlattenedField(flattenedParent.name);
                              }}
                              onDoubleClick={(e) => e.stopPropagation()}
                              className="p-0.5 rounded text-[#7ea1e8] hover:text-[#e4e4e7] hover:bg-[#2c2c34] shrink-0"
                            >
                              <Columns3 className="w-3 h-3" />
                            </button>
                          </div>
                        </td>

                        {/* Per-file selectable header cells for flattened SubResource / Array[T] */}
                        {rows.map((row, rowIdx) => {
                          const colKey = `__file__:${row.resPath}`;
                          const colW = columnWidths[colKey] ?? defaultFileColW;
                          const isHeaderDirty = isFlattenedSubResourceHeaderDirty(
                            row.dirtyFields,
                            flattenedParent.name
                          );
                          const isLocatedCol =
                            locatedFile?.resPath === row.resPath;
                          const isDraggingCol =
                            fileReorder.draggingIdx === rowIdx;
                          const hdrCellKey = cellKeyOf(
                            row.resPath,
                            headerItem.key
                          );
                          const isFocusCell =
                            selectedCell?.rowResPath === row.resPath &&
                            selectedCell?.fieldKey === headerItem.key;
                          const isCellInSelection =
                            selectedCellKeys.has(hdrCellKey) || isFocusCell;
                          const isSingleSelected =
                            isFocusCell && selectedCellKeys.size <= 1;
                          const cellEditReq =
                            editingCell?.rowResPath === row.resPath &&
                            editingCell?.fieldKey === headerItem.key
                              ? editingCell
                              : null;
                          const isCellInCopiedSource =
                            copiedSource?.keys.has(hdrCellKey) ?? false;

                          return (
                            <td
                              key={`subhdr_${group.groupKey}_${row.resPath}`}
                              ref={setCellRef(hdrCellKey)}
                              data-cell-key={hdrCellKey}
                              data-cell-selected={
                                isCellInSelection ? "true" : undefined
                              }
                              style={{
                                width: colW,
                                minWidth: colW,
                                maxWidth: colW,
                              }}
                              onMouseDownCapture={(e) =>
                                handleCellMouseDownCapture(e, row, headerItem)
                              }
                              onClick={(e) =>
                                handleCellClick(e, row, headerItem)
                              }
                              onDoubleClick={(e) =>
                                handleCellDoubleClick(e, row, headerItem)
                              }
                              onContextMenu={(e) =>
                                handleCellContextMenu(e, row, headerItem)
                              }
                              className={`group/cell relative border-r border-r-[#303036] border-b border-b-[#303036] px-2 ${densityPad.groupPy} align-middle cursor-default transition-colors ${
                                isDraggingCol
                                  ? "opacity-50 bg-[#1f222c]"
                                  : isSingleSelected
                                  ? `z-[2] outline outline-[1.5px] -outline-offset-[1.5px] outline-[#5c85d6] ${
                                      isHeaderDirty
                                        ? "bg-[#292623]"
                                        : "bg-[#232735]"
                                    }`
                                  : isHeaderDirty
                                  ? "bg-[#292621] hover:bg-[#2f2b25]"
                                  : "bg-[#222226] hover:bg-[#28282e]"
                              } ${
                                !isDraggingCol && isHeaderDirty
                                  ? "shadow-[inset_2px_0_0_#d99b43]"
                                  : ""
                              } ${
                                !isDraggingCol && isLocatedCol
                                  ? "ts-locate-col-cell"
                                  : ""
                              }`}
                            >
                              {renderFlattenedHeaderCellContent(
                                row,
                                group,
                                headerItem,
                                isSingleSelected,
                                cellEditReq
                              )}
                              {renderCellOverlays(
                                headerFieldIdx,
                                rowIdx,
                                isCellInSelection,
                                isSingleSelected,
                                isFocusCell,
                                false,
                                isCellInCopiedSource
                              )}
                            </td>
                          );
                        })}
                      </>
                      );
                    })() : (
                      <td
                        colSpan={rows.length + 1}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (!isEditingGroup) {
                            onToggleGroup(group.groupKey);
                          }
                        }}
                        className="p-0 bg-[#222226] border-b border-b-[#303036] border-r border-r-[#303036] cursor-pointer hover:bg-[#28282e] transition-colors"
                      >
                        <div
                          style={{
                            minWidth: propColWidth,
                          }}
                          className={`sticky left-0 inline-flex px-3 items-center gap-1.5 max-w-full overflow-hidden ${densityPad.groupPy} ${fontCls} font-semibold leading-snug text-[#c8c8d2] ${
                            isCollapsedGroupDirty
                              ? "bg-[#d99b43]/[0.06] shadow-[inset_2px_0_0_#d99b43]"
                              : ""
                          }`}
                        >
                          <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
                            <span
                              onClick={(e) => {
                                e.stopPropagation();
                                onToggleGroup(group.groupKey);
                              }}
                              className="inline-flex items-center justify-center shrink-0"
                            >
                              {group.collapsed ? (
                                <ChevronRight className="w-[1.1em] h-[1.1em] text-[#8a8a96] shrink-0" />
                              ) : (
                                <ChevronDown className="w-[1.1em] h-[1.1em] text-[#8a8a96] shrink-0" />
                              )}
                            </span>

                            {isEditingGroup && editingGroupName ? (
                              <input
                                autoFocus
                                value={editingGroupName.draft}
                                placeholder={group.label}
                                onClick={(e) => e.stopPropagation()}
                                onDoubleClick={(e) => e.stopPropagation()}
                                onChange={(e) =>
                                  setEditingGroupName({
                                    ...editingGroupName,
                                    draft: e.target.value,
                                  })
                                }
                                onBlur={commitGroupName}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    commitGroupName();
                                  } else if (e.key === "Escape") {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    setEditingGroupName(null);
                                  }
                                }}
                                className={`w-48 h-[1.7em] min-h-[22px] px-1.5 rounded bg-[#2a2a2f] border border-[#5c85d6] ${fontCls} font-normal text-left text-[#f4f4f5] placeholder-[#71717a]`}
                              />
                            ) : (
                              <span
                                data-tooltip={
                                  customGroupName ? group.label : undefined
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (groupClickTimerRef.current) {
                                    window.clearTimeout(
                                      groupClickTimerRef.current
                                    );
                                  }
                                  groupClickTimerRef.current = window.setTimeout(
                                    () => {
                                      groupClickTimerRef.current = null;
                                      onToggleGroup(group.groupKey);
                                    },
                                    210
                                  );
                                }}
                                onDoubleClick={(e) => {
                                  e.stopPropagation();
                                  if (groupClickTimerRef.current) {
                                    window.clearTimeout(
                                      groupClickTimerRef.current
                                    );
                                    groupClickTimerRef.current = null;
                                  }
                                  beginEditGroupName(group.label);
                                }}
                                className="inline-flex items-center gap-1.5 min-w-0 truncate"
                              >
                                {renderGroupTitleText(
                                  group.label,
                                  customGroupName,
                                  true
                                )}
                              </span>
                            )}

                            <span className="text-[0.85em] font-mono font-normal tabular-nums text-[#787886] ml-0.5 shrink-0">
                              ({group.items.length})
                            </span>
                          </div>
                        </div>
                      </td>
                    )}
                  </tr>
                  )}

                  {/* Field Rows inside Group */}
                  {!group.collapsed &&
                    group.items.map((item) => {
                      const canFlatten =
                        !item.parentSubField &&
                        !item.parentArrayField &&
                        !item.parentDictField &&
                        isFieldFlattenable(item.field, index);
                      const isArrayElemRow = Boolean(item.parentArrayField);
                      const isDictElemRow = Boolean(item.parentDictField);
                      const isDictEntryRow = Boolean(
                        item.parentDictField && item.dictEntryIndex !== undefined
                      );
                      const isPureEmptyArrayRow = Boolean(
                        isArrayElemRow &&
                          item.arrayIndex !== undefined &&
                          item.arrayIndex >= (group.arrayMaxDataLength ?? 0)
                      );
                      const isPureEmptyDictEntryRow = Boolean(
                        isDictEntryRow &&
                          item.dictEntryIndex !== undefined &&
                          item.dictEntryIndex >= (group.dictMaxDataLength ?? 0)
                      );
                      const alias =
                        isArrayElemRow || isDictElemRow
                          ? ""
                          : getAlias(item.field);
                      const isMultilineRow = isMultilineStringField(item.field);
                      const isPersistentMultilineExpanded =
                        isMultilineRow && isMultilineFieldExpanded(item.key);
                      const isRowEditingMultiline =
                        isMultilineRow &&
                        editingCell?.fieldKey === item.key &&
                        (editingCell.mode === "edit" ||
                          editingCell.mode === "replace");
                      const isRowHoldExpanded =
                        isMultilineRow &&
                        holdExpandedTarget?.fieldKey === item.key;
                      const isRowExpanded =
                        isPersistentMultilineExpanded ||
                        isRowEditingMultiline ||
                        isRowHoldExpanded;

                      return (
                        <tr
                          key={item.key}
                          className="hover:bg-[#1e1e23] transition-colors group"
                        >
                          {/* Frozen Left Field Label Cell — SINGLE LINE with right-aligned type & double-click alias */}
                          <td
                            style={{
                              width: propColWidth,
                              minWidth: propColWidth,
                              maxWidth: propColWidth,
                            }}
                            {...(isArrayElemRow || isDictElemRow
                              ? {}
                              : fieldTooltipAttrs(item.field))}
                            onDoubleClick={(e) => {
                              if (isArrayElemRow || isDictElemRow) return;
                              e.stopPropagation();
                              beginEditAlias(item);
                            }}
                            onContextMenu={(e) => {
                              if (
                                isPureEmptyDictEntryRow &&
                                item.parentDictField &&
                                item.dictEntryIndex !== undefined
                              ) {
                                e.preventDefault();
                                e.stopPropagation();
                                setContextMenu(null);
                                setFieldContextMenu(null);
                                setGroupContextMenu(null);
                                setCellContextMenu(null);
                                setArrayRowContextMenu({
                                  x: e.clientX,
                                  y: e.clientY,
                                  slotKind: "dict_entry",
                                  parentField: item.parentDictField,
                                  slotIndex: item.dictEntryIndex,
                                  isPureEmptyTrailing: true,
                                  currentDisplayLength:
                                    group.dictDisplayLength ??
                                    group.items.length,
                                  currentMaxDataLength:
                                    group.dictMaxDataLength ?? 0,
                                });
                                return;
                              }
                              if (isDictElemRow) return;
                              if (
                                isArrayElemRow &&
                                item.parentArrayField &&
                                item.arrayIndex !== undefined
                              ) {
                                e.preventDefault();
                                e.stopPropagation();
                                setContextMenu(null);
                                setFieldContextMenu(null);
                                setGroupContextMenu(null);
                                setCellContextMenu(null);
                                setArrayRowContextMenu({
                                  x: e.clientX,
                                  y: e.clientY,
                                  slotKind: "array",
                                  parentField: item.parentArrayField,
                                  slotIndex: item.arrayIndex,
                                  isPureEmptyTrailing: isPureEmptyArrayRow,
                                  currentDisplayLength:
                                    group.arrayDisplayLength ??
                                    group.items.length,
                                  currentMaxDataLength:
                                    group.arrayMaxDataLength ?? 0,
                                });
                                return;
                              }
                              e.preventDefault();
                              e.stopPropagation();
                              setArrayRowContextMenu(null);
                              setFieldContextMenu({
                                x: e.clientX,
                                y: e.clientY,
                                field: item.field,
                                currentAlias: alias,
                              });
                            }}
                            className={`sticky left-0 z-10 bg-[#1c1c20] group-hover:bg-[#212126] border-b border-b-[#27272d] px-3 ${
                              isRowExpanded
                                ? "pt-[9px] pb-1.5 align-top"
                                : `${densityPad.labelPy} align-middle`
                            } text-left select-none cursor-default ${frozenRightEdgeCls}`}
                          >
                            {renderFieldLabelSingleLine(
                              item,
                              canFlatten,
                              isPureEmptyArrayRow && item.parentArrayField
                                ? () =>
                                    removeVirtualArraySlot(
                                      item.parentArrayField!,
                                      group.arrayDisplayLength ??
                                        group.items.length,
                                      group.arrayMaxDataLength ?? 0
                                    )
                                : isPureEmptyDictEntryRow && item.parentDictField
                                ? () =>
                                    removeVirtualArraySlot(
                                      item.parentDictField!,
                                      group.dictDisplayLength ??
                                        group.items.length,
                                      group.dictMaxDataLength ?? 0
                                    )
                                : undefined
                            )}
                          </td>

                          {/* Value Cells */}
                          {rows.map((row, rowIdx) => {
                            const colKey = `__file__:${row.resPath}`;
                            const colW = columnWidths[colKey] ?? defaultFileColW;
                            const dirtyKey =
                              item.parentSubField?.name ??
                              item.parentArrayField?.name ??
                              item.parentDictField?.name ??
                              item.field.name;
                            const isCellDirty = isFieldItemDirtyForRow(
                              row,
                              item
                            );
                            const isDrawerActive = isDictEntryRow
                              ? selectedDrawerCell?.rowResPath === row.resPath &&
                                selectedDrawerCell?.fieldName ===
                                  item.parentDictField?.name &&
                                selectedDrawerCell?.dictEntryIndex ===
                                  item.dictEntryIndex
                              : !item.parentSubField &&
                                !item.parentArrayField &&
                                !item.parentDictField &&
                                selectedDrawerCell?.rowResPath === row.resPath &&
                                selectedDrawerCell?.fieldName ===
                                  item.field.name &&
                                selectedDrawerCell?.dictEntryIndex === undefined;
                            const isLocked = isLockedExtSubCell(row, item);
                            const isBlank = isBlankVirtualCell(row, item);
                            const isNonInstNull = isNonInstantiableNullSubCell(
                              row,
                              item
                            );
                            const cellVal = getCellValue(row, item);
                            const cellDoc = getCellDoc(row, item);
                            const isLocatedCol =
                              locatedFile?.resPath === row.resPath;
                            const isDraggingCol =
                              fileReorder.draggingIdx === rowIdx;
                            const isDropBefore =
                              fileReorder.draggingIdx !== null &&
                              fileReorder.overIdx === rowIdx &&
                              fileReorder.draggingIdx > rowIdx;
                            const isDropAfter =
                              fileReorder.draggingIdx !== null &&
                              fileReorder.overIdx === rowIdx &&
                              fileReorder.draggingIdx < rowIdx;
                            const cellKey = cellKeyOf(row.resPath, item.key);
                            const fieldIdx =
                              visibleFieldIndexMap.get(item.key) ?? 0;
                            const isFocusCell =
                              selectedCell?.rowResPath === row.resPath &&
                              selectedCell?.fieldKey === item.key;
                            const isCellInSelection =
                              selectedCellKeys.has(cellKey) || isFocusCell;
                            const isSingleSelected =
                              isFocusCell && selectedCellKeys.size <= 1;
                            const isCellEditing =
                              editingCell?.rowResPath === row.resPath &&
                              editingCell?.fieldKey === item.key &&
                              (editingCell.mode === "edit" ||
                                editingCell.mode === "replace");
                            const isCellImeComposing =
                              imePreview?.rowResPath === row.resPath &&
                              imePreview?.fieldKey === item.key;
                            const cellEditReq =
                              editingCell?.rowResPath === row.resPath &&
                              editingCell?.fieldKey === item.key
                                ? editingCell
                                : null;
                            const isCellInCopiedSource =
                              copiedSource?.keys.has(cellKey) ?? false;
                            const multilineMergeKey =
                              isMultilineRow && isCellEditing && cellEditReq
                                ? `multiline:${sheetId}:${cellEditReq.token}`
                                : undefined;

                            return (
                              <td
                                key={cellKey}
                                ref={setCellRef(cellKey)}
                                data-cell-key={cellKey}
                                data-cell-selected={
                                  isCellInSelection ? "true" : undefined
                                }
                                style={{
                                  width: colW,
                                  minWidth: colW,
                                  maxWidth: colW,
                                }}
                                onMouseDownCapture={(e) =>
                                  handleCellMouseDownCapture(e, row, item)
                                }
                                onClick={(e) => handleCellClick(e, row, item)}
                                onDoubleClick={(e) =>
                                  handleCellDoubleClick(e, row, item)
                                }
                                onContextMenu={(e) =>
                                  handleCellContextMenu(e, row, item)
                                }
                                className={`group/cell relative border-r border-r-[#27272d] border-b border-b-[#27272d] ${
                                  isDictEntryRow ? "px-1.5" : "px-2"
                                } ${
                                  isRowExpanded
                                    ? "py-[4px] align-top"
                                    : `${densityPad.cellPy} align-middle`
                                } text-left transition-colors ${
                                  isDraggingCol
                                    ? "opacity-50 bg-[#1f222c]"
                                    : isCellEditing || isCellImeComposing
                                    ? "z-[3] bg-[#222530] outline outline-2 -outline-offset-2 outline-[#7ea1e8]"
                                    : isSingleSelected
                                    ? `z-[2] outline outline-[1.5px] -outline-offset-[1.5px] outline-[#5c85d6] ${
                                        isCellDirty
                                          ? "bg-[#292623]"
                                          : isLocked
                                          ? "bg-[#1e212b]"
                                          : "bg-[#212531]"
                                      }`
                                    : isDrawerActive
                                    ? "bg-[#252833]"
                                    : isCellDirty
                                    ? "bg-[#26231e]"
                                    : isLocked
                                    ? "bg-[#1b1b20]"
                                    : "focus-within:bg-[#232329]"
                                } ${
                                  isDropBefore
                                    ? "shadow-[inset_2px_0_0_#5c85d6]"
                                    : isDropAfter
                                    ? "shadow-[inset_-2px_0_0_#5c85d6]"
                                    : !isDraggingCol && isDrawerActive
                                    ? "shadow-[inset_2px_0_0_#5c85d6]"
                                    : !isDraggingCol && isCellDirty
                                    ? "shadow-[inset_2px_0_0_#d99b43]"
                                    : ""
                                } ${
                                  !isDraggingCol && isLocatedCol
                                    ? "ts-locate-col-cell"
                                    : ""
                                }`}
                              >
                                <div className={isLocked ? "opacity-70" : undefined}>
                                  {item.parentDictField &&
                                  item.dictEntryIndex !== undefined ? (
                                    <FlattenedDictEntryCell
                                      projectRoot={projectRoot}
                                      parentDictField={item.parentDictField}
                                      entries={getEffectiveDictEntries(
                                        row.doc,
                                        item.parentDictField
                                      )}
                                      slotIndex={item.dictEntryIndex}
                                      doc={row.doc}
                                      index={index}
                                      keySuggestions={
                                        dictKeySuggestionsByField[
                                          item.parentDictField.name
                                        ]
                                      }
                                      rowDensity={displaySettings.rowDensity}
                                      isSelected={isSingleSelected}
                                      isEditing={isCellEditing}
                                      editRequest={cellEditReq}
                                      pendingKeyFocusToken={
                                        pendingDictKeyFocus?.rowResPath ===
                                          row.resPath &&
                                        pendingDictKeyFocus?.fieldKey ===
                                          item.key
                                          ? pendingDictKeyFocus.token
                                          : 0
                                      }
                                      onPendingKeyFocusConsumed={() =>
                                        setPendingDictKeyFocus((prev) =>
                                          prev &&
                                          prev.rowResPath === row.resPath &&
                                          prev.fieldKey === item.key
                                            ? null
                                            : prev
                                        )
                                      }
                                      onSelectCell={() => selectCell(row, item)}
                                      onRequestEdit={(mode) =>
                                        requestEditCell(
                                          row,
                                          item,
                                          mode ?? "edit"
                                        )
                                      }
                                      onEditComplete={(action) =>
                                        handleCellEditComplete(row, item, action)
                                      }
                                      onCommitKey={(nextKey) =>
                                        handleDictEntryCommitKey(
                                          row,
                                          item,
                                          nextKey
                                        )
                                      }
                                      onCommitKeyWithDraft={(updater) =>
                                        handleDictEntryCommitKeyWithDraft(
                                          row,
                                          item,
                                          updater
                                        )
                                      }
                                      onCommitValue={(updater) =>
                                        handleDictEntryCommitValue(
                                          row,
                                          item,
                                          updater
                                        )
                                      }
                                      onAppendEntry={() =>
                                        handleAppendDictEntryCell(row, item)
                                      }
                                      onOpenEntryDrawer={() => {
                                        selectCell(row, item, {
                                          preserveDrawer: true,
                                        });
                                        onOpenSubResourceDrawer(
                                          row.resPath,
                                          item.parentDictField!.name,
                                          item.dictEntryIndex
                                        );
                                      }}
                                      localization={localization}
                                    />
                                  ) : (
                                  <CellEditor
                                    projectRoot={projectRoot}
                                    field={item.field}
                                    value={cellVal}
                                    doc={cellDoc}
                                    index={index}
                                    localization={localization}
                                    columnSamplePaths={
                                      columnSamplePathsByField[item.field.name]
                                    }
                                    dictKeySuggestions={
                                      !item.parentSubField
                                        ? dictKeySuggestionsByField[
                                            item.field.name
                                          ]
                                        : undefined
                                    }
                                    compact
                                    rowDensity={displaySettings.rowDensity}
                                    gridManaged
                                    readOnly={isLocked || isNonInstNull}
                                    blankVirtual={isBlank}
                                    blankReadOnlyTooltip={
                                      isNonInstNull
                                        ? t("grid.hint.abstractSub")
                                        : undefined
                                    }
                                    onBlankReadOnlyAttempt={
                                      isNonInstNull
                                        ? notifyAbstractSubGuidance
                                        : undefined
                                    }
                                    suppressSubResourceDrawerOnCreate={Boolean(
                                      item.parentSubField
                                    )}
                                    isSelected={isSingleSelected}
                                    isEditing={isCellEditing}
                                    editRequest={cellEditReq}
                                    multilineExpanded={isRowExpanded}
                                    onSelectCell={() => selectCell(row, item)}
                                    onRequestEdit={(mode, initialDraft) =>
                                      requestEditCell(
                                        row,
                                        item,
                                        mode ?? "edit",
                                        initialDraft
                                      )
                                    }
                                    onEditComplete={(action) =>
                                      handleCellEditComplete(row, item, action)
                                    }
                                    onChange={(updater) =>
                                      handleCellChange(
                                        row,
                                        item,
                                        updater,
                                        multilineMergeKey
                                          ? { historyMergeKey: multilineMergeKey }
                                          : undefined
                                      )
                                    }
                                    onRevertEdit={
                                      multilineMergeKey
                                        ? () =>
                                            onFinishCoalescedEdit?.(
                                              multilineMergeKey,
                                              "revert"
                                            )
                                        : undefined
                                    }
                                    onCommitEditSession={
                                      multilineMergeKey
                                        ? (unchanged) => {
                                            if (unchanged) {
                                              onFinishCoalescedEdit?.(
                                                multilineMergeKey,
                                                "discard_noop"
                                              );
                                            }
                                          }
                                        : undefined
                                    }
                                    onMutateDoc={(mutator) =>
                                      handleMutateRowDoc(row, item, mutator)
                                    }
                                    onOpenSubResourceDrawer={
                                      item.parentSubField
                                        ? undefined
                                        : () =>
                                            onOpenSubResourceDrawer(
                                              row.resPath,
                                              dirtyKey
                                            )
                                    }
                                  />
                                  )}
                                </div>
                                {isCellImeComposing && imePreview && (
                                  <div
                                    aria-hidden="true"
                                    className={`pointer-events-none absolute inset-[2px] z-[5] flex ${
                                      isRowExpanded
                                        ? "items-start py-1.5"
                                        : "items-center"
                                    } px-1.5 rounded bg-[#2a2a2f] border border-[#5c85d6]/80 ${fontCls} text-left text-[#e4e4e7] truncate`}
                                  >
                                    <span className="underline decoration-[#7ea1e8] underline-offset-2 truncate">
                                      {imePreview.text}
                                    </span>
                                  </div>
                                )}
                                {renderCellOverlays(
                                  fieldIdx,
                                  rowIdx,
                                  isCellInSelection,
                                  isSingleSelected,
                                  isFocusCell,
                                  isCellEditing || isCellImeComposing,
                                  isCellInCopiedSource
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}

                  {/* Bottom "+ 新增一项" / "+ 新增一行" virtual slot adder row for expanded flattened Array[T] or Dictionary[K, V] */}
                  {!group.collapsed &&
                    (group.parentArrayField ||
                      (group.parentDictField &&
                        (group.dictMaxKeyCount == null ||
                          (group.dictDisplayLength ?? group.items.length) <
                            group.dictMaxKeyCount))) && (
                    <tr
                      key={`arr_add_${group.groupKey}`}
                      className="bg-[#19191d] hover:bg-[#1e1e23] transition-colors"
                    >
                      <td
                        style={{
                          width: propColWidth,
                          minWidth: propColWidth,
                          maxWidth: propColWidth,
                        }}
                        className={`sticky left-0 z-10 bg-[#1c1c20] border-b border-b-[#27272d] px-3 py-1 text-left select-none ${frozenRightEdgeCls}`}
                      >
                        <button
                          type="button"
                          data-no-cell-select="true"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (group.parentArrayField) {
                              addVirtualArraySlot(
                                group.parentArrayField,
                                group.arrayDisplayLength ?? group.items.length
                              );
                            } else if (group.parentDictField) {
                              addVirtualArraySlot(
                                group.parentDictField,
                                group.dictDisplayLength ?? group.items.length,
                                group.dictMaxKeyCount
                              );
                            }
                          }}
                          className="inline-flex items-center gap-1.5 pl-3 pr-2 py-0.5 rounded text-[0.9em] text-[#8a8a96] hover:text-[#e4e4e7] hover:bg-[#2a2a32] transition-colors cursor-pointer"
                        >
                          <Plus className="w-3 h-3 text-[#7ea1e8] shrink-0" />
                          <span>
                            {group.parentDictField
                              ? t("grid.action.addEntry")
                              : t("grid.action.addItem")}
                          </span>
                        </button>
                      </td>
                      {group.parentDictField && rows.length > 0 ? (
                        rows.map((row, rowIdx) => {
                          const colKey = `__file__:${row.resPath}`;
                          const colW = columnWidths[colKey] ?? defaultFileColW;
                          const dictField = group.parentDictField!;
                          const displayLength =
                            group.dictDisplayLength ?? group.items.length;
                          const entries = getEffectiveDictEntries(
                            row.doc,
                            dictField
                          );
                          const isFull = entries.length === displayLength;
                          const isLocatedCol =
                            locatedFile?.resPath === row.resPath;
                          const isDraggingCol =
                            fileReorder.draggingIdx === rowIdx;
                          return (
                            <td
                              key={`arr_add_cell_${group.groupKey}_${row.resPath}`}
                              style={{
                                width: colW,
                                minWidth: colW,
                                maxWidth: colW,
                              }}
                              className={`group/cell border-b border-b-[#27272d] border-r border-r-[#27272d] bg-[#18181b] px-1.5 py-1 text-center align-middle ${
                                !isDraggingCol && isLocatedCol
                                  ? "ts-locate-col-cell"
                                  : ""
                              }`}
                            >
                              {isFull && (
                                <div className="w-full flex items-center justify-center">
                                  <FlattenedDictAppendButton
                                    parentDictField={dictField}
                                    entries={entries}
                                    doc={row.doc}
                                    index={index}
                                    tooltip={t("dict.newEntry")}
                                    onAppendEntry={() =>
                                      appendDictEntryForRow(row, dictField)
                                    }
                                  />
                                </div>
                              )}
                            </td>
                          );
                        })
                      ) : (
                        <td
                          colSpan={Math.max(rows.length, 1)}
                          className="border-b border-b-[#27272d] border-r border-r-[#27272d] bg-[#18181b]"
                        />
                      )}
                    </tr>
                  )}
                </React.Fragment>
                );
              })
            )}
          </tbody>
        </table>

        {contextMenuPortals}
        </div>
        {stickyHeaderBottomShadow}
        {imeProxyInput}
      </div>
    );
  }

  // =========================================================================
  // VIEW 2: CLASSIC — .tres Files as Rows, Fields as Columns
  // =========================================================================
  const frozenWidth = columnWidths["__frozen__"] ?? 210;
  const visibleColumns: (
    | { kind: "col"; item: FieldItem; group: FieldGroup }
    | {
        kind: "header_meta";
        groupIdx: number;
        group: FieldGroup;
        headerItem: FieldItem;
      }
    | {
        kind: "array_add";
        groupIdx: number;
        group: FieldGroup;
        slotKind: "array" | "dict_entry";
        parentField: GdFieldDef;
      }
    | {
        kind: "collapsed";
        groupIdx: number;
        groupKey: string;
        label: string;
        count: number;
        parentSubField?: GdFieldDef;
        parentArrayField?: GdFieldDef;
        parentDictField?: GdFieldDef;
      }
  )[] = [];
  for (let gIdx = 0; gIdx < fieldGroups.length; gIdx++) {
    const g = fieldGroups[gIdx];
    if (g.collapsed) {
      visibleColumns.push({
        kind: "collapsed",
        groupIdx: gIdx,
        groupKey: g.groupKey,
        label: g.label,
        count: g.items.length,
        parentSubField: g.parentSubField,
        parentArrayField: g.parentArrayField,
        parentDictField: g.parentDictField,
      });
    } else {
      if (
        (g.parentSubField || g.parentArrayField || g.parentDictField) &&
        g.headerItem
      ) {
        visibleColumns.push({
          kind: "header_meta",
          groupIdx: gIdx,
          group: g,
          headerItem: g.headerItem,
        });
      }
      for (const it of g.items) {
        visibleColumns.push({ kind: "col", item: it, group: g });
      }
      if (g.parentArrayField) {
        visibleColumns.push({
          kind: "array_add",
          groupIdx: gIdx,
          group: g,
          slotKind: "array",
          parentField: g.parentArrayField,
        });
      } else if (
        g.parentDictField &&
        (g.dictMaxKeyCount == null ||
          (g.dictDisplayLength ?? g.items.length) < g.dictMaxKeyCount)
      ) {
        visibleColumns.push({
          kind: "array_add",
          groupIdx: gIdx,
          group: g,
          slotKind: "dict_entry",
          parentField: g.parentDictField,
        });
      }
    }
  }

  const classicColWidths = visibleColumns.map((entry) =>
    entry.kind === "collapsed"
      ? 64
      : entry.kind === "array_add"
      ? 40
      : entry.kind === "header_meta"
      ? columnWidths[`__sub_meta__:${entry.headerItem.field.name}`] ?? 156
      : columnWidths[entry.item.key] ?? entry.item.defaultWidth
  );
  const classicTotalWidth =
    frozenWidth + classicColWidths.reduce((sum, w) => sum + w, 0);

  return (
    <div className="relative isolate flex-1 min-w-0 h-full overflow-hidden flex flex-col bg-[#18181b]">
      <div
        ref={scrollContainerRef}
        data-grid-scroll
        onScroll={handleGridScroll}
        onMouseDownCapture={handleGridMouseDownCapture}
        onMouseDown={handleMiddleDragStart}
        onClickCapture={handleGridClickCapture}
        onDoubleClickCapture={handleGridDoubleClickCapture}
        onClick={handleBlankAreaClick}
        className="flex-1 min-w-0 h-full overflow-auto relative bg-[#18181b]"
      >
      <table
        style={
          visibleColumns.length > 0 ? { width: classicTotalWidth } : undefined
        }
        className={`border-separate border-spacing-0 table-fixed ${
          visibleColumns.length === 0 ? "w-full" : ""
        } ${fontCls}`}
      >
        <colgroup>
          <col style={{ width: frozenWidth }} />
          {visibleColumns.length === 0 ? (
            <col />
          ) : (
            visibleColumns.map((entry, idx) => (
              <col
                key={
                  entry.kind === "collapsed"
                    ? `colgroup_collapsed_${entry.groupKey}`
                    : entry.kind === "header_meta"
                    ? `colgroup_submeta_${entry.group.groupKey}`
                    : entry.kind === "array_add"
                    ? `colgroup_arradd_${entry.group.groupKey}`
                    : `colgroup_${entry.item.key}`
                }
                style={{ width: classicColWidths[idx] }}
              />
            ))
          )}
        </colgroup>
        <thead ref={theadRef} className="sticky top-0 z-20 select-none">
          <tr className="bg-[#222226]">
            <th
              rowSpan={2}
              style={{
                width: frozenWidth,
                minWidth: frozenWidth,
                maxWidth: frozenWidth,
              }}
              className={`sticky top-0 left-0 z-30 bg-[#242428] px-3 py-1.5 text-left align-bottom ${frozenCornerEdgeCls}`}
            >
              <div className={`${fontCls} font-semibold leading-snug text-[#e4e4e7]`}>
                {t("grid.header.resources")}
              </div>
              <div className="text-[0.83em] text-[#71717a] mt-0.5 tabular-nums font-normal">
                {tPlural(rows.length, "sidebar.rowCountOne", "sidebar.rowCount")}
              </div>
              <div
                data-no-drag
                onPointerDown={(e) => e.stopPropagation()}
                onMouseDown={(e) => startResize("__frozen__", frozenWidth, e)}
                className="absolute top-0 right-0 w-1.5 h-full cursor-col-resize hover:bg-[#5c85d6]/60 transition-colors"
              />
            </th>

            {fieldGroups.length === 0 ? (
              <th
                rowSpan={2}
                className={`relative bg-[#242428] px-4 py-1.5 text-left ${fontCls} font-normal text-[#71717a] ${frozenBottomEdgeCls}`}
              >
                {parsedFieldSearch.isActive
                  ? t(
                      parsedFieldSearch.mode === "group"
                        ? "grid.header.noMatchingGroup"
                        : "grid.header.noMatchingField",
                      { query: parsedFieldSearch.displayTerm }
                    )
                  : t("grid.header.noFields")}
              </th>
            ) : (
              fieldGroups.map((g, groupIdx) => {
              if (!g.label) {
                return (
                  <th
                    key={g.groupKey}
                    colSpan={g.items.length}
                    className="border-r border-r-[#303036] border-b border-b-[#303036] px-2 py-1 text-left bg-[#222226]"
                  />
                );
              }
              const customGroupName = getGroupCustomName(g.label);
              const isCollapsedGroupDirty =
                g.collapsed && collapsedGroupDirtyByIndex[groupIdx] !== null;
              const flattenedParent =
                g.parentSubField ?? g.parentArrayField ?? g.parentDictField;
              const canAddDictRow =
                Boolean(g.parentDictField) &&
                (g.dictMaxKeyCount == null ||
                  (g.dictDisplayLength ?? g.items.length) < g.dictMaxKeyCount);
              const expandedColSpan =
                g.items.length +
                (flattenedParent ? 1 : 0) +
                (g.parentArrayField || canAddDictRow ? 1 : 0);
              return (
              <th
                key={g.groupKey}
                colSpan={g.collapsed ? 1 : expandedColSpan}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setGroupContextMenu({
                    x: e.clientX,
                    y: e.clientY,
                    rawGroupName: g.label,
                    currentCustomName: customGroupName,
                  });
                }}
                className={`border-r border-r-[#303036] border-b border-b-[#303036] px-2 py-1 text-left transition-colors ${
                  isCollapsedGroupDirty
                    ? "bg-[#292621] hover:bg-[#2f2b25] shadow-[inset_2px_0_0_#d99b43]"
                    : "bg-[#222226] hover:bg-[#28282e]"
                }`}
              >
                <div className="flex items-center justify-between gap-1 w-full min-w-0">
                  <button
                    type="button"
                    data-tooltip={
                      customGroupName ||
                      (flattenedParent && getAlias(flattenedParent)) ||
                      (flattenedParent && g.label.includes(" › "))
                        ? g.label
                        : undefined
                    }
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleGroup(g.groupKey);
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      beginEditGroupName(g.label);
                    }}
                    className={`flex items-center gap-1.5 ${fontCls} font-semibold leading-snug text-[#c8c8d2] min-w-0 flex-1 text-left overflow-hidden`}
                  >
                    {g.collapsed ? (
                      <ChevronRight className="w-[1.1em] h-[1.1em] shrink-0 text-[#8a8a96]" />
                    ) : (
                      <ChevronDown className="w-[1.1em] h-[1.1em] shrink-0 text-[#8a8a96]" />
                    )}
                    <span className="inline-flex items-center gap-1.5 min-w-0 overflow-hidden">
                      {renderGroupTitleText(
                        g.label,
                        customGroupName,
                        false,
                        g.parentSubField,
                        g.parentArrayField,
                        g.parentDictField
                      )}
                    </span>
                    <span className="text-[0.85em] font-mono font-normal tabular-nums text-[#787886] ml-0.5 shrink-0">
                      ({g.items.length})
                    </span>
                  </button>
                  {flattenedParent && (
                    <button
                      type="button"
                      data-tooltip={
                        g.parentArrayField || g.parentDictField
                          ? t("grid.action.collapseFlattened")
                          : t("grid.action.collapseFlattenedSub")
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        collapseFlattenedField(flattenedParent.name);
                      }}
                      onDoubleClick={(e) => e.stopPropagation()}
                      className="p-0.5 rounded text-[#7ea1e8] hover:text-[#e4e4e7] hover:bg-[#2c2c34] shrink-0"
                    >
                      <Columns3 className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </th>
              );
            }))}
          </tr>

          <tr className="bg-[#242428]">
            {visibleColumns.map((entry) => {
              if (entry.kind === "collapsed") {
                const isCollapsedGroupDirty =
                  collapsedGroupDirtyByIndex[entry.groupIdx] !== null;
                return (
                  <th
                    key={`col_collapsed_${entry.groupKey}`}
                    style={{ width: 64, minWidth: 64, maxWidth: 64 }}
                    className={`relative border-r border-r-[#303036] px-2 py-1 text-left text-[0.85em] text-[#71717a] ${
                      isCollapsedGroupDirty
                        ? "bg-[#26231e] shadow-[inset_2px_0_0_#d99b43]"
                        : "bg-[#202024]"
                    } ${frozenBottomEdgeCls}`}
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleGroup(entry.groupKey);
                      }}
                      className="hover:text-[#e4e4e7] whitespace-nowrap"
                    >
                      {tPlural(
                        entry.count,
                        "grid.header.collapsedColsOne",
                        "grid.header.collapsedCols"
                      )}
                    </button>
                  </th>
                );
              }
              if (entry.kind === "header_meta") {
                const parentField = entry.headerItem.field;
                const metaColKey = `__sub_meta__:${parentField.name}`;
                const metaW = columnWidths[metaColKey] ?? 156;
                return (
                  <th
                    key={`col_submeta_${entry.group.groupKey}`}
                    style={{ width: metaW, minWidth: metaW, maxWidth: metaW }}
                    className={`relative bg-[#222226] border-r border-r-[#303036] px-2.5 py-1.5 text-left font-medium text-[#9a9aa6] align-middle ${frozenBottomEdgeCls}`}
                  >
                    <span className="truncate block text-[0.9em]">
                      {entry.group.parentDictField
                        ? t("grid.header.dictSummary")
                        : entry.group.parentArrayField
                        ? t("grid.header.arraySummary")
                        : t("grid.header.refSource")}
                    </span>
                    <div
                      data-no-drag
                      onPointerDown={(e) => e.stopPropagation()}
                      onMouseDown={(e) => startResize(metaColKey, metaW, e)}
                      className="absolute top-0 right-0 w-1.5 h-full cursor-col-resize hover:bg-[#5c85d6]/60 transition-colors"
                    />
                  </th>
                );
              }
              if (entry.kind === "array_add") {
                const isDictAdd = entry.slotKind === "dict_entry";
                return (
                  <th
                    key={`col_arradd_${entry.group.groupKey}`}
                    style={{ width: 40, minWidth: 40, maxWidth: 40 }}
                    className={`relative bg-[#222226] border-r border-r-[#303036] px-1 py-1 text-center align-middle ${frozenBottomEdgeCls}`}
                  >
                    <button
                      type="button"
                      data-no-cell-select="true"
                      data-tooltip={
                        isDictAdd
                          ? t("grid.action.addEntryTooltip")
                          : t("grid.action.addItemTooltip")
                      }
                      aria-label={
                        isDictAdd
                          ? t("grid.action.addEntry")
                          : t("grid.action.addItem")
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        addVirtualArraySlot(
                          entry.parentField,
                          (isDictAdd
                            ? entry.group.dictDisplayLength
                            : entry.group.arrayDisplayLength) ??
                            entry.group.items.length,
                          isDictAdd ? entry.group.dictMaxKeyCount : undefined
                        );
                      }}
                      className="inline-flex items-center justify-center w-6 h-6 rounded text-[#7ea1e8] hover:text-[#f4f4f5] hover:bg-[#2c2c34] transition-colors cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </th>
                );
              }
              const item = entry.item;
              const colGroup = entry.group;
              const width = columnWidths[item.key] ?? item.defaultWidth;
              const canFlatten =
                !item.parentSubField &&
                !item.parentArrayField &&
                !item.parentDictField &&
                isFieldFlattenable(item.field, index);
              const isArrayElemCol = Boolean(item.parentArrayField);
              const isDictElemCol = Boolean(item.parentDictField);
              const isDictEntryCol = Boolean(
                item.parentDictField && item.dictEntryIndex !== undefined
              );
              const isPureEmptyArrayCol = Boolean(
                isArrayElemCol &&
                  item.arrayIndex !== undefined &&
                  item.arrayIndex >= (colGroup.arrayMaxDataLength ?? 0)
              );
              const isPureEmptyDictEntryCol = Boolean(
                isDictEntryCol &&
                  item.dictEntryIndex !== undefined &&
                  item.dictEntryIndex >= (colGroup.dictMaxDataLength ?? 0)
              );
              const alias =
                isArrayElemCol || isDictElemCol ? "" : getAlias(item.field);

              return (
                <th
                  key={item.key}
                  style={{ width, minWidth: width, maxWidth: width }}
                  {...(isArrayElemCol || isDictElemCol
                    ? {}
                    : fieldTooltipAttrs(item.field))}
                  onDoubleClick={(e) => {
                    if (isArrayElemCol || isDictElemCol) return;
                    e.stopPropagation();
                    beginEditAlias(item);
                  }}
                  onContextMenu={(e) => {
                    if (
                      isPureEmptyDictEntryCol &&
                      item.parentDictField &&
                      item.dictEntryIndex !== undefined
                    ) {
                      e.preventDefault();
                      e.stopPropagation();
                      setContextMenu(null);
                      setFieldContextMenu(null);
                      setGroupContextMenu(null);
                      setCellContextMenu(null);
                      setArrayRowContextMenu({
                        x: e.clientX,
                        y: e.clientY,
                        slotKind: "dict_entry",
                        parentField: item.parentDictField,
                        slotIndex: item.dictEntryIndex,
                        isPureEmptyTrailing: true,
                        currentDisplayLength:
                          colGroup.dictDisplayLength ?? colGroup.items.length,
                        currentMaxDataLength: colGroup.dictMaxDataLength ?? 0,
                      });
                      return;
                    }
                    if (isDictElemCol) return;
                    if (
                      isArrayElemCol &&
                      item.parentArrayField &&
                      item.arrayIndex !== undefined
                    ) {
                      e.preventDefault();
                      e.stopPropagation();
                      setContextMenu(null);
                      setFieldContextMenu(null);
                      setGroupContextMenu(null);
                      setCellContextMenu(null);
                      setArrayRowContextMenu({
                        x: e.clientX,
                        y: e.clientY,
                        slotKind: "array",
                        parentField: item.parentArrayField,
                        slotIndex: item.arrayIndex,
                        isPureEmptyTrailing: isPureEmptyArrayCol,
                        currentDisplayLength:
                          colGroup.arrayDisplayLength ?? colGroup.items.length,
                        currentMaxDataLength: colGroup.arrayMaxDataLength ?? 0,
                      });
                      return;
                    }
                    e.preventDefault();
                    e.stopPropagation();
                    setArrayRowContextMenu(null);
                    setFieldContextMenu({
                      x: e.clientX,
                      y: e.clientY,
                      field: item.field,
                      currentAlias: alias,
                    });
                  }}
                  className={`group/colhdr relative bg-[#242428] border-r border-r-[#303036] px-2.5 py-1.5 text-left font-medium text-[#d4d4d8] align-middle ${frozenBottomEdgeCls}`}
                >
                  {renderFieldLabelSingleLine(
                    item,
                    canFlatten,
                    isPureEmptyArrayCol && item.parentArrayField
                      ? () =>
                          removeVirtualArraySlot(
                            item.parentArrayField!,
                            colGroup.arrayDisplayLength ??
                              colGroup.items.length,
                            colGroup.arrayMaxDataLength ?? 0
                          )
                      : isPureEmptyDictEntryCol && item.parentDictField
                      ? () =>
                          removeVirtualArraySlot(
                            item.parentDictField!,
                            colGroup.dictDisplayLength ??
                              colGroup.items.length,
                            colGroup.dictMaxDataLength ?? 0
                          )
                      : undefined
                  )}
                  <div
                    data-no-drag
                    onPointerDown={(e) => e.stopPropagation()}
                    onMouseDown={(e) => startResize(item.key, width, e)}
                    className="absolute top-0 right-0 w-1.5 h-full cursor-col-resize hover:bg-[#5c85d6]/60 transition-colors"
                  />
                </th>
              );
            })}
          </tr>
        </thead>

        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td
                colSpan={Math.max(visibleColumns.length, 1) + 1}
                className="py-16 px-4 text-center text-[#71717a] text-xs"
              >
                {fileSearchQuery.trim() ? (
                  <>
                    {t("grid.empty.noMatchingFilesBefore")}
                    <span className="font-mono text-[#d4d4d8]">
                      {fileSearchQuery.trim()}
                    </span>
                    {t("grid.empty.noMatchingFilesAfter")}
                  </>
                ) : (
                  <>
                    {t("grid.empty.noTresForClassBefore")}{" "}
                    <span className="font-mono text-[#d4d4d8]">
                      {baseClass.className}
                    </span>{" "}
                    {t("grid.empty.noTresForClassAfter")}
                  </>
                )}
              </td>
            </tr>
          ) : visibleColumns.length === 0 ? (
            <tr>
              <td
                colSpan={2}
                className="py-16 px-4 text-center text-[#71717a] text-xs"
              >
                {parsedFieldSearch.isActive ? (
                  parsedFieldSearch.mode === "group" ? (
                    <>
                      {t("grid.empty.noMatchingGroupBefore")}
                      <span className="font-mono text-[#d4d4d8]">
                        {parsedFieldSearch.displayTerm}
                      </span>
                      {t("grid.empty.noMatchingGroupAfter")}
                    </>
                  ) : (
                    <>
                      {t("grid.empty.noMatchingFieldBefore")}
                      <span className="font-mono text-[#d4d4d8]">
                        {parsedFieldSearch.displayTerm}
                      </span>
                      {t("grid.empty.noMatchingFieldAfter")}
                    </>
                  )
                ) : (
                  t("grid.empty.noDisplayableFields")
                )}
              </td>
            </tr>
          ) : (
            rows.map((row, rowIdx) => {
              const rowClass = resolveRootResourceClass(row.doc, index);
              const { stem, ext } = splitFileNameExt(row.fileName);
              const subDir = row.relToDir.includes("/")
                ? row.relToDir.slice(0, row.relToDir.lastIndexOf("/"))
                : "";
              const isSubclassRow =
                rowClass && rowClass.className !== baseClass.className;
              const isDraggingRow = fileReorder.draggingIdx === rowIdx;
              const isDropBefore =
                fileReorder.draggingIdx !== null &&
                fileReorder.overIdx === rowIdx &&
                fileReorder.draggingIdx > rowIdx;
              const isDropAfter =
                fileReorder.draggingIdx !== null &&
                fileReorder.overIdx === rowIdx &&
                fileReorder.draggingIdx < rowIdx;
              const rowDropIndicatorCls = isDropBefore
                ? "shadow-[inset_0_2px_0_#5c85d6]"
                : isDropAfter
                ? "shadow-[inset_0_-2px_0_#5c85d6]"
                : "";
              const isLocatedRow = locatedFile?.resPath === row.resPath;
              const hasExpandedMultilineInRow = visibleColumns.some((entry) => {
                if (entry.kind !== "col") return false;
                const it = entry.item;
                if (!isMultilineStringField(it.field)) return false;
                if (isMultilineFieldExpanded(it.key)) return true;
                if (
                  editingCell?.rowResPath === row.resPath &&
                  editingCell?.fieldKey === it.key &&
                  (editingCell.mode === "edit" || editingCell.mode === "replace")
                ) {
                  return true;
                }
                if (
                  holdExpandedTarget?.rowResPath === row.resPath &&
                  holdExpandedTarget?.fieldKey === it.key
                ) {
                  return true;
                }
                return false;
              });

              return (
                <tr
                  key={row.resPath}
                  ref={(el) => {
                    fileReorder.setItemRef(rowIdx)(el);
                    if (el) {
                      fileHeaderRefs.current.set(row.resPath, el);
                    } else {
                      fileHeaderRefs.current.delete(row.resPath);
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setContextMenu({ x: e.clientX, y: e.clientY, row });
                  }}
                  className={`hover:bg-[#1e1e23] transition-colors group ${
                    isDraggingRow ? "opacity-55" : ""
                  }`}
                >
                  <td
                    style={{
                      width: frozenWidth,
                      minWidth: frozenWidth,
                      maxWidth: frozenWidth,
                    }}
                    data-tooltip={
                      rows.length > 1
                        ? `${row.resPath}\n${t("grid.hint.dragVertical")}`
                        : row.resPath
                    }
                    onPointerDown={(e) => fileReorder.startDrag(rowIdx, e)}
                    className={`sticky left-0 z-10 border-b border-b-[#27272d] px-3 ${
                      hasExpandedMultilineInRow
                        ? "pt-[9px] pb-1.5 align-top"
                        : `${densityPad.labelPy} align-middle`
                    } select-none touch-none ${
                      rows.length > 1
                        ? "cursor-grab active:cursor-grabbing"
                        : ""
                    } ${
                      isDraggingRow
                        ? "bg-[#2c3142]"
                        : "bg-[#1c1c20] group-hover:bg-[#212126]"
                    } ${
                      !isDraggingRow && isLocatedRow
                        ? "ts-locate-header-row"
                        : ""
                    } ${frozenRightEdgeCls}`}
                  >
                    {isDropBefore && (
                      <div className="pointer-events-none absolute top-0 left-0 right-0 h-[2px] bg-[#5c85d6] z-20" />
                    )}
                    {isDropAfter && (
                      <div className="pointer-events-none absolute bottom-0 left-0 right-0 h-[2px] bg-[#5c85d6] z-20" />
                    )}
                    <div className="flex items-center gap-1.5 min-w-0 leading-snug">
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                          row.isNew
                            ? "bg-[#6ba587]"
                            : row.isDirty
                            ? "bg-[#d99b43]"
                            : "bg-transparent"
                        }`}
                      />
                      <span className="font-medium text-[#e4e4e7] truncate">
                        {stem}
                        {ext && (
                          <span className="text-[#63636e] font-normal">
                            {ext}
                          </span>
                        )}
                      </span>
                      {isSubclassRow && (
                        <span className="text-[0.83em] font-mono px-1 rounded bg-[#2d2d35] text-[#a1a1aa] border border-[#3a3a44] shrink-0">
                          {rowClass.className}
                        </span>
                      )}
                    </div>
                    {subDir && (
                      <div className="text-[0.83em] text-[#71717a] truncate flex items-center gap-1 mt-0.5 pl-3">
                        <Folder className="w-[0.95em] h-[0.95em] shrink-0" />
                        <span className="truncate">{subDir}</span>
                      </div>
                    )}
                  </td>

                  {visibleColumns.map((entry) => {
                    if (entry.kind === "collapsed") {
                      const isRowCollapsedGroupDirty =
                        collapsedGroupDirtyByIndex[entry.groupIdx]?.has(
                          row.resPath
                        ) ?? false;
                      const collapsedExtInfo = entry.parentSubField
                        ? getFlattenedExtInfo(row, entry.parentSubField)
                        : null;
                      return (
                        <td
                          key={`cell_col_${row.resPath}_${entry.groupKey}`}
                          style={{ width: 64, minWidth: 64, maxWidth: 64 }}
                          data-tooltip={collapsedExtInfo?.resPath || undefined}
                          className={`relative border-r border-r-[#27272d] border-b border-b-[#27272d] text-left px-2 text-[#52525b] select-none ${
                            isRowCollapsedGroupDirty
                              ? "bg-[#26231e]"
                              : "bg-[#1a1a1e]"
                          } ${
                            rowDropIndicatorCls ||
                            (isRowCollapsedGroupDirty
                              ? "shadow-[inset_2px_0_0_#d99b43]"
                              : "")
                          } ${
                            !isDraggingRow && isLocatedRow
                              ? "ts-locate-row-cell"
                              : ""
                          }`}
                        >
                          ···
                        </td>
                      );
                    }
                    if (entry.kind === "header_meta") {
                      const headerItem = entry.headerItem;
                      const metaColKey = `__sub_meta__:${headerItem.field.name}`;
                      const metaW = columnWidths[metaColKey] ?? 156;
                      const isHeaderDirty = isFlattenedSubResourceHeaderDirty(
                        row.dirtyFields,
                        headerItem.field.name
                      );
                      const hdrCellKey = cellKeyOf(row.resPath, headerItem.key);
                      const hdrFieldIdx =
                        visibleFieldIndexMap.get(headerItem.key) ?? 0;
                      const isFocusCell =
                        selectedCell?.rowResPath === row.resPath &&
                        selectedCell?.fieldKey === headerItem.key;
                      const isCellInSelection =
                        selectedCellKeys.has(hdrCellKey) || isFocusCell;
                      const isSingleSelected =
                        isFocusCell && selectedCellKeys.size <= 1;
                      const cellEditReq =
                        editingCell?.rowResPath === row.resPath &&
                        editingCell?.fieldKey === headerItem.key
                          ? editingCell
                          : null;
                      const isCellInCopiedSource =
                        copiedSource?.keys.has(hdrCellKey) ?? false;

                      return (
                        <td
                          key={`cell_submeta_${row.resPath}_${entry.group.groupKey}`}
                          ref={setCellRef(hdrCellKey)}
                          data-cell-key={hdrCellKey}
                          data-cell-selected={
                            isCellInSelection ? "true" : undefined
                          }
                          style={{
                            width: metaW,
                            minWidth: metaW,
                            maxWidth: metaW,
                          }}
                          onMouseDownCapture={(e) =>
                            handleCellMouseDownCapture(e, row, headerItem)
                          }
                          onClick={(e) => handleCellClick(e, row, headerItem)}
                          onDoubleClick={(e) =>
                            handleCellDoubleClick(e, row, headerItem)
                          }
                          onContextMenu={(e) =>
                            handleCellContextMenu(e, row, headerItem)
                          }
                          className={`group/cell relative border-r border-r-[#27272d] border-b border-b-[#27272d] px-2 ${densityPad.cellPy} text-left align-middle transition-colors ${
                            isSingleSelected
                              ? `z-[2] outline outline-[1.5px] -outline-offset-[1.5px] outline-[#5c85d6] ${
                                  isHeaderDirty ? "bg-[#292623]" : "bg-[#212531]"
                                }`
                              : isHeaderDirty
                              ? "bg-[#292621]"
                              : "bg-[#1e1e22]"
                          } ${
                            rowDropIndicatorCls ||
                            (isHeaderDirty
                              ? "shadow-[inset_2px_0_0_#d99b43]"
                              : "")
                          } ${
                            !isDraggingRow && isLocatedRow
                              ? "ts-locate-row-cell"
                              : ""
                          }`}
                        >
                          {renderFlattenedHeaderCellContent(
                            row,
                            entry.group,
                            headerItem,
                            isSingleSelected,
                            cellEditReq
                          )}
                          {renderCellOverlays(
                            rowIdx,
                            hdrFieldIdx,
                            isCellInSelection,
                            isSingleSelected,
                            isFocusCell,
                            false,
                            isCellInCopiedSource
                          )}
                        </td>
                      );
                    }
                    if (entry.kind === "array_add") {
                      const isDictAdd = entry.slotKind === "dict_entry";
                      const dictEntries = isDictAdd
                        ? getEffectiveDictEntries(row.doc, entry.parentField)
                        : null;
                      const dictDisplayLen =
                        entry.group.dictDisplayLength ??
                        entry.group.items.length;
                      const showDictQuickAppend =
                        isDictAdd &&
                        dictEntries !== null &&
                        dictEntries.length === dictDisplayLen;
                      return (
                        <td
                          key={`cell_arradd_${row.resPath}_${entry.group.groupKey}`}
                          style={{ width: 40, minWidth: 40, maxWidth: 40 }}
                          className={`group/cell relative border-r border-r-[#27272d] border-b border-b-[#27272d] bg-[#19191d] px-1 text-center align-middle ${rowDropIndicatorCls} ${
                            !isDraggingRow && isLocatedRow
                              ? "ts-locate-row-cell"
                              : ""
                          }`}
                        >
                          {showDictQuickAppend && dictEntries && (
                            <div className="w-full flex items-center justify-center">
                              <FlattenedDictAppendButton
                                parentDictField={entry.parentField}
                                entries={dictEntries}
                                doc={row.doc}
                                index={index}
                                tooltip={t("dict.newEntry")}
                                onAppendEntry={() =>
                                  appendDictEntryForRow(row, entry.parentField)
                                }
                              />
                            </div>
                          )}
                        </td>
                      );
                    }
                    const item = entry.item;
                    const width = columnWidths[item.key] ?? item.defaultWidth;
                    const dirtyKey =
                      item.parentSubField?.name ??
                      item.parentArrayField?.name ??
                      item.parentDictField?.name ??
                      item.field.name;
                    const isCellDirty = isFieldItemDirtyForRow(row, item);
                    const isDictEntryColCell = Boolean(
                      item.parentDictField && item.dictEntryIndex !== undefined
                    );
                    const isDrawerActive = isDictEntryColCell
                      ? selectedDrawerCell?.rowResPath === row.resPath &&
                        selectedDrawerCell?.fieldName ===
                          item.parentDictField?.name &&
                        selectedDrawerCell?.dictEntryIndex ===
                          item.dictEntryIndex
                      : !item.parentSubField &&
                        !item.parentArrayField &&
                        !item.parentDictField &&
                        selectedDrawerCell?.rowResPath === row.resPath &&
                        selectedDrawerCell?.fieldName === item.field.name &&
                        selectedDrawerCell?.dictEntryIndex === undefined;
                    const isLocked = isLockedExtSubCell(row, item);
                    const isBlank = isBlankVirtualCell(row, item);
                    const isNonInstNull = isNonInstantiableNullSubCell(
                      row,
                      item
                    );
                    const cellVal = getCellValue(row, item);
                    const cellDoc = getCellDoc(row, item);
                    const cellKey = cellKeyOf(row.resPath, item.key);
                    const fieldIdx = visibleFieldIndexMap.get(item.key) ?? 0;
                    const isFocusCell =
                      selectedCell?.rowResPath === row.resPath &&
                      selectedCell?.fieldKey === item.key;
                    const isCellInSelection =
                      selectedCellKeys.has(cellKey) || isFocusCell;
                    const isSingleSelected =
                      isFocusCell && selectedCellKeys.size <= 1;
                    const isCellEditing =
                      editingCell?.rowResPath === row.resPath &&
                      editingCell?.fieldKey === item.key &&
                      (editingCell.mode === "edit" ||
                        editingCell.mode === "replace");
                    const isCellImeComposing =
                      imePreview?.rowResPath === row.resPath &&
                      imePreview?.fieldKey === item.key;
                    const cellEditReq =
                      editingCell?.rowResPath === row.resPath &&
                      editingCell?.fieldKey === item.key
                        ? editingCell
                        : null;
                    const isCellInCopiedSource =
                      copiedSource?.keys.has(cellKey) ?? false;
                    const isMultilineCol = isMultilineStringField(item.field);
                    const isCellExpanded =
                      isMultilineCol &&
                      (isMultilineFieldExpanded(item.key) ||
                        isCellEditing ||
                        (holdExpandedTarget?.rowResPath === row.resPath &&
                          holdExpandedTarget?.fieldKey === item.key));
                    const multilineMergeKey =
                      isMultilineCol && isCellEditing && cellEditReq
                        ? `multiline:${sheetId}:${cellEditReq.token}`
                        : undefined;

                    return (
                      <td
                        key={cellKey}
                        ref={setCellRef(cellKey)}
                        data-cell-key={cellKey}
                        data-cell-selected={
                          isCellInSelection ? "true" : undefined
                        }
                        style={{ width, minWidth: width, maxWidth: width }}
                        onMouseDownCapture={(e) =>
                          handleCellMouseDownCapture(e, row, item)
                        }
                        onClick={(e) => handleCellClick(e, row, item)}
                        onDoubleClick={(e) =>
                          handleCellDoubleClick(e, row, item)
                        }
                        onContextMenu={(e) =>
                          handleCellContextMenu(e, row, item)
                        }
                        className={`group/cell relative border-r border-r-[#27272d] border-b border-b-[#27272d] px-1.5 ${
                          isCellExpanded
                            ? "py-[4px] align-top"
                            : `${densityPad.cellPy} align-middle`
                        } text-left transition-colors ${
                          isCellEditing || isCellImeComposing
                            ? "z-[3] bg-[#222530] outline outline-2 -outline-offset-2 outline-[#7ea1e8]"
                            : isSingleSelected
                            ? `z-[2] outline outline-[1.5px] -outline-offset-[1.5px] outline-[#5c85d6] ${
                                isCellDirty
                                  ? "bg-[#292623]"
                                  : isLocked
                                  ? "bg-[#1e212b]"
                                  : "bg-[#212531]"
                              }`
                            : isDrawerActive
                            ? "bg-[#252833]"
                            : isCellDirty
                            ? "bg-[#26231e]"
                            : isLocked
                            ? "bg-[#1b1b20]"
                            : "focus-within:bg-[#232329]"
                        } ${
                          rowDropIndicatorCls ||
                          (isDrawerActive
                            ? "shadow-[inset_2px_0_0_#5c85d6]"
                            : isCellDirty
                            ? "shadow-[inset_2px_0_0_#d99b43]"
                            : "")
                        } ${
                          !isDraggingRow && isLocatedRow
                            ? "ts-locate-row-cell"
                            : ""
                        }`}
                      >
                        <div className={isLocked ? "opacity-70" : undefined}>
                          {item.parentDictField &&
                          item.dictEntryIndex !== undefined ? (
                            <FlattenedDictEntryCell
                              projectRoot={projectRoot}
                              parentDictField={item.parentDictField}
                              entries={getEffectiveDictEntries(
                                row.doc,
                                item.parentDictField
                              )}
                              slotIndex={item.dictEntryIndex}
                              doc={row.doc}
                              index={index}
                              keySuggestions={
                                dictKeySuggestionsByField[
                                  item.parentDictField.name
                                ]
                              }
                              rowDensity={displaySettings.rowDensity}
                              isSelected={isSingleSelected}
                              isEditing={isCellEditing}
                              editRequest={cellEditReq}
                              pendingKeyFocusToken={
                                pendingDictKeyFocus?.rowResPath ===
                                  row.resPath &&
                                pendingDictKeyFocus?.fieldKey === item.key
                                  ? pendingDictKeyFocus.token
                                  : 0
                              }
                              onPendingKeyFocusConsumed={() =>
                                setPendingDictKeyFocus((prev) =>
                                  prev &&
                                  prev.rowResPath === row.resPath &&
                                  prev.fieldKey === item.key
                                    ? null
                                    : prev
                                )
                              }
                              onSelectCell={() => selectCell(row, item)}
                              onRequestEdit={(mode) =>
                                requestEditCell(row, item, mode ?? "edit")
                              }
                              onEditComplete={(action) =>
                                handleCellEditComplete(row, item, action)
                              }
                              onCommitKey={(nextKey) =>
                                handleDictEntryCommitKey(row, item, nextKey)
                              }
                              onCommitKeyWithDraft={(updater) =>
                                handleDictEntryCommitKeyWithDraft(
                                  row,
                                  item,
                                  updater
                                )
                              }
                              onCommitValue={(updater) =>
                                handleDictEntryCommitValue(row, item, updater)
                              }
                              onAppendEntry={() =>
                                handleAppendDictEntryCell(row, item)
                              }
                              onOpenEntryDrawer={() => {
                                selectCell(row, item, {
                                  preserveDrawer: true,
                                });
                                onOpenSubResourceDrawer(
                                  row.resPath,
                                  item.parentDictField!.name,
                                  item.dictEntryIndex
                                );
                              }}
                              localization={localization}
                            />
                          ) : (
                          <CellEditor
                            projectRoot={projectRoot}
                            field={item.field}
                            value={cellVal}
                            doc={cellDoc}
                            index={index}
                            localization={localization}
                            columnSamplePaths={
                              columnSamplePathsByField[item.field.name]
                            }
                            dictKeySuggestions={
                              !item.parentSubField
                                ? dictKeySuggestionsByField[item.field.name]
                                : undefined
                            }
                            compact
                            rowDensity={displaySettings.rowDensity}
                            gridManaged
                            readOnly={isLocked || isNonInstNull}
                            blankVirtual={isBlank}
                            blankReadOnlyTooltip={
                              isNonInstNull
                                ? t("grid.hint.abstractSub")
                                : undefined
                            }
                            onBlankReadOnlyAttempt={
                              isNonInstNull
                                ? notifyAbstractSubGuidance
                                : undefined
                            }
                            suppressSubResourceDrawerOnCreate={Boolean(
                              item.parentSubField
                            )}
                            isSelected={isSingleSelected}
                            isEditing={isCellEditing}
                            editRequest={cellEditReq}
                            multilineExpanded={isCellExpanded}
                            onSelectCell={() => selectCell(row, item)}
                            onRequestEdit={(mode, initialDraft) =>
                              requestEditCell(
                                row,
                                item,
                                mode ?? "edit",
                                initialDraft
                              )
                            }
                            onEditComplete={(action) =>
                              handleCellEditComplete(row, item, action)
                            }
                            onChange={(updater) =>
                              handleCellChange(
                                row,
                                item,
                                updater,
                                multilineMergeKey
                                  ? { historyMergeKey: multilineMergeKey }
                                  : undefined
                              )
                            }
                            onRevertEdit={
                              multilineMergeKey
                                ? () =>
                                    onFinishCoalescedEdit?.(
                                      multilineMergeKey,
                                      "revert"
                                    )
                                : undefined
                            }
                            onCommitEditSession={
                              multilineMergeKey
                                ? (unchanged) => {
                                    if (unchanged) {
                                      onFinishCoalescedEdit?.(
                                        multilineMergeKey,
                                        "discard_noop"
                                      );
                                    }
                                  }
                                : undefined
                            }
                            onMutateDoc={(mutator) =>
                              handleMutateRowDoc(row, item, mutator)
                            }
                            onOpenSubResourceDrawer={
                              item.parentSubField
                                ? undefined
                                : () =>
                                    onOpenSubResourceDrawer(
                                      row.resPath,
                                      dirtyKey
                                    )
                            }
                          />
                          )}
                        </div>
                        {isCellImeComposing && imePreview && (
                          <div
                            aria-hidden="true"
                            className={`pointer-events-none absolute inset-[2px] z-[5] flex ${
                              isCellExpanded
                                ? "items-start py-1.5"
                                : "items-center"
                            } px-1.5 rounded bg-[#2a2a2f] border border-[#5c85d6]/80 ${fontCls} text-left text-[#e4e4e7] truncate`}
                          >
                            <span className="underline decoration-[#7ea1e8] underline-offset-2 truncate">
                              {imePreview.text}
                            </span>
                          </div>
                        )}
                        {renderCellOverlays(
                          rowIdx,
                          fieldIdx,
                          isCellInSelection,
                          isSingleSelected,
                          isFocusCell,
                          isCellEditing || isCellImeComposing,
                          isCellInCopiedSource
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })
          )}
        </tbody>
      </table>

      {contextMenuPortals}
      </div>
      {stickyHeaderBottomShadow}
      {imeProxyInput}
    </div>
  );
};
