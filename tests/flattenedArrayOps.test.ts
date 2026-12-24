import { describe, expect, it } from "vitest";
import { buildGdProjectIndex } from "../src/godot/gdParser";
import { parseTres } from "../src/godot/tresParser";
import { serializeTres } from "../src/godot/tresSerializer";
import {
  computeFlattenedArrayMaxLength,
  createArrayElementFieldDef,
  executeBatchRemoveFlattenedArrayElements,
  getArrayElementDefaultValue,
  getEffectiveArrayItems,
  isFlattenableSimpleArrayField,
  removeFlattenedArrayElement,
  removeFlattenedArrayIndexAcrossDocs,
  setFlattenedArrayElement,
} from "../src/godot/flattenedArrayOps";
import {
  computeRowDirtyState,
  isFlattenedArrayElementDirty,
  isGroupDirtyForRow,
} from "../src/godot/dirtyState";
import { executeBatchClear, executeBatchReset } from "../src/godot/cellReset";
import {
  copyCellToClipboard,
  executeBatchPaste,
} from "../src/godot/cellClipboard";
import {
  cloneTresDocument,
  ensureExtResource,
} from "../src/godot/subResourceOps";
import { GdFieldDef, TresDocument } from "../src/godot/types";

const ARRAY_INDEX = buildGdProjectIndex(
  [
    {
      resPath: "res://scripts/sub_item.gd",
      uid: "uid://subitem",
      content: `class_name SubItem
extends Resource

@export var label: String = ""
`,
    },
    {
      resPath: "res://scripts/curve_sheet.gd",
      uid: "uid://curvesheet",
      content: `class_name CurveSheet
extends Resource

enum Rarity { COMMON = 1, RARE = 2, EPIC = 3 }

@export var int_arr: Array[int] = []
@export var float_arr: Array[float] = []
@export var bool_arr: Array[bool] = []
@export var str_arr: Array[String] = []
@export var sn_arr: Array[StringName] = []
@export var enum_arr: Array[Rarity] = []
@export var vec2_arr: Array[Vector2] = []
@export var vec2i_arr: Array[Vector2i] = []
@export var color_arr: Array[Color] = []
@export var tex_arr: Array[Texture2D] = []
@export var audio_arr: Array[AudioStream] = []
@export var sub_arr: Array[SubItem] = []
@export var nested_arr: Array[Array] = []
@export var dict_arr: Array[Dictionary] = []
@export var vec3_arr: Array[Vector3] = []
@export var untyped_arr: Array = []
@export var seeded_arr: Array[int] = [10, 20]
`,
    },
  ],
  {
    "res://icons/a.png": "uid://icona",
    "res://icons/b.png": "uid://iconb",
    "res://audio/hit.wav": "uid://hitwav",
  },
  ["res://icons/a.png", "res://icons/b.png", "res://audio/hit.wav"]
);

const cls = ARRAY_INDEX.classes["CurveSheet"];
const getField = (name: string): GdFieldDef => {
  const f = cls.allFields.find((x) => x.name === name);
  if (!f) throw new Error(`Missing field ${name}`);
  return f;
};

describe("flattenedArrayOps eligibility & auto-expansion", () => {
  it("opens flattening strictly for single-cell editable Array[T] types and rejects complex arrays", () => {
    const allowed = [
      "int_arr",
      "float_arr",
      "bool_arr",
      "str_arr",
      "sn_arr",
      "enum_arr",
      "vec2_arr",
      "vec2i_arr",
      "color_arr",
      "tex_arr",
      "audio_arr",
    ];
    for (const name of allowed) {
      expect(isFlattenableSimpleArrayField(getField(name))).toBe(true);
    }

    const rejected = [
      "sub_arr",
      "nested_arr",
      "dict_arr",
      "vec3_arr",
      "untyped_arr",
    ];
    for (const name of rejected) {
      expect(isFlattenableSimpleArrayField(getField(name))).toBe(false);
    }
  });

  it("auto-expands out-of-bounds writes filling skipped slots with type T defaults and serializes cleanly", () => {
    const baseRaw = `[gd_resource type="Resource" script_class="CurveSheet" load_steps=2 format=3]

[ext_resource type="Script" uid="uid://curvesheet" path="res://scripts/curve_sheet.gd" id="1_cs"]

[resource]
script = ExtResource("1_cs")
float_arr = Array[float]([1.5])
`;
    const doc = parseTres(baseRaw);
    const floatField = getField("float_arr");

    setFlattenedArrayElement(
      doc,
      floatField,
      3,
      { kind: "float", value: 4.25 },
      ARRAY_INDEX
    );

    expect(getEffectiveArrayItems(doc, floatField)).toEqual([
      { kind: "float", value: 1.5, raw: "1.5" },
      { kind: "float", value: 0 },
      { kind: "float", value: 0 },
      { kind: "float", value: 4.25 },
    ]);

    const serialized = serializeTres(doc);
    expect(serialized).toContain("float_arr = Array[float]([1.5, 0.0, 0.0, 4.25])");

    // Enum array fills skipped slots with first enum value (COMMON = 1)
    const enumField = getField("enum_arr");
    setFlattenedArrayElement(
      doc,
      enumField,
      2,
      { kind: "int", value: 3 },
      ARRAY_INDEX
    );
    expect(getEffectiveArrayItems(doc, enumField)).toEqual([
      { kind: "int", value: 1 },
      { kind: "int", value: 1 },
      { kind: "int", value: 3 },
    ]);

    expect(
      computeFlattenedArrayMaxLength([parseTres(baseRaw), doc], floatField)
    ).toBe(4);
  });

  it("registers ext_resource in draft.extResources before writing into Array[ext_resource]", () => {
    const raw = `[gd_resource type="Resource" script_class="CurveSheet" load_steps=2 format=3]

[ext_resource type="Script" uid="uid://curvesheet" path="res://scripts/curve_sheet.gd" id="1_cs"]

[resource]
script = ExtResource("1_cs")
`;
    const doc = parseTres(raw);
    const texField = getField("tex_arr");

    // Simulate ExtResourcePicker selection on index [1] of empty Array[Texture2D]
    const extId = ensureExtResource(doc, "res://icons/a.png", "Texture2D", ARRAY_INDEX);
    setFlattenedArrayElement(
      doc,
      texField,
      1,
      { kind: "ext_resource", id: extId },
      ARRAY_INDEX
    );

    const items = getEffectiveArrayItems(doc, texField);
    expect(items).toEqual([
      { kind: "null" },
      { kind: "ext_resource", id: extId },
    ]);
    expect(doc.extResources.some((e) => e.id === extId && e.path === "res://icons/a.png")).toBe(true);

    const serialized = serializeTres(doc);
    expect(serialized).toContain('path="res://icons/a.png"');
    expect(serialized).toContain(`tex_arr = Array[Texture2D]([null, ExtResource("${extId}")])`);
  });
});

describe("flattenedArrayOps dirty tracking, non-shifting clear, parent-child guard, and block paste", () => {
  it("tracks per-index dirty state including expanded slots and collapsed group dirty indicator", () => {
    const raw = `[gd_resource type="Resource" script_class="CurveSheet" load_steps=2 format=3]

[ext_resource type="Script" uid="uid://curvesheet" path="res://scripts/curve_sheet.gd" id="1_cs"]

[resource]
script = ExtResource("1_cs")
int_arr = Array[int]([10, 20])
`;
    const baseline = parseTres(raw);
    const current = cloneTresDocument(baseline);
    const intField = getField("int_arr");

    // Expand to index 3 -> index 2 (auto-filled 0) and index 3 (99) are newly added -> dirty; 0 & 1 stay clean
    setFlattenedArrayElement(current, intField, 3, { kind: "int", value: 99 }, ARRAY_INDEX);
    expect(isFlattenedArrayElementDirty(baseline, current, intField, 0, ARRAY_INDEX)).toBe(false);
    expect(isFlattenedArrayElementDirty(baseline, current, intField, 1, ARRAY_INDEX)).toBe(false);
    expect(isFlattenedArrayElementDirty(baseline, current, intField, 2, ARRAY_INDEX)).toBe(true);
    expect(isFlattenedArrayElementDirty(baseline, current, intField, 3, ARRAY_INDEX)).toBe(true);
    expect(isFlattenedArrayElementDirty(baseline, current, intField, 4, ARRAY_INDEX)).toBe(false);

    const dirtyFields = computeRowDirtyState(baseline, current, false, ARRAY_INDEX, cls).dirtyFields;
    expect(dirtyFields).toEqual(["int_arr"]);
    expect(
      isGroupDirtyForRow(dirtyFields, {
        parentArrayFieldName: "int_arr",
        fieldNames: ["[0]", "[1]", "[2]", "[3]"],
      })
    ).toBe(true);
  });

  it("resets existing array slot to type T default on Delete without shifting subsequent indices, and skips blank slots", () => {
    const raw = `[gd_resource type="Resource" script_class="CurveSheet" load_steps=2 format=3]

[ext_resource type="Script" uid="uid://curvesheet" path="res://scripts/curve_sheet.gd" id="1_cs"]

[resource]
script = ExtResource("1_cs")
int_arr = Array[int]([10, 20, 30])
`;
    const doc = parseTres(raw);
    const intField = getField("int_arr");
    const elem1 = createArrayElementFieldDef(intField, 1);
    const elem5 = createArrayElementFieldDef(intField, 5); // out-of-bounds blank slot

    const res = executeBatchClear(
      new Map([["res://a.tres", doc]]),
      [
        {
          rowResPath: "res://a.tres",
          field: elem1,
          parentArrayField: intField,
          arrayIndex: 1,
        },
        {
          rowResPath: "res://a.tres",
          field: elem5,
          parentArrayField: intField,
          arrayIndex: 5,
        },
      ],
      ARRAY_INDEX
    );

    expect(res.clearedCount).toBe(1);
    expect(res.alreadyClearedCount).toBe(1);
    expect(res.updates).toHaveLength(1);
    // Index 1 reset to 0, index 2 stays at index 2 (NOT shifted!)
    expect(getEffectiveArrayItems(res.updates[0].nextDoc, intField)).toEqual([
      { kind: "int", value: 10 },
      { kind: "int", value: 0 },
      { kind: "int", value: 30 },
    ]);

    // Reset respects script-declared array element default (seeded_arr = [10, 20])
    const seededField = getField("seeded_arr");
    const seededDoc = parseTres(`[gd_resource type="Resource" script_class="CurveSheet" format=3]\n\n[resource]\nseeded_arr = Array[int]([10, 99, 77])\n`);
    const resetRes = executeBatchReset(
      new Map([["res://s.tres", seededDoc]]),
      [
        {
          rowResPath: "res://s.tres",
          field: createArrayElementFieldDef(seededField, 1),
          parentArrayField: seededField,
          arrayIndex: 1,
        },
        {
          rowResPath: "res://s.tres",
          field: createArrayElementFieldDef(seededField, 2),
          parentArrayField: seededField,
          arrayIndex: 2,
        },
      ],
      ARRAY_INDEX
    );
    expect(getEffectiveArrayItems(resetRes.updates[0].nextDoc, seededField)).toEqual([
      { kind: "int", value: 10 },
      { kind: "int", value: 20 },
      { kind: "int", value: 0 },
    ]);
  });

  it("skips child array slots when the parent array header is in the same batch Delete (parent-child conflict guard)", () => {
    const raw = `[gd_resource type="Resource" script_class="CurveSheet" format=3]

[resource]
int_arr = Array[int]([10, 20, 30])
`;
    const doc = parseTres(raw);
    const intField = getField("int_arr");

    // Put child targets BEFORE parent header target to verify order-independent guard!
    const res = executeBatchClear(
      new Map([["res://a.tres", doc]]),
      [
        {
          rowResPath: "res://a.tres",
          field: createArrayElementFieldDef(intField, 0),
          parentArrayField: intField,
          arrayIndex: 0,
        },
        {
          rowResPath: "res://a.tres",
          field: createArrayElementFieldDef(intField, 1),
          parentArrayField: intField,
          arrayIndex: 1,
        },
        {
          rowResPath: "res://a.tres",
          field: intField,
        },
      ],
      ARRAY_INDEX
    );

    expect(res.clearedCount).toBe(1);
    expect(res.updates).toHaveLength(1);
    // Whole array cleared cleanly (key removed -> effective [])
    expect(getEffectiveArrayItems(res.updates[0].nextDoc, intField)).toEqual([]);
  });

  it("auto-expands and remaps ext_resources when batch-pasting into flattened Array[T] cells", () => {
    const srcRaw = `[gd_resource type="Resource" script_class="CurveSheet" load_steps=2 format=3]

[ext_resource type="Texture2D" uid="uid://iconb" path="res://icons/b.png" id="9_src"]

[resource]
tex_arr = Array[Texture2D]([ExtResource("9_src")])
`;
    const dstRaw = `[gd_resource type="Resource" script_class="CurveSheet" load_steps=1 format=3]

[resource]
`;
    const srcDoc = parseTres(srcRaw);
    const dstDoc = parseTres(dstRaw);
    const texField = getField("tex_arr");
    const srcElemField = createArrayElementFieldDef(texField, 0);
    const entry = copyCellToClipboard(
      srcDoc,
      srcElemField,
      getEffectiveArrayItems(srcDoc, texField)[0],
      ARRAY_INDEX,
      "src.tres"
    )!;
    expect(entry).not.toBeNull();

    const pasteRes = executeBatchPaste(
      new Map([["res://dst.tres", dstDoc]]),
      [
        {
          rowResPath: "res://dst.tres",
          field: createArrayElementFieldDef(texField, 2),
          parentArrayField: texField,
          arrayIndex: 2,
          entry,
        },
      ],
      ARRAY_INDEX
    );

    expect(pasteRes.pastedCount).toBe(1);
    expect(pasteRes.updates).toHaveLength(1);
    const nextDoc = pasteRes.updates[0].nextDoc;
    const nextItems = getEffectiveArrayItems(nextDoc, texField);
    expect(nextItems).toHaveLength(3);
    expect(nextItems[0]).toEqual({ kind: "null" });
    expect(nextItems[1]).toEqual({ kind: "null" });
    expect(nextItems[2].kind).toBe("ext_resource");
    if (nextItems[2].kind === "ext_resource") {
      const registered = nextDoc.extResources.find((e) => e.id === nextItems[2].id);
      expect(registered?.path).toBe("res://icons/b.png");
    }

    // Verify getArrayElementDefaultValue covers all simple types cleanly
    expect(getArrayElementDefaultValue(getField("bool_arr"), ARRAY_INDEX)).toEqual({
      kind: "bool",
      value: false,
    });
    expect(getArrayElementDefaultValue(getField("str_arr"), ARRAY_INDEX)).toEqual({
      kind: "string",
      value: "",
    });
    expect(getArrayElementDefaultValue(getField("color_arr"), ARRAY_INDEX)).toEqual({
      kind: "color",
      r: 0,
      g: 0,
      b: 0,
      a: 1,
    });
  });

  it("pops trailing slots on Delete (even when already default/empty/null) and pops contiguous tail ranges back-to-front", () => {
    const intField = getField("int_arr");
    const strField = getField("str_arr");
    const texField = getField("tex_arr");

    // 1. Single trailing slot pop on int_arr
    const doc1 = parseTres(
      `[gd_resource type="Resource" script_class="CurveSheet" format=3]\n\n[resource]\nint_arr = Array[int]([10, 20, 30])\n`
    );
    const tailRes = executeBatchClear(
      new Map([["res://a.tres", doc1]]),
      [
        {
          rowResPath: "res://a.tres",
          field: createArrayElementFieldDef(intField, 2),
          parentArrayField: intField,
          arrayIndex: 2,
        },
      ],
      ARRAY_INDEX
    );
    expect(tailRes.clearedCount).toBe(1);
    expect(getEffectiveArrayItems(tailRes.updates[0].nextDoc, intField)).toEqual([
      { kind: "int", value: 10 },
      { kind: "int", value: 20 },
    ]);

    // 2. Trailing slot pop even when value is already empty string "" or null
    const docStr = parseTres(
      `[gd_resource type="Resource" script_class="CurveSheet" format=3]\n\n[resource]\nstr_arr = Array[String](["hero", ""])\ntex_arr = Array[Texture2D]([null])\n`
    );
    const tailEmptyRes = executeBatchClear(
      new Map([["res://s.tres", docStr]]),
      [
        {
          rowResPath: "res://s.tres",
          field: createArrayElementFieldDef(strField, 1),
          parentArrayField: strField,
          arrayIndex: 1,
        },
        {
          rowResPath: "res://s.tres",
          field: createArrayElementFieldDef(texField, 0),
          parentArrayField: texField,
          arrayIndex: 0,
        },
      ],
      ARRAY_INDEX
    );
    expect(tailEmptyRes.clearedCount).toBe(2);
    expect(
      getEffectiveArrayItems(tailEmptyRes.updates[0].nextDoc, strField)
    ).toEqual([{ kind: "string", value: "hero" }]);
    expect(
      getEffectiveArrayItems(tailEmptyRes.updates[0].nextDoc, texField)
    ).toEqual([]);

    // 3. Contiguous selection reaching tail [1, 2, 3] passed in ascending order still pops 3 -> 2 -> 1
    const docRange = parseTres(
      `[gd_resource type="Resource" script_class="CurveSheet" format=3]\n\n[resource]\nint_arr = Array[int]([10, 20, 30, 40])\n`
    );
    const rangeRes = executeBatchClear(
      new Map([["res://r.tres", docRange]]),
      [1, 2, 3].map((idx) => ({
        rowResPath: "res://r.tres",
        field: createArrayElementFieldDef(intField, idx),
        parentArrayField: intField,
        arrayIndex: idx,
      })),
      ARRAY_INDEX
    );
    expect(rangeRes.clearedCount).toBe(3);
    expect(
      getEffectiveArrayItems(rangeRes.updates[0].nextDoc, intField)
    ).toEqual([{ kind: "int", value: 10 }]);

    // 4. Non-contiguous selection [0, 2] on [10, 20, 30]: pops 2 (tail), resets 0 (middle) without shifting 1
    const docMixed = parseTres(
      `[gd_resource type="Resource" script_class="CurveSheet" format=3]\n\n[resource]\nint_arr = Array[int]([10, 20, 30])\n`
    );
    const mixedRes = executeBatchClear(
      new Map([["res://m.tres", docMixed]]),
      [0, 2].map((idx) => ({
        rowResPath: "res://m.tres",
        field: createArrayElementFieldDef(intField, idx),
        parentArrayField: intField,
        arrayIndex: idx,
      })),
      ARRAY_INDEX
    );
    expect(mixedRes.clearedCount).toBe(2);
    expect(
      getEffectiveArrayItems(mixedRes.updates[0].nextDoc, intField)
    ).toEqual([
      { kind: "int", value: 0 },
      { kind: "int", value: 20 },
    ]);
  });

  it("removes single array element and removes an index across all files atomically", () => {
    const intField = getField("int_arr");
    const docA = parseTres(
      `[gd_resource type="Resource" script_class="CurveSheet" format=3]\n\n[resource]\nint_arr = Array[int]([10, 20, 30])\n`
    );
    const docB = parseTres(
      `[gd_resource type="Resource" script_class="CurveSheet" format=3]\n\n[resource]\nint_arr = Array[int]([99])\n`
    );
    const docC = parseTres(
      `[gd_resource type="Resource" script_class="CurveSheet" format=3]\n\n[resource]\nint_arr = Array[int]([1, 2])\n`
    );

    // Single cell middle removal shifts subsequent items forward
    const singleDraft = cloneTresDocument(docA);
    expect(removeFlattenedArrayElement(singleDraft, intField, 1, ARRAY_INDEX)).toBe(true);
    expect(getEffectiveArrayItems(singleDraft, intField)).toEqual([
      { kind: "int", value: 10 },
      { kind: "int", value: 30 },
    ]);
    expect(removeFlattenedArrayElement(singleDraft, intField, 5, ARRAY_INDEX)).toBe(false);

    // Whole-row index [1] removal affects docA & docC, skips shorter docB
    const updates = removeFlattenedArrayIndexAcrossDocs(
      new Map([
        ["res://a.tres", docA],
        ["res://b.tres", docB],
        ["res://c.tres", docC],
      ]),
      intField,
      1,
      ARRAY_INDEX
    );
    expect(updates.map((u) => u.rowResPath)).toEqual([
      "res://a.tres",
      "res://c.tres",
    ]);
    expect(getEffectiveArrayItems(updates[0].nextDoc, intField)).toEqual([
      { kind: "int", value: 10 },
      { kind: "int", value: 30 },
    ]);
    expect(getEffectiveArrayItems(updates[1].nextDoc, intField)).toEqual([
      { kind: "int", value: 1 },
    ]);
  });

  it("Shift+Delete batch removes single, same-column multi-selected (descending splice), cross-file items atomically and ignores blank slots", () => {
    const intField = getField("int_arr");
    const strField = getField("str_arr");
    const docA = parseTres(
      `[gd_resource type="Resource" script_class="CurveSheet" format=3]\n\n[resource]\nint_arr = Array[int]([10, 20, 30, 40, 50])\nstr_arr = Array[String](["a", "b"])\n`
    );
    const docB = parseTres(
      `[gd_resource type="Resource" script_class="CurveSheet" format=3]\n\n[resource]\nint_arr = Array[int]([100, 200])\n`
    );

    // 1. Same-column multi-select passed in ascending order + duplicates + cross-file + blank out-of-bounds slots
    const res = executeBatchRemoveFlattenedArrayElements(
      new Map([
        ["res://a.tres", docA],
        ["res://b.tres", docB],
      ]),
      [
        { rowResPath: "res://a.tres", parentArrayField: intField, arrayIndex: 1 },
        { rowResPath: "res://a.tres", parentArrayField: intField, arrayIndex: 3 },
        { rowResPath: "res://a.tres", parentArrayField: intField, arrayIndex: 1 }, // duplicate ignored
        { rowResPath: "res://a.tres", parentArrayField: intField, arrayIndex: 9 }, // blank slot
        { rowResPath: "res://a.tres", parentArrayField: strField, arrayIndex: 0 },
        { rowResPath: "res://b.tres", parentArrayField: intField, arrayIndex: 0 },
        { rowResPath: "res://b.tres", parentArrayField: intField, arrayIndex: 5 }, // blank slot
      ],
      ARRAY_INDEX
    );

    expect(res.removedCount).toBe(4);
    expect(res.skippedBlankCount).toBe(2);
    // Single atomic update per file
    expect(res.updates).toHaveLength(2);
    const updA = res.updates.find((u) => u.rowResPath === "res://a.tres")!;
    const updB = res.updates.find((u) => u.rowResPath === "res://b.tres")!;
    expect(getEffectiveArrayItems(updA.nextDoc, intField)).toEqual([
      { kind: "int", value: 10 },
      { kind: "int", value: 30 },
      { kind: "int", value: 50 },
    ]);
    expect(getEffectiveArrayItems(updA.nextDoc, strField)).toEqual([
      { kind: "string", value: "b" },
    ]);
    expect(updA.dirtyFieldNames.sort()).toEqual(["int_arr", "str_arr"]);
    expect(getEffectiveArrayItems(updB.nextDoc, intField)).toEqual([
      { kind: "int", value: 200 },
    ]);

    // 2. Pure blank slots produce zero updates and zero mutations
    const blankOnly = executeBatchRemoveFlattenedArrayElements(
      new Map([["res://b.tres", docB]]),
      [
        { rowResPath: "res://b.tres", parentArrayField: intField, arrayIndex: 2 },
        { rowResPath: "res://b.tres", parentArrayField: intField, arrayIndex: 4 },
      ],
      ARRAY_INDEX
    );
    expect(blankOnly.removedCount).toBe(0);
    expect(blankOnly.skippedBlankCount).toBe(2);
    expect(blankOnly.updates).toHaveLength(0);
  });
});
