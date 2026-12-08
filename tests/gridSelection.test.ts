import { describe, expect, it } from "vitest";
import {
  analyzeRectangularSelection,
  cellKeyOf,
  computeRectSelectionKeys,
  fromVisualPos,
  getRegionEdgeFlags,
  toVisualPos,
} from "../src/utils/gridSelection";

describe("gridSelection — transposed & classic multi-cell selection geometry", () => {
  const rowResPaths = ["res://a.tres", "res://b.tres", "res://c.tres"];
  const fieldKeys = ["hp", "speed", "enabled", "title"];

  it("maps visual positions accurately in both transposed and classic views", () => {
    // transposed: fields are rows (visRow), files are cols (visCol)
    expect(toVisualPos(2, 1, "transposed")).toEqual({ visRow: 1, visCol: 2 });
    expect(fromVisualPos(1, 2, "transposed")).toEqual({ rowIdx: 2, fieldIdx: 1 });

    // classic: files are rows (visRow), fields are cols (visCol)
    expect(toVisualPos(2, 1, "classic")).toEqual({ visRow: 2, visCol: 1 });
    expect(fromVisualPos(2, 1, "classic")).toEqual({ rowIdx: 2, fieldIdx: 1 });
  });

  it("computes cross-property rectangular selection in transposed and classic modes", () => {
    // Dragging in reverse direction (bottom-right to top-left) still yields full 2x2 rect
    const keysT = computeRectSelectionKeys(
      { visRow: 2, visCol: 2 },
      { visRow: 1, visCol: 1 },
      rowResPaths,
      fieldKeys,
      "transposed"
    );
    expect(keysT.size).toBe(4);
    expect(keysT.has(cellKeyOf("res://b.tres", "speed"))).toBe(true);
    expect(keysT.has(cellKeyOf("res://c.tres", "speed"))).toBe(true);
    expect(keysT.has(cellKeyOf("res://b.tres", "enabled"))).toBe(true);
    expect(keysT.has(cellKeyOf("res://c.tres", "enabled"))).toBe(true);

    const analysisT = analyzeRectangularSelection(
      keysT,
      rowResPaths,
      fieldKeys,
      "transposed"
    );
    expect(analysisT).toEqual({
      isRectangular: true,
      minVisRow: 1,
      maxVisRow: 2,
      minVisCol: 1,
      maxVisCol: 2,
      rowCount: 2,
      colCount: 2,
      validCount: 4,
    });

    // Classic mode 2 files x 3 fields
    const keysC = computeRectSelectionKeys(
      { visRow: 0, visCol: 1 },
      { visRow: 1, visCol: 3 },
      rowResPaths,
      fieldKeys,
      "classic"
    );
    expect(keysC.size).toBe(6);
    const analysisC = analyzeRectangularSelection(
      keysC,
      rowResPaths,
      fieldKeys,
      "classic"
    );
    expect(analysisC?.isRectangular).toBe(true);
    expect(analysisC?.rowCount).toBe(2);
    expect(analysisC?.colCount).toBe(3);
  });

  it("distinguishes discrete Ctrl+Click non-rectangular selections", () => {
    const discrete = new Set([
      cellKeyOf("res://a.tres", "hp"),
      cellKeyOf("res://c.tres", "hp"),
    ]);
    const analysis = analyzeRectangularSelection(
      discrete,
      rowResPaths,
      fieldKeys,
      "transposed"
    );
    expect(analysis).not.toBeNull();
    expect(analysis!.isRectangular).toBe(false);
    expect(analysis!.validCount).toBe(2);
    expect(analysis!.rowCount).toBe(1);
    expect(analysis!.colCount).toBe(3);
  });

  it("computes outer perimeter edge flags without interior double borders", () => {
    const rect = computeRectSelectionKeys(
      { visRow: 0, visCol: 0 },
      { visRow: 1, visCol: 1 },
      rowResPaths,
      fieldKeys,
      "transposed"
    );

    // Top-left cell (0,0) has top & left edges only
    expect(
      getRegionEdgeFlags(0, 0, rect, rowResPaths, fieldKeys, "transposed")
    ).toEqual({ top: true, bottom: false, left: true, right: false });

    // Bottom-right cell (1,1) has bottom & right edges only
    expect(
      getRegionEdgeFlags(1, 1, rect, rowResPaths, fieldKeys, "transposed")
    ).toEqual({ top: false, bottom: true, left: false, right: true });

    // Isolated discrete cell has all 4 edges
    const single = new Set([cellKeyOf("res://b.tres", "speed")]);
    expect(
      getRegionEdgeFlags(1, 1, single, rowResPaths, fieldKeys, "transposed")
    ).toEqual({ top: true, bottom: true, left: true, right: true });
  });
});
