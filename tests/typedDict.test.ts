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
  areDictKeysEqual,
  createDictValueFieldDef,
  deleteFlattenedDictEntry,
  generateNextUniqueDictKey,
  getEffectiveDictEntries,
  getFlattenedDictEntryValue,
  hasDuplicateDictKey,
  hasDuplicateExtResourceDictKey,
  hasFlattenedDictKey,
  isDrawerDictField,
  isFlattenableEnumDictField,
  setFlattenedDictEntry,
} from "../src/godot/typedDictOps";
import {
  computeRowDirtyState,
  isFlattenedDictEntryDirty,
  isFlattenedDictValueEqualToScriptDefault,
  isGroupDirtyForRow,
} from "../src/godot/dirtyState";
import { executeBatchClear, executeBatchReset } from "../src/godot/cellReset";
import {
  checkCellPasteCompatibility,
  copyCellToClipboard,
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
    expect(deleteFlattenedDictEntry(reparsed, enumBuffField, 0, DICT_INDEX)).toBe(true);
    expect(reparsed.subResources).toHaveLength(0);
    const outAfterDel = serializeTres(reparsed);
    expect(outAfterDel).toContain(
      `enum_buff = Dictionary[int, ExtResource("${buffScriptExt!.id}")]({})`
    );
    expect(parseTres(outAfterDel).subResources).toHaveLength(0);
  });
});

describe("typedDictOps — flattening gate, uniqueness guards, flat editing, dirty state, clear & clipboard", () => {
  it("opens flattening strictly for Dictionary[Enum, Simple] and rejects all other dictionaries", () => {
    const allowed = [
      "costs",
      "seeded_costs",
      "enum_float",
      "enum_bool",
      "enum_str",
      "enum_tex",
      "enum_enum",
      "parent_enum_dict",
      "inherited_stats",
    ];
    for (const name of allowed) {
      expect(isFlattenableEnumDictField(getField(name), DICT_INDEX)).toBe(true);
      expect(isDrawerDictField(getField(name))).toBe(false);
    }

    const rejected = [
      "str_int",
      "int_str",
      "bool_int",
      "item_key_dict",
      "tex_key_dict",
      "enum_buff",
      "str_buff",
      "enum_arr",
      "enum_vec3",
      "untyped_dict",
    ];
    for (const name of rejected) {
      expect(isFlattenableEnumDictField(getField(name), DICT_INDEX)).toBe(false);
    }

    // Complex values open in drawer
    expect(isDrawerDictField(getField("enum_buff"))).toBe(true);
    expect(isDrawerDictField(getField("str_buff"))).toBe(true);
    expect(isDrawerDictField(getField("enum_arr"))).toBe(true);
    expect(isDrawerDictField(getField("enum_vec3"))).toBe(true);
    expect(isDrawerDictField(getField("str_int"))).toBe(false);
    expect(isDrawerDictField(getField("item_key_dict"))).toBe(false);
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

  it("distinguishes absent keys from explicit 0/false/\"\", tracks per-key dirty state, and deletes keys directly on Delete", () => {
    const costsField = getField("costs");
    const seededField = getField("seeded_costs");
    const boolField = getField("enum_bool");
    const strField = getField("enum_str");

    const baseRaw = `[gd_resource type="Resource" script_class="DictSheet" format=3]

[resource]
costs = Dictionary[int, int]({0: 10})
`;
    const baseline = parseTres(baseRaw);
    const current = cloneTresDocument(baseline);

    // Key 1 (WOOD) is absent; inserting explicit 0 makes it present and NOT equal to script default (white text!)
    expect(hasFlattenedDictKey(current, costsField, 1)).toBe(false);
    setFlattenedDictEntry(current, costsField, 1, { kind: "int", value: 0 }, DICT_INDEX);
    expect(hasFlattenedDictKey(current, costsField, 1)).toBe(true);
    expect(getFlattenedDictEntryValue(current, costsField, 1)).toEqual({
      kind: "int",
      value: 0,
    });
    expect(
      isFlattenedDictValueEqualToScriptDefault(
        current,
        costsField,
        1,
        { kind: "int", value: 0 },
        DICT_INDEX
      )
    ).toBe(false);

    // Script default seeded_costs = { GOLD: 100, WOOD: 50 }: GOLD=100 is gray (true), GOLD=0 is white (false), STONE=0 is white (false)
    expect(
      isFlattenedDictValueEqualToScriptDefault(
        current,
        seededField,
        0,
        { kind: "int", value: 100 },
        DICT_INDEX
      )
    ).toBe(true);
    expect(
      isFlattenedDictValueEqualToScriptDefault(
        current,
        seededField,
        0,
        { kind: "int", value: 0 },
        DICT_INDEX
      )
    ).toBe(false);
    expect(
      isFlattenedDictValueEqualToScriptDefault(
        current,
        seededField,
        2,
        { kind: "int", value: 0 },
        DICT_INDEX
      )
    ).toBe(false);

    // Inserting explicit false and "" on blank bool/String flattened dict cells
    setFlattenedDictEntry(current, boolField, 0, { kind: "bool", value: false }, DICT_INDEX);
    setFlattenedDictEntry(current, strField, 1, { kind: "string", value: "" }, DICT_INDEX);
    expect(hasFlattenedDictKey(current, boolField, 0)).toBe(true);
    expect(hasFlattenedDictKey(current, strField, 1)).toBe(true);

    // Dirty checks: key 0 clean, key 1 added (dirty), key 2 absent in both (clean)
    expect(isFlattenedDictEntryDirty(baseline, current, costsField, 0, DICT_INDEX)).toBe(false);
    expect(isFlattenedDictEntryDirty(baseline, current, costsField, 1, DICT_INDEX)).toBe(true);
    expect(isFlattenedDictEntryDirty(baseline, current, costsField, 2, DICT_INDEX)).toBe(false);

    // Delete on flattened dict child directly REMOVES key 0 -> becomes absent & dirty!
    const clearRes = executeBatchClear(
      new Map([["res://a.tres", current]]),
      [
        {
          rowResPath: "res://a.tres",
          field: createDictValueFieldDef(costsField, "GOLD"),
          parentDictField: costsField,
          dictEnumKey: 0,
        },
        {
          rowResPath: "res://a.tres",
          field: createDictValueFieldDef(costsField, "STONE"),
          parentDictField: costsField,
          dictEnumKey: 2,
        },
      ],
      DICT_INDEX
    );
    expect(clearRes.clearedCount).toBe(1);
    expect(clearRes.alreadyClearedCount).toBe(1);
    const afterDel = clearRes.updates[0].nextDoc;
    expect(hasFlattenedDictKey(afterDel, costsField, 0)).toBe(false);
    // Deleted existing key is STILL dirty relative to baseline!
    expect(isFlattenedDictEntryDirty(baseline, afterDel, costsField, 0, DICT_INDEX)).toBe(true);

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
        fieldNames: ["GOLD", "WOOD", "STONE"],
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
          field: createDictValueFieldDef(costsField, "GOLD"),
          parentDictField: costsField,
          dictEnumKey: 0,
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

    // Reset on flattened dict child restores script default entry or removes key
    const seededModified = parseTres(
      `[gd_resource type="Resource" script_class="DictSheet" format=3]\n\n[resource]\nseeded_costs = Dictionary[int, int]({0: 999, 2: 77})\n`
    );
    const resetRes = executeBatchReset(
      new Map([["res://sm.tres", seededModified]]),
      [
        {
          rowResPath: "res://sm.tres",
          field: createDictValueFieldDef(seededField, "GOLD"),
          parentDictField: seededField,
          dictEnumKey: 0,
        },
        {
          rowResPath: "res://sm.tres",
          field: createDictValueFieldDef(seededField, "STONE"),
          parentDictField: seededField,
          dictEnumKey: 2,
        },
      ],
      DICT_INDEX
    );
    expect(resetRes.resetCount).toBe(2);
    expect(getFlattenedDictEntryValue(resetRes.updates[0].nextDoc, seededField, 0)).toEqual({
      kind: "int",
      value: 100,
    });
    expect(hasFlattenedDictKey(resetRes.updates[0].nextDoc, seededField, 2)).toBe(false);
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

    // Batch paste into flattened Dictionary[Enum, int] blank child inserts key
    const intEntry = copyCellToClipboard(
      srcDoc,
      createDictValueFieldDef(costsField, "GOLD"),
      { kind: "int", value: 0 },
      DICT_INDEX
    )!;
    const flatPaste = executeBatchPaste(
      new Map([["res://dst.tres", dstDoc]]),
      [
        {
          rowResPath: "res://dst.tres",
          field: createDictValueFieldDef(costsField, "STONE"),
          parentDictField: costsField,
          dictEnumKey: 2,
          entry: intEntry,
        },
      ],
      DICT_INDEX
    );
    expect(flatPaste.pastedCount).toBe(1);
    expect(
      getFlattenedDictEntryValue(flatPaste.updates[0].nextDoc, costsField, 2)
    ).toEqual({ kind: "int", value: 0 });
  });
});
