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
