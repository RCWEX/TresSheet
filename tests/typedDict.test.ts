import { describe, expect, it } from "vitest";
import { buildGdProjectIndex } from "../src/godot/gdParser";
import { parseTres, parseTresValue } from "../src/godot/tresParser";
import { serializeTres } from "../src/godot/tresSerializer";
import {
  buildTypedDictValue,
  cloneTresDocument,
  createSubResourceForClass,
  ensureExtResource,
  setPropertyInList,
} from "../src/godot/subResourceOps";
import {
  appendFlattenedDictEntry,
  areDictKeysEqual,
  collectSheetStringDictKeys,
  computeDictEntryColumnTracks,
  computeFlattenedDictMaxLength,
  createDictEntryFieldDef,
  deleteFlattenedDictEntryAtIndex,
  executeBatchFillMissingEnumDictKeys,
  fillMissingEnumDictKeys,
  filterDictKeySuggestions,
  generateNextUniqueDictKey,
  getDictColumnWeightTier,
  getDictKeyMaxCount,
  getEffectiveDictEntries,
  getMissingEnumDictKeys,
  hasDuplicateDictKey,
  hasDuplicateExtResourceDictKey,
  isDrawerDictField,
  isFlattenableDictField,
  truncateDictPreviewText,
  updateFlattenedDictEntryKey,
  updateFlattenedDictEntryValue,
  upsertFlattenedDictEntry,
} from "../src/godot/typedDictOps";
import {
  computeRowDirtyState,
  isFlattenedDictSlotDirty,
  isGroupDirtyForRow,
} from "../src/godot/dirtyState";
import { executeBatchClear, executeBatchReset } from "../src/godot/cellReset";
import {
  checkCellPasteCompatibility,
  copyCellToClipboard,
  copyDictEntryToClipboard,
  executeBatchPaste,
  pasteCellFromClipboard,
} from "../src/godot/cellClipboard";
import { GdFieldDef } from "../src/godot/types";

const DICT_INDEX = buildGdProjectIndex(
  [
    {
      resPath: "res://scripts/defs.gd",
      uid: "uid://defs001",
      content: `class_name GameDefs
extends RefCounted

enum ResourceType {
	GOLD = 0,
	WOOD = 1,
	STONE = 2,
}

enum ElementType {
	FIRE = 10,
	ICE = 20,
}
`,
    },
    {
      resPath: "res://scripts/item_data.gd",
      uid: "uid://itemdata001",
      content: `class_name ItemData
extends Resource

@export var item_name: String = ""
@export var weight: float = 1.0
`,
    },
    {
      resPath: "res://scripts/buff_effect.gd",
      uid: "uid://buff001",
      content: `class_name BuffEffect
extends Resource

@export var power: int = 5
@export var duration: float = 3.0
`,
    },
    {
      resPath: "res://scripts/base_entity.gd",
      uid: "uid://baseentity001",
      content: `class_name BaseEntity
extends Resource

enum BaseStat { HP = 0, ATK = 1 }

@export var inherited_stats: Dictionary[BaseStat, int] = {}
`,
    },
    {
      resPath: "res://scripts/dict_sheet.gd",
      uid: "uid://dictsheet001",
      content: `class_name DictSheet
extends BaseEntity

enum LocalTag { ALPHA = 1, BETA = 2 }

@export var costs: Dictionary[GameDefs.ResourceType, int] = {}
@export var seeded_costs: Dictionary[GameDefs.ResourceType, int] = {
	GameDefs.ResourceType.GOLD: 100, # trailing comment
	GameDefs.ResourceType.WOOD: 50,
}
@export var enum_float: Dictionary[GameDefs.ResourceType, float] = {}
@export var enum_bool: Dictionary[GameDefs.ResourceType, bool] = {}
@export var enum_str: Dictionary[GameDefs.ResourceType, String] = {
	GameDefs.ResourceType.GOLD: "brace {ok} text",
}
@export var enum_tex: Dictionary[GameDefs.ResourceType, Texture2D] = {}
@export var enum_enum: Dictionary[GameDefs.ResourceType, LocalTag] = {}
@export var parent_enum_dict: Dictionary[BaseStat, float] = {}
@export var str_int: Dictionary[String, int] = {}
@export var int_str: Dictionary[int, String] = {}
@export var bool_int: Dictionary[bool, int] = {}
@export var item_key_dict: Dictionary[ItemData, int] = {}
@export var tex_key_dict: Dictionary[Texture2D, float] = {}
@export var enum_buff: Dictionary[GameDefs.ResourceType, BuffEffect] = {}
@export var str_buff: Dictionary[String, BuffEffect] = {}
@export var enum_arr: Dictionary[GameDefs.ResourceType, Array] = {}
@export var enum_vec3: Dictionary[GameDefs.ResourceType, Vector3] = {}
@export var untyped_dict: Dictionary = {}
`,
    },
  ],
  {
    "res://icons/gold.png": "uid://icongold",
    "res://icons/wood.png": "uid://iconwood",
    "res://items/sword.tres": "uid://itemsword",
    "res://items/shield.tres": "uid://itemshield",
  },
  [
    "res://icons/gold.png",
    "res://icons/wood.png",
    "res://items/sword.tres",
    "res://items/shield.tres",
  ],
  {
    "res://items/sword.tres": "ItemData",
    "res://items/shield.tres": "ItemData",
  }
);

const cls = DICT_INDEX.classes["DictSheet"];
const getField = (name: string): GdFieldDef => {
  const f = cls.allFields.find((x) => x.name === name);
  if (!f) throw new Error(`Missing field ${name}`);
  return f;
};

describe("gdParser — Godot 4.4+ Dictionary[K, V] metadata & multiline defaults", () => {
  it("parses key/value kinds, cross-script & inherited enums, resources, and preserves untyped Dictionary as readonly", () => {
    const costs = getField("costs");
    expect(costs.kind).toBe("dictionary");
    expect(costs.keyKind).toBe("enum");
    expect(costs.keyEnumRef).toBe("GameDefs.ResourceType");
    expect(costs.valueKind).toBe("int");
    expect(costs.defaultValue).toEqual({ kind: "dict", entries: [] });

    const enumEnum = getField("enum_enum");
    expect(enumEnum.keyKind).toBe("enum");
    expect(enumEnum.keyEnumRef).toBe("GameDefs.ResourceType");
    expect(enumEnum.valueKind).toBe("enum");
    expect(enumEnum.valueEnumRef).toBe("DictSheet.LocalTag");

    const parentEnum = getField("parent_enum_dict");
    expect(parentEnum.keyKind).toBe("enum");
    expect(parentEnum.keyEnumRef).toBe("BaseEntity.BaseStat");
    expect(parentEnum.valueKind).toBe("float");

    const itemKey = getField("item_key_dict");
    expect(itemKey.keyKind).toBe("sub_resource");
    expect(itemKey.keyResourceType).toBe("ItemData");
    expect(itemKey.valueKind).toBe("int");

    const enumTex = getField("enum_tex");
    expect(enumTex.valueKind).toBe("ext_resource");
    expect(enumTex.valueResourceType).toBe("Texture2D");

    const enumBuff = getField("enum_buff");
    expect(enumBuff.valueKind).toBe("sub_resource");
    expect(enumBuff.valueResourceType).toBe("BuffEffect");

    // Untyped Dictionary stays readonly for backward compatibility
    const untyped = getField("untyped_dict");
    expect(untyped.kind).toBe("readonly");
  });

  it("parses multiline default dictionaries with trailing commas, comments, and braces inside strings", () => {
    const seeded = getField("seeded_costs");
    expect(seeded.defaultValue).toEqual({
      kind: "dict",
      entries: [
        { key: { kind: "int", value: 0 }, value: { kind: "int", value: 100 } },
        { key: { kind: "int", value: 1 }, value: { kind: "int", value: 50 } },
      ],
    });

    const enumStr = getField("enum_str");
    expect(enumStr.defaultValue).toEqual({
      kind: "dict",
      entries: [
        {
          key: { kind: "int", value: 0 },
          value: { kind: "string", value: "brace {ok} text" },
        },
      ],
    });
  });
});

describe("tresParser & tresSerializer — Dictionary[K, V] lossless roundtrip & arbitrary keys", () => {
  it("parses single-line, multi-line, trailing-comma, empty typed_dict, bare dict, and arbitrary TresValue keys", () => {
    expect(parseTresValue("Dictionary[int, int]({})")).toEqual({
      kind: "typed_dict",
      keyType: { kind: "builtin", name: "int" },
      valueType: { kind: "builtin", name: "int" },
      entries: [],
    });

    const multiline = parseTresValue(`Dictionary[int, String]({
      -5: "neg",
      0: "zero",
      42: "answer",
    })`);
    expect(multiline).toEqual({
      kind: "typed_dict",
      keyType: { kind: "builtin", name: "int" },
      valueType: { kind: "builtin", name: "String" },
      entries: [
        { key: { kind: "int", value: -5 }, value: { kind: "string", value: "neg" } },
        { key: { kind: "int", value: 0 }, value: { kind: "string", value: "zero" } },
        { key: { kind: "int", value: 42 }, value: { kind: "string", value: "answer" } },
      ],
    });

    // Arbitrary TresValue key kinds (float, bool, StringName, Vector2, Vector2i, Color, ExtResource, null)
    const variedKeys = parseTresValue(
      `Dictionary[Variant, int]({1.5: 1, true: 2, &"sn": 3, Vector2(1, 2): 4, Vector2i(-1, 3): 5, Color(1, 0, 0, 1): 6, ExtResource("2_item"): 7, null: 8})`
    );
    expect(variedKeys.kind).toBe("typed_dict");
    if (variedKeys.kind === "typed_dict") {
      expect(variedKeys.entries.map((e) => e.key.kind)).toEqual([
        "float",
        "bool",
        "string_name",
        "vector2",
        "vector2i",
        "color",
        "ext_resource",
        "null",
      ]);
    }
  });

  it("serializes custom Resource keys/values with script ExtResource wrappers, GC's orphaned SubResources, and recalculates load_steps", () => {
    const raw = `[gd_resource type="Resource" script_class="DictSheet" load_steps=2 format=3]

[ext_resource type="Script" uid="uid://dictsheet001" path="res://scripts/dict_sheet.gd" id="1_ds"]

[resource]
script = ExtResource("1_ds")
`;
    const doc = parseTres(raw);
    const itemKeyField = getField("item_key_dict");
    const enumBuffField = getField("enum_buff");

    // 1. Dictionary[ItemData, int] registers ItemData script + sword.tres ext_resource
    const swordExtId = ensureExtResource(
      doc,
      "res://items/sword.tres",
      "Resource",
      DICT_INDEX
    );
    setPropertyInList(
      doc.resource.properties,
      "item_key_dict",
      buildTypedDictValue(
        doc,
        itemKeyField,
        [{ key: { kind: "ext_resource", id: swordExtId }, value: { kind: "int", value: 3 } }],
        DICT_INDEX
      )
    );

    // 2. Dictionary[ResourceType, BuffEffect] registers BuffEffect script + inline SubResource
    const buffSub = createSubResourceForClass(doc, "BuffEffect", DICT_INDEX);
    setPropertyInList(buffSub.properties, "power", { kind: "int", value: 25 });
    setPropertyInList(
      doc.resource.properties,
      "enum_buff",
      buildTypedDictValue(
        doc,
        enumBuffField,
        [{ key: { kind: "int", value: 0 }, value: { kind: "sub_resource", id: buffSub.id } }],
        DICT_INDEX
      )
    );

    const out = serializeTres(doc, { pruneUnusedExtResources: true });
    const reparsed = parseTres(out);

    const itemScriptExt = reparsed.extResources.find(
      (e) => e.path === "res://scripts/item_data.gd"
    );
    const buffScriptExt = reparsed.extResources.find(
      (e) => e.path === "res://scripts/buff_effect.gd"
    );
    expect(itemScriptExt).toBeDefined();
    expect(buffScriptExt).toBeDefined();
    expect(out).toContain(
      `item_key_dict = Dictionary[ExtResource("${itemScriptExt!.id}"), int]({ExtResource("${swordExtId}"): 3})`
    );
    expect(out).toContain(
      `enum_buff = Dictionary[int, ExtResource("${buffScriptExt!.id}")]({0: SubResource("${buffSub.id}")})`
    );
    expect(reparsed.subResources).toHaveLength(1);
    expect(reparsed.header.loadSteps).toBe(
      reparsed.extResources.length + reparsed.subResources.length + 1
    );

    // 3. Deleting the entry GCs the orphaned SubResource cleanly
    expect(deleteFlattenedDictEntryAtIndex(reparsed, enumBuffField, 0, DICT_INDEX)).toBe(true);
    expect(reparsed.subResources).toHaveLength(0);
    const outAfterDel = serializeTres(reparsed);
    expect(outAfterDel).toContain(
      `enum_buff = Dictionary[int, ExtResource("${buffScriptExt!.id}")]({})`
    );
    expect(parseTres(outAfterDel).subResources).toHaveLength(0);
  });
});

describe("typedDictOps — unified flattening gate, finite key caps, uniqueness guards, dynamic width tracks & clipboard", () => {
  it("opens unified entry-by-entry flattening for ALL strongly-typed Dictionary[K, V] and computes finite key caps", () => {
    const simpleDictNames = [
      "costs",
      "seeded_costs",
      "enum_float",
      "enum_bool",
      "enum_str",
      "enum_tex",
      "enum_enum",
      "parent_enum_dict",
      "inherited_stats",
      "str_int",
      "int_str",
      "bool_int",
      "item_key_dict",
      "tex_key_dict",
    ];
    for (const name of simpleDictNames) {
      expect(isFlattenableDictField(getField(name))).toBe(true);
      expect(isDrawerDictField(getField(name))).toBe(false);
    }

    const complexDictNames = ["enum_buff", "str_buff", "enum_arr", "enum_vec3"];
    for (const name of complexDictNames) {
      expect(isFlattenableDictField(getField(name))).toBe(true);
      expect(isDrawerDictField(getField(name))).toBe(true);
    }

    // Untyped Dictionary stays readonly and is NOT flattenable
    expect(isFlattenableDictField(getField("untyped_dict"))).toBe(false);

    // Finite key space upper bounds: enum -> member count, bool -> 2, unbounded -> null
    expect(getDictKeyMaxCount(getField("costs"), DICT_INDEX)).toBe(3);
    expect(getDictKeyMaxCount(getField("enum_tex"), DICT_INDEX)).toBe(3);
    expect(getDictKeyMaxCount(getField("enum_buff"), DICT_INDEX)).toBe(3);
    expect(getDictKeyMaxCount(getField("parent_enum_dict"), DICT_INDEX)).toBe(2);
    expect(getDictKeyMaxCount(getField("inherited_stats"), DICT_INDEX)).toBe(2);
    expect(getDictKeyMaxCount(getField("bool_int"), DICT_INDEX)).toBe(2);
    expect(getDictKeyMaxCount(getField("str_int"), DICT_INDEX)).toBeNull();
    expect(getDictKeyMaxCount(getField("int_str"), DICT_INDEX)).toBeNull();
    expect(getDictKeyMaxCount(getField("item_key_dict"), DICT_INDEX)).toBeNull();
    expect(getDictKeyMaxCount(getField("untyped_dict"), DICT_INDEX)).toBeNull();
  });

  it("allocates dynamic dual-column width tracks by natural field type tiers", () => {
    expect(getDictColumnWeightTier("bool")).toBe("bool");
    expect(getDictColumnWeightTier("int")).toBe(1);
    expect(getDictColumnWeightTier("float")).toBe(1);
    expect(getDictColumnWeightTier("String")).toBe(2);
    expect(getDictColumnWeightTier("enum")).toBe(2);
    expect(getDictColumnWeightTier("Color")).toBe(2);
    expect(getDictColumnWeightTier("Vector2")).toBe(3);
    expect(getDictColumnWeightTier("ext_resource")).toBe(3);
    expect(getDictColumnWeightTier("sub_resource")).toBe(3);

    // bool takes shrink-0 auto width
    expect(computeDictEntryColumnTracks("bool", "String")).toEqual([
      "auto",
      "minmax(0, 1fr)",
    ]);
    expect(computeDictEntryColumnTracks("enum", "bool")).toEqual([
      "minmax(0, 1fr)",
      "auto",
    ]);
    expect(computeDictEntryColumnTracks("bool", "bool")).toEqual([
      "auto",
      "auto",
    ]);

    // Same tier -> balanced 50% / 50%
    expect(computeDictEntryColumnTracks("int", "int")).toEqual([
      "minmax(0, 1fr)",
      "minmax(0, 1fr)",
    ]);
    expect(computeDictEntryColumnTracks("enum", "String")).toEqual([
      "minmax(0, 1fr)",
      "minmax(0, 1fr)",
    ]);

    // Narrow + Wide (`int : Vector2`) tightens narrow side (~24%) and gives wide side 76%+
    expect(computeDictEntryColumnTracks("int", "Vector2")).toEqual([
      "clamp(34px, 24%, 56px)",
      "minmax(0, 1fr)",
    ]);

    // Wide + Narrow (`EquipmentData : int`) tightens narrow value (~26%) and gives resource name 74%+
    expect(computeDictEntryColumnTracks("sub_resource", "int")).toEqual([
      "minmax(0, 1fr)",
      "clamp(34px, 26%, 58px)",
    ]);

    // Medium + Wide (`UnitRole : Texture2D`) -> 2fr : 3fr
    expect(computeDictEntryColumnTracks("enum", "ext_resource")).toEqual([
      "minmax(0, 2fr)",
      "minmax(0, 3fr)",
    ]);
  });

  it("enforces key uniqueness by resolved res:// path (not local ID) and exhausts enum/bool keys cleanly", () => {
    const docA = parseTres(`[gd_resource type="Resource" script_class="DictSheet" format=3]

[ext_resource type="Resource" path="res://items/sword.tres" id="2_aaa"]

[resource]
`);
    const docB = parseTres(`[gd_resource type="Resource" script_class="DictSheet" format=3]

[ext_resource type="Resource" path="res://items/sword.tres" id="9_zzz"]

[resource]
`);

    // Same res:// path with different local ext_resource IDs are equal keys!
    expect(
      areDictKeysEqual(
        { kind: "ext_resource", id: "2_aaa" },
        docA,
        { kind: "ext_resource", id: "9_zzz" },
        docB
      )
    ).toBe(true);

    // Pre-check duplicate ext_resource key by res:// path BEFORE mutating doc or registering ext_resource
    const entries = [
      { key: { kind: "ext_resource" as const, id: "2_aaa" }, value: { kind: "int" as const, value: 1 } },
      { key: { kind: "null" as const }, value: { kind: "int" as const, value: 2 } },
    ];
    expect(
      hasDuplicateExtResourceDictKey(entries, 1, "res://items/sword.tres", docA)
    ).toBe(true);
    expect(
      hasDuplicateExtResourceDictKey(entries, 1, "res://items/shield.tres", docA)
    ).toBe(false);
    expect(
      hasDuplicateExtResourceDictKey(entries, 0, "res://items/sword.tres", docA)
    ).toBe(false);

    // Enum key generation & exhaustion
    const costsField = getField("costs");
    const e1 = generateNextUniqueDictKey(costsField, [], docA, DICT_INDEX);
    expect(e1.key).toEqual({ kind: "int", value: 0 });
    const fullEnumEntries = [
      { key: { kind: "int" as const, value: 0 }, value: { kind: "int" as const, value: 1 } },
      { key: { kind: "int" as const, value: 1 }, value: { kind: "int" as const, value: 2 } },
      { key: { kind: "int" as const, value: 2 }, value: { kind: "int" as const, value: 3 } },
    ];
    const exhaustedEnum = generateNextUniqueDictKey(
      costsField,
      fullEnumEntries,
      docA,
      DICT_INDEX
    );
    expect(exhaustedEnum.key).toBeNull();
    expect(exhaustedEnum.exhaustedReason).toBe("已包含全部枚举项");

    // Bool key max 2 entries
    const boolField = getField("bool_int");
    const b1 = generateNextUniqueDictKey(boolField, [], docA, DICT_INDEX);
    expect(b1.key).toEqual({ kind: "bool", value: false });
    const b2 = generateNextUniqueDictKey(
      boolField,
      [{ key: { kind: "bool", value: false }, value: { kind: "int", value: 1 } }],
      docA,
      DICT_INDEX
    );
    expect(b2.key).toEqual({ kind: "bool", value: true });
    const b3 = generateNextUniqueDictKey(
      boolField,
      [
        { key: { kind: "bool", value: false }, value: { kind: "int", value: 1 } },
        { key: { kind: "bool", value: true }, value: { kind: "int", value: 2 } },
      ],
      docA,
      DICT_INDEX
    );
    expect(b3.key).toBeNull();

    // String duplicate detection
    expect(
      hasDuplicateDictKey(
        [{ key: { kind: "string", value: "hp" }, value: { kind: "int", value: 10 } }],
        1,
        { kind: "string", value: "hp" },
        docA
      )
    ).toBe(true);
  });

  it("handles entry-by-entry editing, exhaustion, deletion, dirty state, and whole-dict clear for Dictionary[Enum, Simple]", () => {
    const costsField = getField("costs");
    const seededField = getField("seeded_costs");

    const baseRaw = `[gd_resource type="Resource" script_class="DictSheet" format=3]

[resource]
costs = Dictionary[int, int]({0: 10})
`;
    const baseline = parseTres(baseRaw);
    const current = cloneTresDocument(baseline);

    // Appending auto-selects first unused enum keys (1 = WOOD, then 2 = STONE), then stops when exhausted
    expect(appendFlattenedDictEntry(current, costsField, DICT_INDEX)).toEqual({
      appended: true,
      newIndex: 1,
    });
    expect(appendFlattenedDictEntry(current, costsField, DICT_INDEX)).toEqual({
      appended: true,
      newIndex: 2,
    });
    expect(appendFlattenedDictEntry(current, costsField, DICT_INDEX)).toEqual({
      appended: false,
      newIndex: -1,
      exhaustedReason: "已包含全部枚举项",
    });

    expect(getEffectiveDictEntries(current, costsField)).toEqual([
      { key: { kind: "int", value: 0 }, value: { kind: "int", value: 10 } },
      { key: { kind: "int", value: 1 }, value: { kind: "int", value: 0 } },
      { key: { kind: "int", value: 2 }, value: { kind: "int", value: 0 } },
    ]);

    // Duplicate enum key update is rejected
    expect(
      updateFlattenedDictEntryKey(
        current,
        costsField,
        1,
        { kind: "int", value: 0 },
        DICT_INDEX
      )
    ).toBe(false);

    // Per-slot dirty checks: slot 0 clean, slots 1 & 2 newly added (dirty), out-of-bounds slot 3 clean
    expect(isFlattenedDictSlotDirty(baseline, current, costsField, 0, DICT_INDEX)).toBe(false);
    expect(isFlattenedDictSlotDirty(baseline, current, costsField, 1, DICT_INDEX)).toBe(true);
    expect(isFlattenedDictSlotDirty(baseline, current, costsField, 2, DICT_INDEX)).toBe(true);
    expect(isFlattenedDictSlotDirty(baseline, current, costsField, 3, DICT_INDEX)).toBe(false);

    // Delete on flattened entry slot directly REMOVES that entry
    const clearRes = executeBatchClear(
      new Map([["res://a.tres", current]]),
      [
        {
          rowResPath: "res://a.tres",
          field: createDictEntryFieldDef(costsField, 0),
          parentDictField: costsField,
          dictEntryIndex: 0,
        },
        {
          rowResPath: "res://a.tres",
          field: createDictEntryFieldDef(costsField, 5),
          parentDictField: costsField,
          dictEntryIndex: 5,
        },
      ],
      DICT_INDEX
    );
    expect(clearRes.clearedCount).toBe(1);
    expect(clearRes.alreadyClearedCount).toBe(1);
    const afterDel = clearRes.updates[0].nextDoc;
    expect(getEffectiveDictEntries(afterDel, costsField)).toEqual([
      { key: { kind: "int", value: 1 }, value: { kind: "int", value: 0 } },
      { key: { kind: "int", value: 2 }, value: { kind: "int", value: 0 } },
    ]);

    const dirtyFields = computeRowDirtyState(
      baseline,
      afterDel,
      false,
      DICT_INDEX,
      cls
    ).dirtyFields;
    expect(dirtyFields).toContain("costs");
    expect(
      isGroupDirtyForRow(dirtyFields, {
        parentDictFieldName: "costs",
        fieldNames: ["#1", "#2"],
      })
    ).toBe(true);

    // Whole dict Delete on seeded_costs clears to explicit {} even though script default is non-empty!
    const seededClear = executeBatchClear(
      new Map([["res://s.tres", parseTres(`[gd_resource type="Resource" script_class="DictSheet" format=3]\n\n[resource]\n`)]]),
      [{ rowResPath: "res://s.tres", field: seededField }],
      DICT_INDEX
    );
    expect(seededClear.clearedCount).toBe(1);
    expect(getEffectiveDictEntries(seededClear.updates[0].nextDoc, seededField)).toEqual([]);

    // Parent + child Delete conflict guard: parent clears whole dict cleanly without double work
    const conflictRes = executeBatchClear(
      new Map([["res://a.tres", baseline]]),
      [
        {
          rowResPath: "res://a.tres",
          field: createDictEntryFieldDef(costsField, 0),
          parentDictField: costsField,
          dictEntryIndex: 0,
        },
        {
          rowResPath: "res://a.tres",
          field: costsField,
        },
      ],
      DICT_INDEX
    );
    expect(conflictRes.clearedCount).toBe(1);
    expect(getEffectiveDictEntries(conflictRes.updates[0].nextDoc, costsField)).toEqual([]);

    // Reset on entry-flattened dictionary slot safely skips (no positional script default)
    const resetRes = executeBatchReset(
      new Map([["res://a.tres", baseline]]),
      [
        {
          rowResPath: "res://a.tres",
          field: createDictEntryFieldDef(costsField, 0),
          parentDictField: costsField,
          dictEntryIndex: 0,
        },
      ],
      DICT_INDEX
    );
    expect(resetRes.resetCount).toBe(0);
    expect(resetRes.skippedCount).toBe(1);
  });

  it("deep-clones complex Dictionary[K, SubResource] across docs and validates strict dictionary clipboard compatibility", () => {
    const enumBuffField = getField("enum_buff");
    const costsField = getField("costs");
    const enumFloatField = getField("enum_float");
    const strIntField = getField("str_int");

    const srcDoc = parseTres(`[gd_resource type="Resource" script_class="DictSheet" load_steps=2 format=3]

[ext_resource type="Script" uid="uid://dictsheet001" path="res://scripts/dict_sheet.gd" id="1_ds"]

[resource]
script = ExtResource("1_ds")
`);
    const sub = createSubResourceForClass(srcDoc, "BuffEffect", DICT_INDEX);
    setPropertyInList(sub.properties, "power", { kind: "int", value: 42 });
    const dictVal = buildTypedDictValue(
      srcDoc,
      enumBuffField,
      [{ key: { kind: "int", value: 1 }, value: { kind: "sub_resource", id: sub.id } }],
      DICT_INDEX
    );
    setPropertyInList(srcDoc.resource.properties, "enum_buff", dictVal);

    const copiedBuff = copyCellToClipboard(
      srcDoc,
      enumBuffField,
      dictVal,
      DICT_INDEX,
      "src.tres"
    )!;
    expect(copiedBuff.bundle.subResources).toHaveLength(1);

    // Incompatible paste rejected
    expect(
      checkCellPasteCompatibility(copiedBuff, costsField, DICT_INDEX).compatible
    ).toBe(false);

    // Compatible paste deep-clones SubResource with brand-new ID and registers BuffEffect script
    const dstDoc = parseTres(`[gd_resource type="Resource" script_class="DictSheet" load_steps=2 format=3]

[ext_resource type="Script" uid="uid://dictsheet001" path="res://scripts/dict_sheet.gd" id="1_ds"]

[resource]
script = ExtResource("1_ds")
`);
    const pasteRes = pasteCellFromClipboard(
      dstDoc,
      enumBuffField,
      copiedBuff,
      DICT_INDEX
    );
    expect(pasteRes.ok).toBe(true);
    expect(pasteRes.clonedSubResourceCount).toBe(1);
    const nextDoc = pasteRes.nextDoc!;
    expect(nextDoc.subResources).toHaveLength(1);
    expect(nextDoc.subResources[0].id).not.toBe(sub.id);
    expect(
      nextDoc.extResources.some((e) => e.path === "res://scripts/buff_effect.gd")
    ).toBe(true);

    // Dictionary[Enum, int] -> Dictionary[Enum, float] promotes int values cleanly; String key mismatch rejected
    const costsCopy = copyCellToClipboard(
      srcDoc,
      costsField,
      {
        kind: "typed_dict",
        keyType: { kind: "builtin", name: "int" },
        valueType: { kind: "builtin", name: "int" },
        entries: [{ key: { kind: "int", value: 0 }, value: { kind: "int", value: 7 } }],
      },
      DICT_INDEX
    )!;
    expect(
      checkCellPasteCompatibility(costsCopy, strIntField, DICT_INDEX).compatible
    ).toBe(false);
    const promoRes = pasteCellFromClipboard(
      dstDoc,
      enumFloatField,
      costsCopy,
      DICT_INDEX
    );
    expect(promoRes.ok).toBe(true);
    expect(
      getEffectiveDictEntries(promoRes.nextDoc!, enumFloatField)
    ).toEqual([
      { key: { kind: "int", value: 0 }, value: { kind: "float", value: 7 } },
    ]);

    // Single-entry copy & batch paste into flattened Dictionary[Enum, int] upserts cleanly
    setPropertyInList(srcDoc.resource.properties, "costs", {
      kind: "typed_dict",
      keyType: { kind: "builtin", name: "int" },
      valueType: { kind: "builtin", name: "int" },
      entries: [{ key: { kind: "int", value: 2 }, value: { kind: "int", value: 0 } }],
    });
    const enumEntryClip = copyDictEntryToClipboard(
      srcDoc,
      costsField,
      0,
      DICT_INDEX
    )!;
    const flatPaste = executeBatchPaste(
      new Map([["res://dst.tres", dstDoc]]),
      [
        {
          rowResPath: "res://dst.tres",
          field: createDictEntryFieldDef(costsField, 0),
          parentDictField: costsField,
          dictEntryIndex: 0,
          entry: enumEntryClip,
        },
      ],
      DICT_INDEX
    );
    expect(flatPaste.pastedCount).toBe(1);
    expect(
      getEffectiveDictEntries(flatPaste.updates[0].nextDoc, costsField)
    ).toEqual([{ key: { kind: "int", value: 2 }, value: { kind: "int", value: 0 } }]);
  });
});

describe("Unified entry-by-entry dictionary flattening — editing, GC, dirty state & single-entry clipboard", () => {
  it("appends non-conflicting entries, rejects duplicate keys, deletes slots with SubResource GC, and computes max length", () => {
    const strIntField = getField("str_int");
    const strBuffField = getField("str_buff");
    const doc = parseTres(`[gd_resource type="Resource" script_class="DictSheet" load_steps=2 format=3]

[ext_resource type="Script" uid="uid://dictsheet001" path="res://scripts/dict_sheet.gd" id="1_ds"]

[resource]
script = ExtResource("1_ds")
`);

    // Append entries generates unique keys: "", "key_1"
    const a1 = appendFlattenedDictEntry(doc, strIntField, DICT_INDEX);
    expect(a1).toEqual({ appended: true, newIndex: 0 });
    const a2 = appendFlattenedDictEntry(doc, strIntField, DICT_INDEX);
    expect(a2).toEqual({ appended: true, newIndex: 1 });
    expect(getEffectiveDictEntries(doc, strIntField)).toEqual([
      { key: { kind: "string", value: "" }, value: { kind: "int", value: 0 } },
      { key: { kind: "string", value: "key_1" }, value: { kind: "int", value: 0 } },
    ]);

    // Duplicate key update is rejected cleanly without mutating
    expect(
      updateFlattenedDictEntryKey(
        doc,
        strIntField,
        1,
        { kind: "string", value: "" },
        DICT_INDEX
      )
    ).toBe(false);
    expect(
      updateFlattenedDictEntryKey(
        doc,
        strIntField,
        1,
        { kind: "string", value: "hp" },
        DICT_INDEX
      )
    ).toBe(true);
    expect(
      updateFlattenedDictEntryValue(
        doc,
        strIntField,
        1,
        { kind: "int", value: 250 },
        DICT_INDEX
      )
    ).toBe(true);
    expect(computeFlattenedDictMaxLength([doc], strIntField)).toBe(2);

    // SubResource value creation, replacement GC, and deletion GC
    appendFlattenedDictEntry(doc, strBuffField, DICT_INDEX);
    const sub1 = createSubResourceForClass(doc, "BuffEffect", DICT_INDEX);
    updateFlattenedDictEntryValue(
      doc,
      strBuffField,
      0,
      { kind: "sub_resource", id: sub1.id },
      DICT_INDEX
    );
    expect(doc.subResources).toHaveLength(1);

    // Replacing value with null GCs sub1
    updateFlattenedDictEntryValue(
      doc,
      strBuffField,
      0,
      { kind: "null" },
      DICT_INDEX
    );
    expect(doc.subResources).toHaveLength(0);

    // Re-attach a SubResource then delete entry at index 0 -> GCs sub2
    const sub2 = createSubResourceForClass(doc, "BuffEffect", DICT_INDEX);
    updateFlattenedDictEntryValue(
      doc,
      strBuffField,
      0,
      { kind: "sub_resource", id: sub2.id },
      DICT_INDEX
    );
    expect(doc.subResources).toHaveLength(1);
    expect(deleteFlattenedDictEntryAtIndex(doc, strBuffField, 0, DICT_INDEX)).toBe(true);
    expect(doc.subResources).toHaveLength(0);
    expect(getEffectiveDictEntries(doc, strBuffField)).toEqual([]);
  });

  it("tracks per-slot dirty state by semantic Key (new key / value change dirty; untouched surviving keys stay clean after deletion)", () => {
    const strIntField = getField("str_int");
    const baseline = parseTres(`[gd_resource type="Resource" script_class="DictSheet" format=3]

[resource]
str_int = Dictionary[String, int]({"alpha": 10, "beta": 20, "gamma": 30})
`);
    const current = cloneTresDocument(baseline);

    // Initially all clean (including out-of-bounds blank slot 3)
    expect(isFlattenedDictSlotDirty(baseline, current, strIntField, 0, DICT_INDEX)).toBe(false);
    expect(isFlattenedDictSlotDirty(baseline, current, strIntField, 1, DICT_INDEX)).toBe(false);
    expect(isFlattenedDictSlotDirty(baseline, current, strIntField, 2, DICT_INDEX)).toBe(false);
    expect(isFlattenedDictSlotDirty(baseline, current, strIntField, 3, DICT_INDEX)).toBe(false);

    // Edit "beta" value -> slot 1 dirty; slot 0 & 2 clean
    updateFlattenedDictEntryValue(current, strIntField, 1, { kind: "int", value: 99 }, DICT_INDEX);
    expect(isFlattenedDictSlotDirty(baseline, current, strIntField, 0, DICT_INDEX)).toBe(false);
    expect(isFlattenedDictSlotDirty(baseline, current, strIntField, 1, DICT_INDEX)).toBe(true);
    expect(isFlattenedDictSlotDirty(baseline, current, strIntField, 2, DICT_INDEX)).toBe(false);

    // Append new key -> new slot 3 dirty
    upsertFlattenedDictEntry(
      current,
      strIntField,
      { kind: "string", value: "delta" },
      { kind: "int", value: 1 },
      DICT_INDEX
    );
    expect(isFlattenedDictSlotDirty(baseline, current, strIntField, 3, DICT_INDEX)).toBe(true);

    // Delete "alpha" (index 0): surviving "gamma" shifts from index 2 -> 1, still matches baseline "gamma":30 so stays clean!
    deleteFlattenedDictEntryAtIndex(current, strIntField, 0, DICT_INDEX);
    // Current entries: [0]="beta":99 (dirty), [1]="gamma":30 (clean), [2]="delta":1 (dirty), [3]=blank (clean)
    expect(isFlattenedDictSlotDirty(baseline, current, strIntField, 0, DICT_INDEX)).toBe(true);
    expect(isFlattenedDictSlotDirty(baseline, current, strIntField, 1, DICT_INDEX)).toBe(false);
    expect(isFlattenedDictSlotDirty(baseline, current, strIntField, 2, DICT_INDEX)).toBe(true);
    expect(isFlattenedDictSlotDirty(baseline, current, strIntField, 3, DICT_INDEX)).toBe(false);

    // Group header / row dirty state still marks "str_int" dirty
    expect(
      computeRowDirtyState(baseline, current, false, DICT_INDEX, cls).dirtyFields
    ).toContain("str_int");
  });

  it("batch-deletes Mode B dict slots descending with SubResource GC & parent-child conflict guard", () => {
    const strBuffField = getField("str_buff");
    const doc = parseTres(`[gd_resource type="Resource" script_class="DictSheet" load_steps=2 format=3]

[ext_resource type="Script" uid="uid://dictsheet001" path="res://scripts/dict_sheet.gd" id="1_ds"]

[resource]
script = ExtResource("1_ds")
`);
    const subA = createSubResourceForClass(doc, "BuffEffect", DICT_INDEX);
    const subB = createSubResourceForClass(doc, "BuffEffect", DICT_INDEX);
    const subC = createSubResourceForClass(doc, "BuffEffect", DICT_INDEX);
    setPropertyInList(
      doc.resource.properties,
      "str_buff",
      buildTypedDictValue(
        doc,
        strBuffField,
        [
          { key: { kind: "string", value: "a" }, value: { kind: "sub_resource", id: subA.id } },
          { key: { kind: "string", value: "b" }, value: { kind: "sub_resource", id: subB.id } },
          { key: { kind: "string", value: "c" }, value: { kind: "sub_resource", id: subC.id } },
        ],
        DICT_INDEX
      )
    );

    // Multi-select slots 0 and 2 (passed ascending) + blank slot 5
    const clearRes = executeBatchClear(
      new Map([["res://a.tres", doc]]),
      [0, 2, 5].map((idx) => ({
        rowResPath: "res://a.tres",
        field: createDictEntryFieldDef(strBuffField, idx),
        parentDictField: strBuffField,
        dictEntryIndex: idx,
      })),
      DICT_INDEX
    );
    expect(clearRes.clearedCount).toBe(2);
    expect(clearRes.alreadyClearedCount).toBe(1);
    const nextDoc = clearRes.updates[0].nextDoc;
    expect(getEffectiveDictEntries(nextDoc, strBuffField)).toEqual([
      { key: { kind: "string", value: "b" }, value: { kind: "sub_resource", id: subB.id } },
    ]);
    // subA and subC were GC'd; only subB survives!
    expect(nextDoc.subResources.map((s) => s.id)).toEqual([subB.id]);

    // Parent + child conflict guard: clears whole dict cleanly and GCs all SubResources
    const conflictRes = executeBatchClear(
      new Map([["res://a.tres", doc]]),
      [
        {
          rowResPath: "res://a.tres",
          field: createDictEntryFieldDef(strBuffField, 0),
          parentDictField: strBuffField,
          dictEntryIndex: 0,
        },
        {
          rowResPath: "res://a.tres",
          field: strBuffField,
        },
      ],
      DICT_INDEX
    );
    expect(conflictRes.clearedCount).toBe(1);
    expect(getEffectiveDictEntries(conflictRes.updates[0].nextDoc, strBuffField)).toEqual([]);
    expect(conflictRes.updates[0].nextDoc.subResources).toHaveLength(0);
  });

  it("copies & pastes single dict entries with upsert semantics, SubResource deep clone, and strict type guards", () => {
    const strBuffField = getField("str_buff");
    const strIntField = getField("str_int");
    const intStrField = getField("int_str");

    const srcDoc = parseTres(`[gd_resource type="Resource" script_class="DictSheet" load_steps=2 format=3]

[ext_resource type="Script" uid="uid://dictsheet001" path="res://scripts/dict_sheet.gd" id="1_ds"]

[resource]
script = ExtResource("1_ds")
`);
    const srcSub = createSubResourceForClass(srcDoc, "BuffEffect", DICT_INDEX);
    setPropertyInList(srcSub.properties, "power", { kind: "int", value: 77 });
    setPropertyInList(
      srcDoc.resource.properties,
      "str_buff",
      buildTypedDictValue(
        srcDoc,
        strBuffField,
        [{ key: { kind: "string", value: "rage" }, value: { kind: "sub_resource", id: srcSub.id } }],
        DICT_INDEX
      )
    );

    const copiedEntry = copyDictEntryToClipboard(
      srcDoc,
      strBuffField,
      0,
      DICT_INDEX,
      "src.tres"
    )!;
    expect(copiedEntry).not.toBeNull();
    expect(copiedEntry.meta.isDictEntry).toBe(true);
    expect(copiedEntry.bundle.subResources).toHaveLength(1);

    // Reject pasting single dict entry into whole dict cell or mismatched dict entry slot
    expect(
      checkCellPasteCompatibility(copiedEntry, strBuffField, DICT_INDEX, {
        targetIsDictEntry: false,
      }).compatible
    ).toBe(false);
    expect(
      checkCellPasteCompatibility(copiedEntry, strIntField, DICT_INDEX, {
        targetIsDictEntry: true,
      }).compatible
    ).toBe(false);
    expect(
      checkCellPasteCompatibility(copiedEntry, intStrField, DICT_INDEX, {
        targetIsDictEntry: true,
      }).compatible
    ).toBe(false);

    // Reject pasting whole dict into single dict entry slot
    const wholeDictClip = copyCellToClipboard(
      srcDoc,
      strBuffField,
      srcDoc.resource.properties.find((p) => p.key === "str_buff")?.value,
      DICT_INDEX
    )!;
    expect(
      checkCellPasteCompatibility(wholeDictClip, strBuffField, DICT_INDEX, {
        targetIsDictEntry: true,
      }).compatible
    ).toBe(false);

    // Paste into dstDoc where "rage" does NOT exist -> inserts new entry with cloned SubResource ID
    const dstDoc = parseTres(`[gd_resource type="Resource" script_class="DictSheet" load_steps=2 format=3]

[ext_resource type="Script" uid="uid://dictsheet001" path="res://scripts/dict_sheet.gd" id="1_ds"]

[resource]
script = ExtResource("1_ds")
`);
    const insertRes = executeBatchPaste(
      new Map([["res://dst.tres", dstDoc]]),
      [
        {
          rowResPath: "res://dst.tres",
          field: createDictEntryFieldDef(strBuffField, 0),
          parentDictField: strBuffField,
          dictEntryIndex: 0,
          entry: copiedEntry,
        },
      ],
      DICT_INDEX
    );
    expect(insertRes.pastedCount).toBe(1);
    const afterInsert = insertRes.updates[0].nextDoc;
    const insertedEntries = getEffectiveDictEntries(afterInsert, strBuffField);
    expect(insertedEntries).toHaveLength(1);
    expect(insertedEntries[0].key).toEqual({ kind: "string", value: "rage" });
    expect(afterInsert.subResources).toHaveLength(1);
    const firstClonedId = afterInsert.subResources[0].id;
    expect(firstClonedId).not.toBe(srcSub.id);

    // Paste again into afterInsert where "rage" ALREADY exists -> updates value in place & GCs old SubResource!
    setPropertyInList(srcSub.properties, "power", { kind: "int", value: 999 });
    const copiedUpdated = copyDictEntryToClipboard(
      srcDoc,
      strBuffField,
      0,
      DICT_INDEX,
      "src.tres"
    )!;
    const updateRes = executeBatchPaste(
      new Map([["res://dst.tres", afterInsert]]),
      [
        {
          rowResPath: "res://dst.tres",
          field: createDictEntryFieldDef(strBuffField, 0),
          parentDictField: strBuffField,
          dictEntryIndex: 0,
          entry: copiedUpdated,
        },
      ],
      DICT_INDEX
    );
    expect(updateRes.pastedCount).toBe(1);
    const afterUpdate = updateRes.updates[0].nextDoc;
    expect(getEffectiveDictEntries(afterUpdate, strBuffField)).toHaveLength(1);
    expect(afterUpdate.subResources).toHaveLength(1);
    expect(
      afterUpdate.subResources[0].properties.find((p) => p.key === "power")?.value
    ).toEqual({ kind: "int", value: 999 });

    // Preview text truncation sanity check
    const longText = "a".repeat(80);
    const truncated = truncateDictPreviewText(longText, 50);
    expect(truncated.length).toBe(50);
    expect(truncated.endsWith("…")).toBe(true);
    expect(truncateDictPreviewText("line1\nline2", 50)).toBe("line1 line2");
  });
});

describe("Dictionary[String/StringName, V] sheet-wide key autocomplete & Dictionary[Enum, V] fill-all", () => {
  const EXTRA_INDEX = buildGdProjectIndex([
    {
      resPath: "res://scripts/defs.gd",
      uid: "uid://defs002",
      content: `class_name AutoDefs
extends RefCounted

enum StatType {
	HP = 0,
	MP = 5,
	ATK = 10,
}

enum Rank {
	COMMON = 1,
	RARE = 2,
}
`,
    },
    {
      resPath: "res://scripts/auto_sheet.gd",
      uid: "uid://autosheet001",
      content: `class_name AutoSheet
extends Resource

@export var tags: Dictionary[String, int] = {"default_tag": 1}
@export var named_tags: Dictionary[StringName, float] = {&"base_sn": 0.5}
@export var stat_vec: Dictionary[AutoDefs.StatType, Vector2] = {}
@export var stat_color: Dictionary[AutoDefs.StatType, Color] = {}
@export var stat_arr: Dictionary[AutoDefs.StatType, Array[int]] = {}
@export var stat_rank: Dictionary[AutoDefs.StatType, AutoDefs.Rank] = {}
`,
    },
  ]);

  const autoCls = EXTRA_INDEX.classes["AutoSheet"];
  const getAutoField = (name: string): GdFieldDef => {
    const f = autoCls.allFields.find((x) => x.name === name);
    if (!f) throw new Error(`Missing field ${name}`);
    return f;
  };

  it("collectSheetStringDictKeys deduplicates, ignores empty keys, sorts by frequency desc then alpha, and includes script defaults", () => {
    const tagsField = getAutoField("tags");
    const snField = getAutoField("named_tags");
    const enumField = getAutoField("stat_rank");

    const doc1 = parseTres(`[gd_resource type="Resource" script_class="AutoSheet" format=3]

[resource]
tags = Dictionary[String, int]({"": 0, "fire": 1, "ice": 2, "wind": 3})
named_tags = Dictionary[StringName, float]({&"speed": 1.0, &"crit": 2.0})
`);
    const doc2 = parseTres(`[gd_resource type="Resource" script_class="AutoSheet" format=3]

[resource]
tags = Dictionary[String, int]({"ice": 5, "earth": 1})
named_tags = Dictionary[StringName, float]({&"crit": 3.0, &"": 0.0})
`);
    const doc3 = parseTres(`[gd_resource type="Resource" script_class="AutoSheet" format=3]

[resource]
tags = Dictionary[String, int]({"ice": 8, "earth": 2, "alpha": 9})
`);

    // ice: 3, earth: 2, alpha: 1, fire: 1, wind: 1, default_tag: 0 (fallback from script default)
    expect(collectSheetStringDictKeys([doc1, doc2, doc3], tagsField)).toEqual([
      "ice",
      "earth",
      "alpha",
      "fire",
      "wind",
      "default_tag",
    ]);

    // StringName: crit (2), base_sn (1 from doc3 default), speed (1) -> tie breaks alphabetically
    expect(collectSheetStringDictKeys([doc1, doc2, doc3], snField)).toEqual([
      "crit",
      "base_sn",
      "speed",
    ]);

    // Non-string dictionary returns empty
    expect(collectSheetStringDictKeys([doc1, doc2], enumField)).toEqual([]);
  });

  it("filterDictKeySuggestions unconditionally excludes own/other used keys and exact current input, prioritizing case-insensitive exact matches", () => {
    const candidates = [
      "attack_speed",
      "ATK",
      "atk",
      "max_atk",
      "hp",
      "mp",
    ];
    const entries = [
      { key: { kind: "string" as const, value: "hp" }, value: { kind: "int" as const, value: 100 } },
      { key: { kind: "string" as const, value: "mp" }, value: { kind: "int" as const, value: 50 } },
      { key: { kind: "string" as const, value: "" }, value: { kind: "int" as const, value: 0 } },
    ];

    // Editing row 2 (blank ""): excludes "hp" and "mp" used by rows 0 & 1
    expect(
      filterDictKeySuggestions(candidates, entries, 2, "", {
        filterByQuery: false,
      })
    ).toEqual(["attack_speed", "ATK", "atk", "max_atk"]);

    // Focusing row 0 ("hp") in BOTH unfiltered and filtered modes unconditionally excludes own key "hp"
    expect(
      filterDictKeySuggestions(["hp", "mp"], entries, 0, "hp", {
        filterByQuery: false,
      })
    ).toEqual([]);
    expect(
      filterDictKeySuggestions(["hp", "mp", "hp_max"], entries, 0, "hp", {
        filterByQuery: true,
      })
    ).toEqual(["hp_max"]);
    expect(
      filterDictKeySuggestions(candidates, entries, 0, "hp", {
        filterByQuery: false,
      })
    ).toEqual(["attack_speed", "ATK", "atk", "max_atk"]);

    // Typing "atk" on row 2: excludes exact identical "atk", keeps case-variant "ATK" first then substring "max_atk"
    expect(
      filterDictKeySuggestions(candidates, entries, 2, "atk", {
        filterByQuery: true,
      })
    ).toEqual(["ATK", "max_atk"]);

    // Typing "ATK" on row 2: excludes exact identical "ATK", keeps case-variant "atk" first then substring "max_atk"
    expect(
      filterDictKeySuggestions(candidates, entries, 2, "ATK", {
        filterByQuery: true,
      })
    ).toEqual(["atk", "max_atk"]);

    // Typing exact key "abc" when only "abc" exists in sheet candidates -> returns empty so popup naturally closes
    const liveEntries = [
      { key: { kind: "string" as const, value: "abc" }, value: { kind: "int" as const, value: 1 } },
    ];
    expect(
      filterDictKeySuggestions(["abc"], liveEntries, 0, "abc", {
        filterByQuery: true,
      })
    ).toEqual([]);
    expect(
      filterDictKeySuggestions(["abc", "abcdef"], liveEntries, 0, "abc", {
        filterByQuery: true,
      })
    ).toEqual(["abcdef"]);
  });

  it("fillMissingEnumDictKeys appends missing enum keys in declaration order with independent default value instances and no-ops when complete", () => {
    const costsField = getField("costs");
    const seededCostsField = getField("seeded_costs");
    const statVecField = getAutoField("stat_vec");
    const statColorField = getAutoField("stat_color");
    const statArrField = getAutoField("stat_arr");
    const statRankField = getAutoField("stat_rank");

    // 1. Preserves existing entry order & values, appends missing enum keys in declaration order
    const doc = parseTres(`[gd_resource type="Resource" script_class="DictSheet" format=3]

[resource]
costs = Dictionary[int, int]({2: 99})
`);
    expect(getMissingEnumDictKeys(doc, costsField, DICT_INDEX).map((o) => o.name)).toEqual([
      "GOLD",
      "WOOD",
    ]);
    expect(fillMissingEnumDictKeys(doc, costsField, DICT_INDEX)).toEqual({
      addedCount: 2,
    });
    expect(getEffectiveDictEntries(doc, costsField)).toEqual([
      { key: { kind: "int", value: 2 }, value: { kind: "int", value: 99 } },
      { key: { kind: "int", value: 0 }, value: { kind: "int", value: 0 } },
      { key: { kind: "int", value: 1 }, value: { kind: "int", value: 0 } },
    ]);

    // Calling again when all enum keys exist returns 0 and does not alter doc
    const snapshot = serializeTres(doc);
    expect(fillMissingEnumDictKeys(doc, costsField, DICT_INDEX)).toEqual({
      addedCount: 0,
    });
    expect(serializeTres(doc)).toBe(snapshot);

    // Works when existing entries come from script default (seeded_costs has GOLD:100, WOOD:50 -> appends STONE:0)
    const defaultDoc = parseTres(`[gd_resource type="Resource" script_class="DictSheet" format=3]

[resource]
`);
    expect(fillMissingEnumDictKeys(defaultDoc, seededCostsField, DICT_INDEX)).toEqual({
      addedCount: 1,
    });
    expect(getEffectiveDictEntries(defaultDoc, seededCostsField)).toEqual([
      { key: { kind: "int", value: 0 }, value: { kind: "int", value: 100 } },
      { key: { kind: "int", value: 1 }, value: { kind: "int", value: 50 } },
      { key: { kind: "int", value: 2 }, value: { kind: "int", value: 0 } },
    ]);

    // 2. Independent default value instances for composite types (Vector2, Color, Array) & enum value defaults
    const autoDoc = parseTres(`[gd_resource type="Resource" script_class="AutoSheet" format=3]

[resource]
`);
    expect(fillMissingEnumDictKeys(autoDoc, statVecField, EXTRA_INDEX)).toEqual({
      addedCount: 3,
    });
    const vecEntries = getEffectiveDictEntries(autoDoc, statVecField);
    expect(vecEntries).toHaveLength(3);
    expect(vecEntries[0].value).not.toBe(vecEntries[1].value);
    expect(vecEntries[1].value).not.toBe(vecEntries[2].value);
    if (vecEntries[0].value.kind === "vector2") {
      vecEntries[0].value.x = 42;
    }
    expect(vecEntries[1].value).toEqual({ kind: "vector2", x: 0, y: 0 });

    expect(fillMissingEnumDictKeys(autoDoc, statColorField, EXTRA_INDEX)).toEqual({
      addedCount: 3,
    });
    const colEntries = getEffectiveDictEntries(autoDoc, statColorField);
    expect(colEntries[0].value).not.toBe(colEntries[1].value);
    if (colEntries[0].value.kind === "color") {
      colEntries[0].value.r = 1;
    }
    expect(colEntries[1].value).toEqual({ kind: "color", r: 0, g: 0, b: 0, a: 1 });

    expect(fillMissingEnumDictKeys(autoDoc, statArrField, EXTRA_INDEX)).toEqual({
      addedCount: 3,
    });
    const arrEntries = getEffectiveDictEntries(autoDoc, statArrField);
    expect(arrEntries[0].value).not.toBe(arrEntries[1].value);
    if (arrEntries[0].value.kind === "array") {
      arrEntries[0].value.items.push({ kind: "int", value: 7 });
    }
    expect(arrEntries[1].value).toEqual({ kind: "array", items: [] });

    // Enum value kind defaults to first enum member (COMMON = 1)
    expect(fillMissingEnumDictKeys(autoDoc, statRankField, EXTRA_INDEX)).toEqual({
      addedCount: 3,
    });
    expect(getEffectiveDictEntries(autoDoc, statRankField)).toEqual([
      { key: { kind: "int", value: 0 }, value: { kind: "int", value: 1 } },
      { key: { kind: "int", value: 5 }, value: { kind: "int", value: 1 } },
      { key: { kind: "int", value: 10 }, value: { kind: "int", value: 1 } },
    ]);
  });

  it("executeBatchFillMissingEnumDictKeys atomically updates only incomplete files and deduplicates targets", () => {
    const costsField = getField("costs");
    const enumBoolField = getField("enum_bool");

    const docFull = parseTres(`[gd_resource type="Resource" script_class="DictSheet" format=3]

[resource]
costs = Dictionary[int, int]({0: 1, 1: 2, 2: 3})
`);
    const docPartial = parseTres(`[gd_resource type="Resource" script_class="DictSheet" format=3]

[resource]
costs = Dictionary[int, int]({1: 50})
`);
    const docEmpty = parseTres(`[gd_resource type="Resource" script_class="DictSheet" format=3]

[resource]
`);

    const docsMap = new Map([
      ["res://full.tres", docFull],
      ["res://partial.tres", docPartial],
      ["res://empty.tres", docEmpty],
    ]);

    const res = executeBatchFillMissingEnumDictKeys(
      docsMap,
      [
        { rowResPath: "res://full.tres", dictField: costsField },
        { rowResPath: "res://partial.tres", dictField: costsField },
        { rowResPath: "res://partial.tres", dictField: costsField }, // duplicate target ignored
        { rowResPath: "res://partial.tres", dictField: enumBoolField },
        { rowResPath: "res://empty.tres", dictField: costsField },
      ],
      DICT_INDEX
    );

    expect(res.updatedFileCount).toBe(2);
    expect(res.alreadyCompleteCount).toBe(1);
    // partial: 2 missing in costs + 3 missing in enum_bool; empty: 3 missing in costs => 8 total
    expect(res.totalAddedKeys).toBe(8);
    expect(res.updates.map((u) => u.rowResPath)).toEqual([
      "res://partial.tres",
      "res://empty.tres",
    ]);

    const partialUpdate = res.updates[0];
    expect(partialUpdate.dirtyFieldNames).toEqual(["costs", "enum_bool"]);
    expect(getEffectiveDictEntries(partialUpdate.nextDoc, costsField)).toEqual([
      { key: { kind: "int", value: 1 }, value: { kind: "int", value: 50 } },
      { key: { kind: "int", value: 0 }, value: { kind: "int", value: 0 } },
      { key: { kind: "int", value: 2 }, value: { kind: "int", value: 0 } },
    ]);
    expect(getEffectiveDictEntries(partialUpdate.nextDoc, enumBoolField)).toEqual([
      { key: { kind: "int", value: 0 }, value: { kind: "bool", value: false } },
      { key: { kind: "int", value: 1 }, value: { kind: "bool", value: false } },
      { key: { kind: "int", value: 2 }, value: { kind: "bool", value: false } },
    ]);

    // Original docs remain untouched
    expect(getEffectiveDictEntries(docPartial, costsField)).toHaveLength(1);
    expect(getEffectiveDictEntries(docEmpty, costsField)).toHaveLength(0);
  });
});
