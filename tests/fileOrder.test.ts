import { describe, expect, it } from "vitest";
import { computeReorderedFilePaths, sortTresRows } from "../src/utils/fileOrder";
import { LoadedTresRow } from "../src/types/workspace";

function makeRow(relToDir: string, isDirty = false): LoadedTresRow {
  const fileName = relToDir.split("/").pop() ?? relToDir;
  const emptyDoc = {
    header: { type: "Resource", format: 3, extraAttrs: {} },
    extResources: [],
    subResources: [],
    resource: { properties: [] },
    lineEnding: "\n" as const,
  };
  return {
    resPath: `res://data/${relToDir}`,
    absPath: `/mock/project/data/${relToDir}`,
    relToDir,
    fileName,
    originalContent: "",
    baselineDoc: structuredClone(emptyDoc),
    doc: emptyDoc,
    mtimeMs: 1000,
    dirtyFields: isDirty ? ["hp"] : [],
    isDirty,
  };
}

describe("fileOrder utilities", () => {
  it("applies custom order, appends new files at end, and ignores deleted paths", () => {
    const rows = [
      makeRow("altar.tres"),
      makeRow("camp.tres"),
      makeRow("house.tres"),
      makeRow("new_tower.tres"),
    ];
    const savedCustomOrder = [
      "res://data/deleted_old.tres",
      "res://data/house.tres",
      "res://data/altar.tres",
    ];

    const sorted = sortTresRows(rows, "custom", savedCustomOrder);
    expect(sorted.map((r) => r.fileName)).toEqual([
      "house.tres",
      "altar.tres",
      "camp.tres",
      "new_tower.tres",
    ]);
  });

  it("snapshots current sort mode when dragging out of name_desc", () => {
    const rows = [
      makeRow("altar.tres"),
      makeRow("camp.tres"),
      makeRow("house.tres"),
    ];
    // name_desc order is: house, camp, altar
    // Drag house -> altar (index 0 -> 2)
    const nextOrder = computeReorderedFilePaths(
      rows,
      "name_desc",
      undefined,
      "res://data/house.tres",
      "res://data/altar.tres"
    );
    expect(nextOrder).toEqual([
      "res://data/camp.tres",
      "res://data/altar.tres",
      "res://data/house.tres",
    ]);
  });

  it("preserves hidden files when dragging under a filter", () => {
    const allRows = [
      makeRow("a.tres"),
      makeRow("hidden_x.tres"),
      makeRow("b.tres"),
      makeRow("hidden_y.tres"),
      makeRow("c.tres"),
    ];
    const customOrder = allRows.map((r) => r.resPath);
    // Suppose filter shows [a, b, c] and user drags c onto a
    const nextOrder = computeReorderedFilePaths(
      allRows,
      "custom",
      customOrder,
      "res://data/c.tres",
      "res://data/a.tres"
    );
    expect(nextOrder).toEqual([
      "res://data/c.tres",
      "res://data/a.tres",
      "res://data/hidden_x.tres",
      "res://data/b.tres",
      "res://data/hidden_y.tres",
    ]);
  });

  it("supports switching between built-in sort modes and back to custom", () => {
    const rows = [
      makeRow("b.tres", false),
      makeRow("a.tres", true),
      makeRow("c.tres", false),
    ];
    const custom = ["res://data/c.tres", "res://data/b.tres", "res://data/a.tres"];

    expect(sortTresRows(rows, "name_asc", custom).map((r) => r.fileName)).toEqual([
      "a.tres",
      "b.tres",
      "c.tres",
    ]);
    expect(sortTresRows(rows, "dirty_first", custom).map((r) => r.fileName)).toEqual([
      "a.tres",
      "b.tres",
      "c.tres",
    ]);
    expect(sortTresRows(rows, "custom", custom).map((r) => r.fileName)).toEqual([
      "c.tres",
      "b.tres",
      "a.tres",
    ]);
  });
});
