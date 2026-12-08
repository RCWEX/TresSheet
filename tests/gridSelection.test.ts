import { describe, expect, it, vi } from "vitest";
import {
  analyzeRectangularSelection,
  applyCtrlClickSelection,
  applyDragRectSelection,
  applyShiftClickSelection,
  applySingleCellSelection,
  cellKeyOf,
  computeRectSelectionKeys,
  createEmptySelectionState,
  createGridClickSuppressionController,
  fromVisualPos,
  getRegionEdgeFlags,
  toVisualPos,
} from "../src/utils/gridSelection";
import { copyCellToClipboard, executeBatchPaste } from "../src/godot/cellClipboard";
import { executeBatchReset } from "../src/godot/cellReset";
import { GdFieldDef, GdProjectIndex, TresDocument } from "../src/godot/types";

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

describe("gridSelection — Shift+Click, Ctrl+Click, Plain Click & Drag state transitions", () => {
  const rowResPaths = ["res://a.tres", "res://b.tres", "res://c.tres"];
  const fieldKeys = ["hp", "speed", "enabled", "title"];

  it("sets anchor on plain single click and adjusts rectangular range around the same anchor across consecutive Shift+Clicks", () => {
    // 1. Plain single click on (a.tres, hp) sets anchor
    const s1 = applySingleCellSelection({ rowResPath: "res://a.tres", fieldKey: "hp" });
    expect(s1.anchor).toEqual({ rowResPath: "res://a.tres", fieldKey: "hp" });
    expect(s1.selectedCell).toEqual({ rowResPath: "res://a.tres", fieldKey: "hp" });
    expect(s1.selectedKeys.size).toBe(1);

    // 2. First Shift+Click on (c.tres, speed) selects 2x3 rectangle (6 cells)
    const s2 = applyShiftClickSelection(
      s1,
      { rowResPath: "res://c.tres", fieldKey: "speed" },
      rowResPaths,
      fieldKeys,
      "transposed"
    );
    expect(s2.anchor).toEqual({ rowResPath: "res://a.tres", fieldKey: "hp" });
    expect(s2.cursor).toEqual({ rowResPath: "res://c.tres", fieldKey: "speed" });
    expect(s2.selectedKeys.size).toBe(6);

    // 3. Second consecutive Shift+Click on (b.tres, enabled) keeps the SAME initial anchor (a.tres, hp)
    // and dynamically reshapes to 3 fields x 2 files = 6 cells (dropping c.tres, adding enabled)
    const s3 = applyShiftClickSelection(
      s2,
      { rowResPath: "res://b.tres", fieldKey: "enabled" },
      rowResPaths,
      fieldKeys,
      "transposed"
    );
    expect(s3.anchor).toEqual({ rowResPath: "res://a.tres", fieldKey: "hp" });
    expect(s3.cursor).toEqual({ rowResPath: "res://b.tres", fieldKey: "enabled" });
    expect(s3.selectedKeys.size).toBe(6);
    expect(s3.selectedKeys.has(cellKeyOf("res://c.tres", "hp"))).toBe(false);
    expect(s3.selectedKeys.has(cellKeyOf("res://a.tres", "enabled"))).toBe(true);
    expect(s3.selectedKeys.has(cellKeyOf("res://b.tres", "enabled"))).toBe(true);

    // 4. Classic view Shift+Click from no prior selection falls back to clicked cell as anchor
    const s4 = applyShiftClickSelection(
      createEmptySelectionState(),
      { rowResPath: "res://b.tres", fieldKey: "speed" },
      rowResPaths,
      fieldKeys,
      "classic"
    );
    expect(s4.anchor).toEqual({ rowResPath: "res://b.tres", fieldKey: "speed" });
    expect(Array.from(s4.selectedKeys)).toEqual([cellKeyOf("res://b.tres", "speed")]);
  });

  it("supports Ctrl/Meta+Click discrete add, deselect, and full toggle-off", () => {
    const s1 = applySingleCellSelection({ rowResPath: "res://a.tres", fieldKey: "hp" });

    // Ctrl+Click discrete second cell
    const s2 = applyCtrlClickSelection(
      s1,
      { rowResPath: "res://c.tres", fieldKey: "title" },
      rowResPaths,
      fieldKeys
    );
    expect(s2.selectedKeys.size).toBe(2);
    expect(s2.selectedKeys.has(cellKeyOf("res://a.tres", "hp"))).toBe(true);
    expect(s2.selectedKeys.has(cellKeyOf("res://c.tres", "title"))).toBe(true);
    expect(s2.selectedCell).toEqual({ rowResPath: "res://c.tres", fieldKey: "title" });

    // Ctrl+Click third discrete cell
    const s3 = applyCtrlClickSelection(
      s2,
      { rowResPath: "res://b.tres", fieldKey: "speed" },
      rowResPaths,
      fieldKeys
    );
    expect(s3.selectedKeys.size).toBe(3);

    // Ctrl+Click an already-selected cell removes only that cell and preserves the other 2
    const s4 = applyCtrlClickSelection(
      s3,
      { rowResPath: "res://b.tres", fieldKey: "speed" },
      rowResPaths,
      fieldKeys
    );
    expect(s4.selectedKeys.size).toBe(2);
    expect(s4.selectedKeys.has(cellKeyOf("res://b.tres", "speed"))).toBe(false);
    expect(s4.selectedKeys.has(cellKeyOf("res://a.tres", "hp"))).toBe(true);
    expect(s4.selectedKeys.has(cellKeyOf("res://c.tres", "title"))).toBe(true);
    expect(s4.selectedCell).toEqual({ rowResPath: "res://c.tres", fieldKey: "title" });

    // Deselecting remaining two cells clears selection completely
    const s5 = applyCtrlClickSelection(
      s4,
      { rowResPath: "res://c.tres", fieldKey: "title" },
      rowResPaths,
      fieldKeys
    );
    expect(s5.selectedKeys.size).toBe(1);
    const s6 = applyCtrlClickSelection(
      s5,
      { rowResPath: "res://a.tres", fieldKey: "hp" },
      rowResPaths,
      fieldKeys
    );
    expect(s6.selectedKeys.size).toBe(0);
    expect(s6.selectedCell).toBeNull();
    expect(s6.anchor).toBeNull();
    expect(s6.cursor).toBeNull();
  });

  it("computes mouse drag rect selection cleanly in both directions", () => {
    const dragged = applyDragRectSelection(
      { rowResPath: "res://c.tres", fieldKey: "enabled" },
      { rowResPath: "res://b.tres", fieldKey: "hp" },
      rowResPaths,
      fieldKeys,
      "classic"
    );
    expect(dragged.anchor).toEqual({ rowResPath: "res://c.tres", fieldKey: "enabled" });
    expect(dragged.cursor).toEqual({ rowResPath: "res://b.tres", fieldKey: "hp" });
    expect(dragged.selectedKeys.size).toBe(6);
  });
});

describe("gridSelection — post-mousedown click & dblclick suppression lifecycle", () => {
  it("keeps click suppressed across long Shift/Ctrl mouse holds (> 60ms) until mouseup + click", () => {
    vi.useFakeTimers();
    try {
      const ctrl = createGridClickSuppressionController({
        postMouseUpGraceMs: 80,
        dblClickGraceMs: 450,
      });

      // User presses Shift+mousedown or Ctrl+mousedown
      ctrl.beginModifierMouseDown();
      expect(ctrl.isAwaitingModifierRelease()).toBe(true);

      // Hold mouse button for 350ms (well past the old 60ms bug threshold!)
      vi.advanceTimersByTime(350);
      expect(ctrl.isAwaitingModifierRelease()).toBe(true);

      // User releases mouse button (even if Shift/Ctrl was already released earlier)
      ctrl.endModifierRelease();
      expect(ctrl.isAwaitingModifierRelease()).toBe(false);

      // Trailing click right after mouseup MUST be suppressed so selection does not collapse
      expect(ctrl.consumeClickCapture()).toBe(true);

      // A subsequent plain click is NOT suppressed
      ctrl.onPlainMouseDown(1);
      expect(ctrl.consumeClickCapture()).toBe(false);

      ctrl.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("suppresses accidental dblclick during rapid Ctrl+Click toggles without breaking subsequent plain double-clicks", () => {
    vi.useFakeTimers();
    try {
      const ctrl = createGridClickSuppressionController({
        postMouseUpGraceMs: 80,
        dblClickGraceMs: 450,
      });

      // First Ctrl+Click
      ctrl.beginModifierMouseDown();
      vi.advanceTimersByTime(90);
      ctrl.endModifierRelease();
      expect(ctrl.consumeClickCapture()).toBe(true);

      // Second rapid Ctrl+Click on the same cell (within 150ms)
      vi.advanceTimersByTime(120);
      ctrl.beginModifierMouseDown();
      vi.advanceTimersByTime(80);
      ctrl.endModifierRelease();
      expect(ctrl.consumeClickCapture()).toBe(true);
      // Trailing dblclick MUST be suppressed (no edit mode triggered)
      expect(ctrl.consumeDoubleClickCapture(false)).toBe(true);

      // Later: fresh plain double-click on a cell (detail=1 then detail=2) works normally
      ctrl.onPlainMouseDown(1);
      expect(ctrl.consumeClickCapture()).toBe(false);
      ctrl.onPlainMouseDown(2);
      expect(ctrl.consumeDoubleClickCapture(false)).toBe(false);

      ctrl.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("auto-clears off-grid modifier release and suppresses post-drag clicks only when dragged", () => {
    vi.useFakeTimers();
    try {
      const ctrl = createGridClickSuppressionController({
        postMouseUpGraceMs: 80,
        dblClickGraceMs: 450,
      });

      // Off-grid release (no click ever fires inside grid)
      ctrl.beginModifierMouseDown();
      vi.advanceTimersByTime(200);
      ctrl.endModifierRelease();
      vi.advanceTimersByTime(90);
      // After grace window, next plain click is never eaten
      expect(ctrl.consumeClickCapture()).toBe(false);

      // Even before grace window expires, a fresh plain mousedown clears stale click suppression
      ctrl.beginModifierMouseDown();
      ctrl.endModifierRelease();
      ctrl.onPlainMouseDown(1);
      expect(ctrl.consumeClickCapture()).toBe(false);

      // Drag selection mouseup arms click suppression
      ctrl.armAfterDragMouseUp();
      expect(ctrl.consumeClickCapture()).toBe(true);

      ctrl.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("gridSelection — batch paste & reset integration on Shift/Ctrl selections", () => {
  const hpField: GdFieldDef = {
    name: "hp",
    rawType: "int",
    kind: "int",
    defaultValue: { kind: "int", value: 10 },
    definedIn: "UnitData",
  };
  const emptyIndex: GdProjectIndex = {
    classes: {},
    enums: {},
    projectFiles: [],
    uidToPath: {},
    pathToUid: {},
    tresScriptClasses: {},
  };

  function makeDoc(hpVal: number): TresDocument {
    return {
      header: { type: "Resource", format: 3, extraAttrs: {} },
      extResources: [],
      subResources: [],
      resource: {
        properties: [{ key: "hp", value: { kind: "int", value: hpVal } }],
      },
    };
  }

  it("broadcast-pastes and resets across discrete Ctrl+Click cells atomically", () => {
    const docs = new Map<string, TresDocument>([
      ["res://a.tres", makeDoc(100)],
      ["res://b.tres", makeDoc(20)],
      ["res://c.tres", makeDoc(30)],
    ]);
    const rowResPaths = ["res://a.tres", "res://b.tres", "res://c.tres"];
    const fieldKeys = ["hp"];

    // Copy single cell a.tres::hp (100)
    const entry = copyCellToClipboard(
      docs.get("res://a.tres")!,
      hpField,
      { kind: "int", value: 100 },
      emptyIndex,
      "a.tres"
    );
    expect(entry).not.toBeNull();

    // Select discrete a.tres::hp and c.tres::hp via Ctrl+Click
    let sel = applySingleCellSelection({ rowResPath: "res://a.tres", fieldKey: "hp" });
    sel = applyCtrlClickSelection(
      sel,
      { rowResPath: "res://c.tres", fieldKey: "hp" },
      rowResPaths,
      fieldKeys
    );
    expect(sel.selectedKeys.size).toBe(2);

    // Broadcast paste to discrete selection
    const pasteTargets = Array.from(sel.selectedKeys).map((k) => ({
      rowResPath: k.split("::")[0],
      field: hpField,
      entry: entry!,
    }));
    const pasteRes = executeBatchPaste(docs, pasteTargets, emptyIndex);
    expect(pasteRes.pastedCount).toBe(2);
    expect(pasteRes.skippedCount).toBe(0);
    for (const upd of pasteRes.updates) {
      docs.set(upd.rowResPath, upd.nextDoc);
    }
    expect(docs.get("res://c.tres")!.resource.properties[0].value).toEqual({
      kind: "int",
      value: 100,
    });
    expect(docs.get("res://b.tres")!.resource.properties[0].value).toEqual({
      kind: "int",
      value: 20,
    });

    // Reset discrete selection back to default (omits explicit override key)
    const resetTargets = Array.from(sel.selectedKeys).map((k) => ({
      rowResPath: k.split("::")[0],
      field: hpField,
    }));
    const resetRes = executeBatchReset(docs, resetTargets, emptyIndex);
    expect(resetRes.resetCount).toBe(2);
    expect(resetRes.updates.length).toBe(2);
    for (const upd of resetRes.updates) {
      expect(upd.nextDoc.resource.properties.find((p) => p.key === "hp")).toBeUndefined();
    }
  });
});
