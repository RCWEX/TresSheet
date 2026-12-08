import { TableViewMode } from "../types/workspace";

export interface CellCoord {
  rowResPath: string;
  fieldKey: string;
}

export interface VisualPos {
  visRow: number;
  visCol: number;
}

export interface RectangularRegionAnalysis {
  isRectangular: boolean;
  minVisRow: number;
  maxVisRow: number;
  minVisCol: number;
  maxVisCol: number;
  rowCount: number;
  colCount: number;
  validCount: number;
}

export interface RegionEdgeFlags {
  top: boolean;
  bottom: boolean;
  left: boolean;
  right: boolean;
}

export interface GridSelectionState {
  selectedCell: CellCoord | null;
  anchor: CellCoord | null;
  cursor: CellCoord | null;
  selectedKeys: Set<string>;
}

export function createEmptySelectionState(): GridSelectionState {
  return {
    selectedCell: null,
    anchor: null,
    cursor: null,
    selectedKeys: new Set(),
  };
}

export function isSameCellCoord(
  a: CellCoord | null | undefined,
  b: CellCoord | null | undefined
): boolean {
  if (!a || !b) return a === b;
  return a.rowResPath === b.rowResPath && a.fieldKey === b.fieldKey;
}

export function applySingleCellSelection(coord: CellCoord): GridSelectionState {
  return {
    selectedCell: coord,
    anchor: coord,
    cursor: coord,
    selectedKeys: new Set([cellKeyOf(coord.rowResPath, coord.fieldKey)]),
  };
}

/**
 * Applies `Shift + Click` rectangular range selection:
 * keeps the existing anchor fixed across consecutive Shift+Clicks so the range
 * dynamically adjusts around the initial anchor, falling back to `target` if no
 * valid anchor exists.
 */
export function applyShiftClickSelection(
  prev: GridSelectionState,
  target: CellCoord,
  rowResPaths: string[],
  fieldKeys: string[],
  viewMode: TableViewMode
): GridSelectionState {
  const rowIndexMap = new Map<string, number>();
  rowResPaths.forEach((p, i) => rowIndexMap.set(p, i));
  const fieldIndexMap = new Map<string, number>();
  fieldKeys.forEach((k, i) => fieldIndexMap.set(k, i));

  const targetRowIdx = rowIndexMap.get(target.rowResPath);
  const targetFieldIdx = fieldIndexMap.get(target.fieldKey);
  if (targetRowIdx === undefined || targetFieldIdx === undefined) {
    return prev;
  }

  const isValidCoord = (c: CellCoord | null): c is CellCoord =>
    Boolean(c && rowIndexMap.has(c.rowResPath) && fieldIndexMap.has(c.fieldKey));

  const anchor = isValidCoord(prev.anchor)
    ? prev.anchor
    : isValidCoord(prev.selectedCell)
    ? prev.selectedCell
    : target;

  const anchorRowIdx = rowIndexMap.get(anchor.rowResPath)!;
  const anchorFieldIdx = fieldIndexMap.get(anchor.fieldKey)!;
  const anchorPos = toVisualPos(anchorRowIdx, anchorFieldIdx, viewMode);
  const endPos = toVisualPos(targetRowIdx, targetFieldIdx, viewMode);
  const rectKeys = computeRectSelectionKeys(
    anchorPos,
    endPos,
    rowResPaths,
    fieldKeys,
    viewMode
  );

  return {
    selectedCell: anchor,
    anchor,
    cursor: target,
    selectedKeys: rectKeys,
  };
}

/**
 * Applies mouse drag-box rectangular selection from `start` to `end`.
 */
export function applyDragRectSelection(
  start: CellCoord,
  end: CellCoord,
  rowResPaths: string[],
  fieldKeys: string[],
  viewMode: TableViewMode
): GridSelectionState {
  const rowIndexMap = new Map<string, number>();
  rowResPaths.forEach((p, i) => rowIndexMap.set(p, i));
  const fieldIndexMap = new Map<string, number>();
  fieldKeys.forEach((k, i) => fieldIndexMap.set(k, i));

  const startRowIdx = rowIndexMap.get(start.rowResPath);
  const startFieldIdx = fieldIndexMap.get(start.fieldKey);
  const endRowIdx = rowIndexMap.get(end.rowResPath);
  const endFieldIdx = fieldIndexMap.get(end.fieldKey);
  if (
    startRowIdx === undefined ||
    startFieldIdx === undefined ||
    endRowIdx === undefined ||
    endFieldIdx === undefined
  ) {
    return applySingleCellSelection(start);
  }

  const rectKeys = computeRectSelectionKeys(
    toVisualPos(startRowIdx, startFieldIdx, viewMode),
    toVisualPos(endRowIdx, endFieldIdx, viewMode),
    rowResPaths,
    fieldKeys,
    viewMode
  );

  return {
    selectedCell: start,
    anchor: start,
    cursor: end,
    selectedKeys: rectKeys,
  };
}

/**
 * Applies `Ctrl / Meta + Click` discrete toggle of a single cell.
 */
export function applyCtrlClickSelection(
  prev: GridSelectionState,
  target: CellCoord,
  rowResPaths: string[],
  fieldKeys: string[]
): GridSelectionState {
  const rowSet = new Set(rowResPaths);
  const fieldSet = new Set(fieldKeys);
  if (!rowSet.has(target.rowResPath) || !fieldSet.has(target.fieldKey)) {
    return prev;
  }

  const nextKeys = new Set<string>();
  for (const k of prev.selectedKeys) {
    const parsed = parseCellKey(k);
    if (parsed && rowSet.has(parsed.rowResPath) && fieldSet.has(parsed.fieldKey)) {
      nextKeys.add(k);
    }
  }
  if (
    nextKeys.size === 0 &&
    prev.selectedCell &&
    rowSet.has(prev.selectedCell.rowResPath) &&
    fieldSet.has(prev.selectedCell.fieldKey)
  ) {
    nextKeys.add(cellKeyOf(prev.selectedCell.rowResPath, prev.selectedCell.fieldKey));
  }

  const targetKey = cellKeyOf(target.rowResPath, target.fieldKey);
  if (nextKeys.has(targetKey)) {
    nextKeys.delete(targetKey);
    if (nextKeys.size === 0) {
      return createEmptySelectionState();
    }
    const remaining = Array.from(nextKeys);
    const fallback = parseCellKey(remaining[remaining.length - 1]);
    const stillIn = (c: CellCoord | null): CellCoord | null =>
      c && nextKeys.has(cellKeyOf(c.rowResPath, c.fieldKey)) ? c : fallback;

    return {
      selectedCell: stillIn(prev.selectedCell),
      anchor: stillIn(prev.anchor),
      cursor: stillIn(prev.cursor),
      selectedKeys: nextKeys,
    };
  }

  nextKeys.add(targetKey);
  return {
    selectedCell: target,
    anchor: target,
    cursor: target,
    selectedKeys: nextKeys,
  };
}

export interface GridClickSuppressionController {
  /** Arm click + dblclick suppression when Shift+mousedown or Ctrl/Meta+mousedown starts. Stays armed for the entire press duration until release. */
  beginModifierMouseDown: () => void;
  /** Called on window mouseup/blur after a modifier mousedown; keeps suppression briefly to catch the immediate post-mouseup click, then auto-clears if released off-grid. */
  endModifierRelease: () => void;
  /** Called on mouseup when a drag-box selection finishes after crossing into another cell. */
  armAfterDragMouseUp: () => void;
  /** Called on a fresh plain left mousedown to clear any stale suppression from a prior off-grid release. */
  onPlainMouseDown: (detail: number) => void;
  /** Invoked during capture-phase click on the grid container. Returns true if the click must be suppressed. */
  consumeClickCapture: () => boolean;
  /** Invoked during capture-phase dblclick on the grid container. Returns true if the dblclick must be suppressed. */
  consumeDoubleClickCapture: (hasModifier: boolean) => boolean;
  /** Whether a modifier mousedown is currently held waiting for mouseup. */
  isAwaitingModifierRelease: () => boolean;
  /** Clears all timers and flags (call on unmount). */
  dispose: () => void;
}

/**
 * Coordinates post-mousedown `click` and `dblclick` suppression so that:
 * - `Shift + Click` and `Ctrl/Meta + Click` keep suppression armed across arbitrary mouse hold durations (not a fixed 60ms timer from mousedown),
 * - releasing Shift/Ctrl before releasing the mouse button still suppresses the trailing `click`,
 * - rapid `Ctrl + Click` toggles never trigger `dblclick` editing,
 * - releasing off-grid never leaves suppression stuck for subsequent normal clicks.
 */
export function createGridClickSuppressionController(options?: {
  postMouseUpGraceMs?: number;
  dblClickGraceMs?: number;
}): GridClickSuppressionController {
  const postMouseUpGraceMs = options?.postMouseUpGraceMs ?? 80;
  const dblClickGraceMs = options?.dblClickGraceMs ?? 450;

  let awaitingModifierRelease = false;
  let suppressClick = false;
  let suppressDblClick = false;
  let clickTimer: ReturnType<typeof setTimeout> | null = null;
  let dblClickTimer: ReturnType<typeof setTimeout> | null = null;

  const clearClickTimer = () => {
    if (clickTimer !== null) {
      clearTimeout(clickTimer);
      clickTimer = null;
    }
  };

  const clearDblClickTimer = () => {
    if (dblClickTimer !== null) {
      clearTimeout(dblClickTimer);
      dblClickTimer = null;
    }
  };

  const armPostMouseUpTimer = () => {
    suppressClick = true;
    clearClickTimer();
    clickTimer = setTimeout(() => {
      suppressClick = false;
      clickTimer = null;
    }, postMouseUpGraceMs);
  };

  return {
    beginModifierMouseDown() {
      awaitingModifierRelease = true;
      suppressClick = true;
      clearClickTimer();

      suppressDblClick = true;
      clearDblClickTimer();
      dblClickTimer = setTimeout(() => {
        suppressDblClick = false;
        dblClickTimer = null;
      }, dblClickGraceMs);
    },

    endModifierRelease() {
      if (!awaitingModifierRelease) return;
      awaitingModifierRelease = false;
      armPostMouseUpTimer();
      suppressDblClick = true;
      clearDblClickTimer();
      dblClickTimer = setTimeout(() => {
        suppressDblClick = false;
        dblClickTimer = null;
      }, dblClickGraceMs);
    },

    armAfterDragMouseUp() {
      awaitingModifierRelease = false;
      armPostMouseUpTimer();
    },

    onPlainMouseDown(detail: number) {
      if (!awaitingModifierRelease) {
        suppressClick = false;
        clearClickTimer();
      }
      if (detail <= 1) {
        suppressDblClick = false;
        clearDblClickTimer();
      }
    },

    consumeClickCapture(): boolean {
      if (!suppressClick) return false;
      suppressClick = false;
      awaitingModifierRelease = false;
      clearClickTimer();
      return true;
    },

    consumeDoubleClickCapture(hasModifier: boolean): boolean {
      if (!suppressDblClick && !hasModifier) return false;
      suppressDblClick = false;
      clearDblClickTimer();
      return true;
    },

    isAwaitingModifierRelease(): boolean {
      return awaitingModifierRelease;
    },

    dispose() {
      awaitingModifierRelease = false;
      suppressClick = false;
      suppressDblClick = false;
      clearClickTimer();
      clearDblClickTimer();
    },
  };
}

export function cellKeyOf(rowResPath: string, fieldKey: string): string {
  return `${rowResPath}::${fieldKey}`;
}

export function parseCellKey(key: string): CellCoord | null {
  const idx = key.indexOf("::");
  if (idx === -1) return null;
  return {
    rowResPath: key.slice(0, idx),
    fieldKey: key.slice(idx + 2),
  };
}

export function toVisualPos(
  rowIdx: number,
  fieldIdx: number,
  viewMode: TableViewMode
): VisualPos {
  return viewMode === "transposed"
    ? { visRow: fieldIdx, visCol: rowIdx }
    : { visRow: rowIdx, visCol: fieldIdx };
}

export function fromVisualPos(
  visRow: number,
  visCol: number,
  viewMode: TableViewMode
): { rowIdx: number; fieldIdx: number } {
  return viewMode === "transposed"
    ? { rowIdx: visCol, fieldIdx: visRow }
    : { rowIdx: visRow, fieldIdx: visCol };
}

export function getVisualGridDimensions(
  rowCount: number,
  fieldCount: number,
  viewMode: TableViewMode
): { visRowCount: number; visColCount: number } {
  return viewMode === "transposed"
    ? { visRowCount: fieldCount, visColCount: rowCount }
    : { visRowCount: rowCount, visColCount: fieldCount };
}

/**
 * Computes the set of cell keys covering the visual rectangle between `anchor` and `end` (inclusive).
 */
export function computeRectSelectionKeys(
  anchor: VisualPos,
  end: VisualPos,
  rowResPaths: string[],
  fieldKeys: string[],
  viewMode: TableViewMode
): Set<string> {
  const r0 = Math.min(anchor.visRow, end.visRow);
  const r1 = Math.max(anchor.visRow, end.visRow);
  const c0 = Math.min(anchor.visCol, end.visCol);
  const c1 = Math.max(anchor.visCol, end.visCol);

  const keys = new Set<string>();
  for (let vr = r0; vr <= r1; vr++) {
    for (let vc = c0; vc <= c1; vc++) {
      const { rowIdx, fieldIdx } = fromVisualPos(vr, vc, viewMode);
      if (
        rowIdx >= 0 &&
        rowIdx < rowResPaths.length &&
        fieldIdx >= 0 &&
        fieldIdx < fieldKeys.length
      ) {
        keys.add(cellKeyOf(rowResPaths[rowIdx], fieldKeys[fieldIdx]));
      }
    }
  }
  return keys;
}

/**
 * Inspects a set of selected cell keys to determine its visual bounding box
 * and whether it forms a complete contiguous rectangle (1x1 or R x C).
 */
export function analyzeRectangularSelection(
  selectedKeys: Set<string>,
  rowResPaths: string[],
  fieldKeys: string[],
  viewMode: TableViewMode
): RectangularRegionAnalysis | null {
  if (selectedKeys.size === 0) return null;

  const rowIndexMap = new Map<string, number>();
  rowResPaths.forEach((p, i) => rowIndexMap.set(p, i));
  const fieldIndexMap = new Map<string, number>();
  fieldKeys.forEach((k, i) => fieldIndexMap.set(k, i));

  let minVisRow = Infinity;
  let maxVisRow = -Infinity;
  let minVisCol = Infinity;
  let maxVisCol = -Infinity;
  let validCount = 0;

  for (const key of selectedKeys) {
    const parsed = parseCellKey(key);
    if (!parsed) continue;
    const rIdx = rowIndexMap.get(parsed.rowResPath);
    const fIdx = fieldIndexMap.get(parsed.fieldKey);
    if (rIdx === undefined || fIdx === undefined) continue;
    const { visRow, visCol } = toVisualPos(rIdx, fIdx, viewMode);
    if (visRow < minVisRow) minVisRow = visRow;
    if (visRow > maxVisRow) maxVisRow = visRow;
    if (visCol < minVisCol) minVisCol = visCol;
    if (visCol > maxVisCol) maxVisCol = visCol;
    validCount++;
  }

  if (validCount === 0) return null;

  const rowCount = maxVisRow - minVisRow + 1;
  const colCount = maxVisCol - minVisCol + 1;
  const isRectangular = validCount === rowCount * colCount;

  return {
    isRectangular,
    minVisRow,
    maxVisRow,
    minVisCol,
    maxVisCol,
    rowCount,
    colCount,
    validCount,
  };
}

/**
 * Computes which edges of a cell at `(visRow, visCol)` lie on the outer perimeter
 * of `keySet`, so contiguous and discrete selections render crisp outer frames without internal double lines.
 */
export function getRegionEdgeFlags(
  visRow: number,
  visCol: number,
  keySet: Set<string>,
  rowResPaths: string[],
  fieldKeys: string[],
  viewMode: TableViewMode
): RegionEdgeFlags {
  const hasCell = (vr: number, vc: number): boolean => {
    const { rowIdx, fieldIdx } = fromVisualPos(vr, vc, viewMode);
    if (
      rowIdx < 0 ||
      rowIdx >= rowResPaths.length ||
      fieldIdx < 0 ||
      fieldIdx >= fieldKeys.length
    ) {
      return false;
    }
    return keySet.has(cellKeyOf(rowResPaths[rowIdx], fieldKeys[fieldIdx]));
  };

  return {
    top: !hasCell(visRow - 1, visCol),
    bottom: !hasCell(visRow + 1, visCol),
    left: !hasCell(visRow, visCol - 1),
    right: !hasCell(visRow, visCol + 1),
  };
}
