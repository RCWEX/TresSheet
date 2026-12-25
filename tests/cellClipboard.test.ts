import { describe, expect, it } from "vitest";
import { buildGdProjectIndex } from "../src/godot/gdParser";
import { computeRowDirtyState } from "../src/godot/dirtyState";
import {
  BatchPasteTargetCell,
  CellClipboardEntry,
  checkCellPasteCompatibility,
  copyCellToClipboard,
  executeBatchPaste,
  pasteCellFromClipboard,
  planBlockPasteCells,
  resolveBlockPastePlan,
} from "../src/godot/cellClipboard";
import {
  analyzeRectangularSelection,
  cellKeyOf,
  fromVisualPos,
  getVisualGridDimensions,
} from "../src/utils/gridSelection";
import {
  buildTypedArrayValue,
  cloneTresDocument,
  createSubResourceForClass,
  setPropertyInList,
} from "../src/godot/subResourceOps";
import { setCurrentUiLocale } from "../src/i18n";
import { parseTres } from "../src/godot/tresParser";
import { serializeTres } from "../src/godot/tresSerializer";
import { GdFieldDef, TresDocument } from "../src/godot/types";

function buildTestIndex() {
  return buildGdProjectIndex(
    [
      {
        resPath: "res://scripts/defs.gd",
        uid: "uid://defs0001",
        content: `
class_name GameDefs
extends Resource

enum ResourceType { WOOD = 0, STONE = 1, GOLD = 2 }
enum Faction { HUMAN = 0, UNDEAD = 1 }
`,
      },
      {
        resPath: "res://scripts/cost_entry.gd",
        uid: "uid://cost0001",
        content: `
class_name CostEntry
extends Resource

@export var res_type: GameDefs.ResourceType = GameDefs.ResourceType.WOOD
@export var amount: int = 10
`,
      },
      {
        resPath: "res://scripts/skill_action.gd",
        uid: "uid://skillbase",
        content: `
class_name SkillAction
extends Resource

@export var label: String = ""
`,
      },
      {
        resPath: "res://scripts/damage_action.gd",
        uid: "uid://skilldmg",
        content: `
class_name DamageAction
extends SkillAction

@export var damage: int = 25
@export var extra_cost: CostEntry
`,
      },
      {
        resPath: "res://scripts/stun_action.gd",
        uid: "uid://skillstun",
        content: `
class_name StunAction
extends SkillAction

@export var duration: float = 1.5
`,
      },
      {
        resPath: "res://scripts/unit_data.gd",
        uid: "uid://unitdata",
        content: `
class_name UnitData
extends Resource

@export var hp: int = 100
@export var speed: float = 3.5
@export var enabled: bool = true
@export var title: String = ""
@export var tag_name: StringName = &""
@export var offset: Vector2 = Vector2(0, 0)
@export var grid_pos: Vector2i = Vector2i(0, 0)
@export var tint: Color = Color(1, 1, 1, 1)
@export var res_type: GameDefs.ResourceType = GameDefs.ResourceType.WOOD
@export var faction: GameDefs.Faction = GameDefs.Faction.HUMAN
@export_enum("Low", "Mid", "High") var priority: int = 0
@export_enum("Low", "Mid", "High") var priority_copy: int = 0
@export_enum("Alpha", "Beta") var phase: int = 0
@export var icon: Texture2D
@export var prefab: PackedScene
@export var icon_list: Array[Texture2D] = []
@export var prefab_list: Array[PackedScene] = []
@export var generic_res_list: Array[Resource] = []
@export var tags: Array[String] = []
@export var int_list: Array[int] = []
@export var float_list: Array[float] = []
@export var res_types: Array[GameDefs.ResourceType] = []
@export var factions: Array[GameDefs.Faction] = []
@export var primary_action: SkillAction
@export var damage_only: DamageAction
@export var damage_list: Array[DamageAction] = []
@export var cost_single: CostEntry
@export var cost_list: Array[CostEntry] = []
@export var actions: Array[SkillAction] = []
@export var meta_dict: Dictionary = {}
@export var typed_dict_a: Dictionary[String, int] = {}
@export var typed_dict_b: Dictionary[int, String] = {}
`,
      },
    ],
    {
      "res://icons/wood.png": "uid://iconwood",
      "res://icons/gold.png": "uid://icongold",
      "res://scenes/tower.tscn": "uid://scntower",
    }
  );
}

function makeUnitDoc(scriptExtId = "1_unit"): TresDocument {
  return {
    header: {
      type: "Resource",
      scriptClass: "UnitData",
      format: 3,
      uid: "uid://testdoc",
      extraAttrs: {},
    },
    extResources: [
      {
        type: "Script",
        uid: "uid://unitdata",
        path: "res://scripts/unit_data.gd",
        id: scriptExtId,
      },
    ],
    subResources: [],
    resource: {
      properties: [
        {
          key: "script",
          value: { kind: "ext_resource", id: scriptExtId },
        },
      ],
    },
    lineEnding: "\n",
  };
}

describe("cellClipboard — type compatibility, deep copy, SubResource cloning & dirty state", () => {
  const index = buildTestIndex();
  const unitCls = index.classes["UnitData"];
  const field = (name: string): GdFieldDef => {
    const f = unitCls.allFields.find((x) => x.name === name);
    if (!f) throw new Error(`Missing field ${name}`);
    return f;
  };

  it("enforces basic type compatibility and allows safe int -> float promotion", () => {
    const srcDoc = makeUnitDoc();
    setPropertyInList(srcDoc.resource.properties, "hp", {
      kind: "int",
      value: 42,
    });
    setPropertyInList(srcDoc.resource.properties, "speed", {
      kind: "float",
      value: 2.75,
    });

    const intClip = copyCellToClipboard(
      srcDoc,
      field("hp"),
      { kind: "int", value: 42 },
      index
    )!;
    expect(intClip).not.toBeNull();

    // int -> int OK
    const targetDoc = makeUnitDoc();
    const toInt = pasteCellFromClipboard(targetDoc, field("hp"), intClip, index);
    expect(toInt.ok).toBe(true);
    expect(
      toInt.nextDoc!.resource.properties.find((p) => p.key === "hp")?.value
    ).toEqual({ kind: "int", value: 42 });

    // int -> float safely promoted
    const toFloat = pasteCellFromClipboard(
      targetDoc,
      field("speed"),
      intClip,
      index
    );
    expect(toFloat.ok).toBe(true);
    expect(
      toFloat.nextDoc!.resource.properties.find((p) => p.key === "speed")?.value
    ).toEqual({ kind: "float", value: 42 });

    // int -> String rejected
    expect(checkCellPasteCompatibility(intClip, field("title"), index).compatible).toBe(
      false
    );
    // int -> bool rejected
    expect(checkCellPasteCompatibility(intClip, field("enabled"), index).compatible).toBe(
      false
    );

    // float -> int rejected (lossy)
    const floatClip = copyCellToClipboard(
      srcDoc,
      field("speed"),
      { kind: "float", value: 2.75 },
      index
    )!;
    const floatToInt = pasteCellFromClipboard(
      targetDoc,
      field("hp"),
      floatClip,
      index
    );
    expect(floatToInt.ok).toBe(false);
    expect(floatToInt.nextDoc).toBeUndefined();

    // Vector2 vs Vector2i & String vs StringName rejected
    const vec2Clip = copyCellToClipboard(
      srcDoc,
      field("offset"),
      { kind: "vector2", x: 1.5, y: -2.5 },
      index
    )!;
    expect(checkCellPasteCompatibility(vec2Clip, field("offset"), index).compatible).toBe(
      true
    );
    expect(
      checkCellPasteCompatibility(vec2Clip, field("grid_pos"), index).compatible
    ).toBe(false);

    const strClip = copyCellToClipboard(
      srcDoc,
      field("title"),
      { kind: "string", value: "Knight" },
      index
    )!;
    expect(
      checkCellPasteCompatibility(strClip, field("tag_name"), index).compatible
    ).toBe(false);
  });

  it("validates enumRef and inline @export_enum compatibility strictly", () => {
    const doc = makeUnitDoc();
    const resEnumClip = copyCellToClipboard(
      doc,
      field("res_type"),
      { kind: "int", value: 2 },
      index
    )!;

    expect(
      checkCellPasteCompatibility(resEnumClip, field("res_type"), index).compatible
    ).toBe(true);
    expect(
      checkCellPasteCompatibility(resEnumClip, field("faction"), index).compatible
    ).toBe(false);
    expect(
      checkCellPasteCompatibility(resEnumClip, field("hp"), index).compatible
    ).toBe(false);

    const prioClip = copyCellToClipboard(
      doc,
      field("priority"),
      { kind: "int", value: 1 },
      index
    )!;
    expect(
      checkCellPasteCompatibility(prioClip, field("priority_copy"), index).compatible
    ).toBe(true);
    expect(
      checkCellPasteCompatibility(prioClip, field("phase"), index).compatible
    ).toBe(false);
  });

  it("deep-copies Arrays and Dictionaries with element/container type safety", () => {
    const srcDoc = makeUnitDoc();
    const tagsVal = {
      kind: "typed_array" as const,
      elementType: { kind: "builtin" as const, name: "String" },
      items: [
        { kind: "string" as const, value: "melee" },
        { kind: "string" as const, value: "heavy" },
      ],
    };
    const tagsClip = copyCellToClipboard(srcDoc, field("tags"), tagsVal, index)!;

    // Mutate source after copy — clipboard must stay isolated
    tagsVal.items.push({ kind: "string", value: "mutated" });

    const targetDoc = makeUnitDoc();
    const pastedTags = pasteCellFromClipboard(
      targetDoc,
      field("tags"),
      tagsClip,
      index
    );
    expect(pastedTags.ok).toBe(true);
    const pastedProp = pastedTags.nextDoc!.resource.properties.find(
      (p) => p.key === "tags"
    );
    expect(pastedProp?.value).toEqual({
      kind: "typed_array",
      elementType: { kind: "builtin", name: "String" },
      items: [
        { kind: "string", value: "melee" },
        { kind: "string", value: "heavy" },
      ],
    });

    // Array[String] -> Array[int] rejected
    expect(
      checkCellPasteCompatibility(tagsClip, field("int_list"), index).compatible
    ).toBe(false);

    // Array[int] -> Array[float] promotes items cleanly
    const intArrClip = copyCellToClipboard(
      srcDoc,
      field("int_list"),
      {
        kind: "typed_array",
        elementType: { kind: "builtin", name: "int" },
        items: [
          { kind: "int", value: 1 },
          { kind: "int", value: 2 },
        ],
      },
      index
    )!;
    const toFloatArr = pasteCellFromClipboard(
      targetDoc,
      field("float_list"),
      intArrClip,
      index
    );
    expect(toFloatArr.ok).toBe(true);
    expect(
      toFloatArr.nextDoc!.resource.properties.find((p) => p.key === "float_list")
        ?.value
    ).toEqual({
      kind: "typed_array",
      elementType: { kind: "builtin", name: "float" },
      items: [
        { kind: "float", value: 1 },
        { kind: "float", value: 2 },
      ],
    });

    // Array[Enum] mismatch rejected
    const resArrClip = copyCellToClipboard(
      srcDoc,
      field("res_types"),
      {
        kind: "typed_array",
        elementType: { kind: "builtin", name: "int" },
        items: [{ kind: "int", value: 1 }],
      },
      index
    )!;
    expect(
      checkCellPasteCompatibility(resArrClip, field("factions"), index).compatible
    ).toBe(false);

    // Dictionary deep copy & isolation
    const dictVal = {
      kind: "dict" as const,
      entries: [
        {
          key: { kind: "string" as const, value: "wood" },
          value: { kind: "int" as const, value: 50 },
        },
      ],
    };
    const dictClip = copyCellToClipboard(
      srcDoc,
      field("meta_dict"),
      dictVal,
      index
    )!;
    const pastedDict = pasteCellFromClipboard(
      targetDoc,
      field("meta_dict"),
      dictClip,
      index
    );
    expect(pastedDict.ok).toBe(true);
    // Mutating pasted dict must not affect original dictVal or clipboard
    const pastedDictVal = pastedDict.nextDoc!.resource.properties.find(
      (p) => p.key === "meta_dict"
    )!.value;
    if (pastedDictVal.kind === "dict") {
      pastedDictVal.entries[0].value = { kind: "int", value: 999 };
    }
    expect(dictVal.entries[0].value).toEqual({ kind: "int", value: 50 });

    // Typed Dictionary mismatch rejected
    const typedDictClip = copyCellToClipboard(
      srcDoc,
      field("typed_dict_a"),
      { kind: "dict", entries: [] },
      index
    )!;
    expect(
      checkCellPasteCompatibility(typedDictClip, field("typed_dict_b"), index)
        .compatible
    ).toBe(false);
    expect(
      checkCellPasteCompatibility(typedDictClip, field("meta_dict"), index)
        .compatible
    ).toBe(false);
  });

  it("remaps ExtResource IDs safely across documents and validates resource type", () => {
    const srcDoc = makeUnitDoc("1_unit");
    srcDoc.extResources.push({
      type: "Texture2D",
      uid: "uid://iconwood",
      path: "res://icons/wood.png",
      id: "2_src_tex",
    });
    const iconVal = { kind: "ext_resource" as const, id: "2_src_tex" };
    setPropertyInList(srcDoc.resource.properties, "icon", iconVal);

    const iconClip = copyCellToClipboard(srcDoc, field("icon"), iconVal, index)!;

    // Target doc already uses "2_src_tex" for a DIFFERENT file — paste must allocate/map cleanly
    const targetDoc = makeUnitDoc("1_unit");
    targetDoc.extResources.push({
      type: "Texture2D",
      uid: "uid://icongold",
      path: "res://icons/gold.png",
      id: "2_src_tex",
    });

    const pasted = pasteCellFromClipboard(targetDoc, field("icon"), iconClip, index);
    expect(pasted.ok).toBe(true);
    const nextDoc = pasted.nextDoc!;
    const iconProp = nextDoc.resource.properties.find((p) => p.key === "icon");
    expect(iconProp?.value.kind).toBe("ext_resource");
    if (iconProp?.value.kind === "ext_resource") {
      expect(iconProp.value.id).not.toBe("2_src_tex");
      const mappedExt = nextDoc.extResources.find((e) => e.id === iconProp.value.id);
      expect(mappedExt?.path).toBe("res://icons/wood.png");
      expect(mappedExt?.uid).toBe("uid://iconwood");
    }

    // Texture2D -> PackedScene rejected
    expect(
      checkCellPasteCompatibility(iconClip, field("prefab"), index).compatible
    ).toBe(false);
  });

  it("deep-clones inline SubResources (including nested SubResources) with unique non-conflicting IDs", () => {
    const srcDoc = makeUnitDoc("1_unit");
    const nestedCost = createSubResourceForClass(srcDoc, "CostEntry", index);
    setPropertyInList(nestedCost.properties, "res_type", { kind: "int", value: 2 });
    setPropertyInList(nestedCost.properties, "amount", { kind: "int", value: 120 });

    const dmgAction = createSubResourceForClass(srcDoc, "DamageAction", index);
    setPropertyInList(dmgAction.properties, "label", {
      kind: "string",
      value: "Fireball",
    });
    setPropertyInList(dmgAction.properties, "damage", { kind: "int", value: 80 });
    setPropertyInList(dmgAction.properties, "extra_cost", {
      kind: "sub_resource",
      id: nestedCost.id,
    });

    const srcVal = { kind: "sub_resource" as const, id: dmgAction.id };
    setPropertyInList(srcDoc.resource.properties, "primary_action", srcVal);

    const clip = copyCellToClipboard(
      srcDoc,
      field("primary_action"),
      srcVal,
      index,
      "mage.tres"
    )!;
    expect(clip.bundle.subResources.length).toBe(2);

    // Target doc already has a sub_resource with the SAME ID as dmgAction!
    const targetDoc = makeUnitDoc("1_unit");
    targetDoc.subResources.push({
      type: "Resource",
      id: dmgAction.id,
      properties: [],
    });

    // Concrete DamageAction pasted into DamageAction slot succeeds
    const pasted = pasteCellFromClipboard(
      targetDoc,
      field("damage_only"),
      clip,
      index
    );
    expect(pasted.ok).toBe(true);
    expect(pasted.clonedSubResourceCount).toBe(2);

    const nextDoc = pasted.nextDoc!;
    const prop = nextDoc.resource.properties.find((p) => p.key === "damage_only")!;
    expect(prop.value.kind).toBe("sub_resource");
    const pastedActionId = prop.value.kind === "sub_resource" ? prop.value.id : "";

    // Strictly brand-new ID, distinct from both source and existing target IDs
    expect(pastedActionId).not.toBe(dmgAction.id);
    const pastedActionSub = nextDoc.subResources.find((s) => s.id === pastedActionId)!;
    expect(pastedActionSub).toBeDefined();

    const pastedNestedRef = pastedActionSub.properties.find(
      (p) => p.key === "extra_cost"
    )!.value;
    expect(pastedNestedRef.kind).toBe("sub_resource");
    const pastedNestedId =
      pastedNestedRef.kind === "sub_resource" ? pastedNestedRef.id : "";
    expect(pastedNestedId).not.toBe(nestedCost.id);

    const pastedNestedSub = nextDoc.subResources.find((s) => s.id === pastedNestedId)!;
    expect(
      pastedNestedSub.properties.find((p) => p.key === "amount")?.value
    ).toEqual({ kind: "int", value: 120 });

    // Mutate pasted SubResource & nested SubResource — source doc MUST stay untouched!
    setPropertyInList(pastedActionSub.properties, "damage", {
      kind: "int",
      value: 999,
    });
    setPropertyInList(pastedNestedSub.properties, "amount", {
      kind: "int",
      value: 5,
    });
    expect(dmgAction.properties.find((p) => p.key === "damage")?.value).toEqual({
      kind: "int",
      value: 80,
    });
    expect(nestedCost.properties.find((p) => p.key === "amount")?.value).toEqual({
      kind: "int",
      value: 120,
    });

    // Serializing and re-parsing the pasted doc produces valid Godot 4 .tres with topological order
    const serialized = serializeTres(nextDoc);
    const reparsed = parseTres(serialized);
    expect(reparsed.header.loadSteps).toBe(
      reparsed.extResources.length + reparsed.subResources.length + 1
    );
    expect(serialized.indexOf(`id="${pastedNestedId}"`)).toBeLessThan(
      serialized.indexOf(`id="${pastedActionId}"`)
    );

    // Incompatible Resource class (DamageAction -> CostEntry) is rejected
    expect(
      checkCellPasteCompatibility(clip, field("cost_single"), index).compatible
    ).toBe(false);

    // Incompatible polymorphic instance (StunAction -> DamageAction) is rejected
    const stunSub = createSubResourceForClass(srcDoc, "StunAction", index);
    const stunClip = copyCellToClipboard(
      srcDoc,
      field("primary_action"),
      { kind: "sub_resource", id: stunSub.id },
      index
    )!;
    expect(
      checkCellPasteCompatibility(stunClip, field("damage_only"), index).compatible
    ).toBe(false);
    // But StunAction -> base SkillAction is compatible
    expect(
      checkCellPasteCompatibility(stunClip, field("primary_action"), index)
        .compatible
    ).toBe(true);
  });

  it("integrates paste with Undo/Redo snapshots and baselineDoc deep dirty state", () => {
    const srcDoc = makeUnitDoc("1_unit");
    const cost1 = createSubResourceForClass(srcDoc, "CostEntry", index);
    setPropertyInList(cost1.properties, "res_type", { kind: "int", value: 1 });
    setPropertyInList(cost1.properties, "amount", { kind: "int", value: 75 });
    const costArrVal = {
      kind: "typed_array" as const,
      elementType: { kind: "builtin" as const, name: "Resource" },
      items: [{ kind: "sub_resource" as const, id: cost1.id }],
    };
    setPropertyInList(srcDoc.resource.properties, "cost_list", costArrVal);

    const clip = copyCellToClipboard(srcDoc, field("cost_list"), costArrVal, index)!;

    // Target doc starts clean with empty cost_list
    const targetBaseline = makeUnitDoc("1_unit");
    let currentDoc = cloneTresDocument(targetBaseline);
    expect(
      computeRowDirtyState(targetBaseline, currentDoc, false, index, unitCls)
    ).toEqual({ dirtyFields: [], isDirty: false });

    // Paste into targetDoc & record Undo snapshot (same pattern as App.tsx handleUpdateRowDoc)
    const beforeSnapshot = cloneTresDocument(currentDoc);
    const pasteRes = pasteCellFromClipboard(
      currentDoc,
      field("cost_list"),
      clip,
      index
    );
    expect(pasteRes.ok).toBe(true);
    currentDoc = pasteRes.nextDoc!;
    const afterSnapshot = cloneTresDocument(currentDoc);

    // Dirty state must now flag `cost_list`
    expect(
      computeRowDirtyState(targetBaseline, currentDoc, false, index, unitCls)
    ).toEqual({ dirtyFields: ["cost_list"], isDirty: true });

    // Undo restores beforeSnapshot -> dirty state returns to completely clean!
    currentDoc = cloneTresDocument(beforeSnapshot);
    expect(
      computeRowDirtyState(targetBaseline, currentDoc, false, index, unitCls)
    ).toEqual({ dirtyFields: [], isDirty: false });

    // Redo re-applies afterSnapshot -> dirty state flags `cost_list` again!
    currentDoc = cloneTresDocument(afterSnapshot);
    expect(
      computeRowDirtyState(targetBaseline, currentDoc, false, index, unitCls)
    ).toEqual({ dirtyFields: ["cost_list"], isDirty: true });

    // Simulate save (refresh baselineDoc), then paste semantically identical SubResource again:
    // even with a fresh SubResource ID, deep semantic comparison recognizes zero real diff!
    const savedBaseline = cloneTresDocument(currentDoc);
    const pasteSameAgain = pasteCellFromClipboard(
      currentDoc,
      field("cost_list"),
      clip,
      index
    );
    expect(pasteSameAgain.ok).toBe(true);
    expect(
      computeRowDirtyState(
        savedBaseline,
        pasteSameAgain.nextDoc!,
        false,
        index,
        unitCls
      )
    ).toEqual({ dirtyFields: [], isDirty: false });
  });

  it("supports pasting into flattened SubResource child fields and marks parent field dirty", () => {
    const srcDoc = makeUnitDoc("1_unit");
    const costCls = index.classes["CostEntry"];
    const amountField = costCls.allFields.find((f) => f.name === "amount")!;

    const clip = copyCellToClipboard(
      srcDoc,
      field("hp"),
      { kind: "int", value: 300 },
      index
    )!;

    const targetBaseline = makeUnitDoc("1_unit");
    const pasted = pasteCellFromClipboard(
      targetBaseline,
      amountField,
      clip,
      index,
      field("cost_single")
    );
    expect(pasted.ok).toBe(true);
    expect(pasted.dirtyFieldName).toBe("cost_single");

    const dirty = computeRowDirtyState(
      targetBaseline,
      pasted.nextDoc!,
      false,
      index,
      unitCls
    );
    expect(dirty).toEqual({ dirtyFields: ["cost_single"], isDirty: true });
  });

  it("supports 1-to-many broadcast paste with strict type skipping and full deep-clone isolation", () => {
    const srcDoc = makeUnitDoc("1_unit");
    const costSub = createSubResourceForClass(srcDoc, "CostEntry", index);
    setPropertyInList(costSub.properties, "res_type", { kind: "int", value: 2 });
    setPropertyInList(costSub.properties, "amount", { kind: "int", value: 500 });
    const costVal = { kind: "sub_resource" as const, id: costSub.id };
    setPropertyInList(srcDoc.resource.properties, "cost_single", costVal);

    const costClip = copyCellToClipboard(
      srcDoc,
      field("cost_single"),
      costVal,
      index,
      "src.tres"
    )!;

    const docA = makeUnitDoc("1_unit");
    const docB = makeUnitDoc("1_unit");
    const docC = makeUnitDoc("1_unit");
    setPropertyInList(docC.resource.properties, "hp", { kind: "int", value: 777 });

    const docsMap = new Map<string, TresDocument>([
      ["res://a.tres", docA],
      ["res://b.tres", docB],
      ["res://c.tres", docC],
    ]);

    // Broadcast CostEntry to 2 compatible slots (docA.cost_single, docB.cost_single) + 1 incompatible slot (docC.hp)
    const batchRes = executeBatchPaste(
      docsMap,
      [
        { rowResPath: "res://a.tres", field: field("cost_single"), entry: costClip },
        { rowResPath: "res://b.tres", field: field("cost_single"), entry: costClip },
        { rowResPath: "res://c.tres", field: field("hp"), entry: costClip },
      ],
      index
    );

    expect(batchRes.pastedCount).toBe(2);
    expect(batchRes.skippedCount).toBe(1);
    expect(batchRes.updates.length).toBe(2); // docC untouched!

    const nextA = batchRes.updates.find((u) => u.rowResPath === "res://a.tres")!.nextDoc;
    const nextB = batchRes.updates.find((u) => u.rowResPath === "res://b.tres")!.nextDoc;
    const idA = (nextA.resource.properties.find((p) => p.key === "cost_single")!.value as { kind: "sub_resource"; id: string }).id;
    const idB = (nextB.resource.properties.find((p) => p.key === "cost_single")!.value as { kind: "sub_resource"; id: string }).id;

    expect(idA).not.toBe(costSub.id);
    expect(idB).not.toBe(costSub.id);

    // Mutate A's cloned SubResource — B and source MUST stay untouched!
    const subA = nextA.subResources.find((s) => s.id === idA)!;
    const subB = nextB.subResources.find((s) => s.id === idB)!;
    setPropertyInList(subA.properties, "amount", { kind: "int", value: 1 });
    expect(subB.properties.find((p) => p.key === "amount")?.value).toEqual({
      kind: "int",
      value: 500,
    });
    expect(costSub.properties.find((p) => p.key === "amount")?.value).toEqual({
      kind: "int",
      value: 500,
    });
  });

  it("accumulates multi-property block-to-block paste into one document per file with deep-cloned Dict & Array", () => {
    const srcDoc = makeUnitDoc("1_unit");
    const dictVal = {
      kind: "dict" as const,
      entries: [
        {
          key: { kind: "string" as const, value: "tier" },
          value: { kind: "int" as const, value: 3 },
        },
      ],
    };
    const tagsVal = {
      kind: "typed_array" as const,
      elementType: { kind: "builtin" as const, name: "String" },
      items: [{ kind: "string" as const, value: "boss" }],
    };

    const hpClip = copyCellToClipboard(srcDoc, field("hp"), { kind: "int", value: 250 }, index)!;
    const dictClip = copyCellToClipboard(srcDoc, field("meta_dict"), dictVal, index)!;
    const tagsClip = copyCellToClipboard(srcDoc, field("tags"), tagsVal, index)!;

    const target1 = makeUnitDoc("1_unit");
    const target2 = makeUnitDoc("1_unit");
    const docsMap = new Map<string, TresDocument>([
      ["res://t1.tres", target1],
      ["res://t2.tres", target2],
    ]);

    // Paste 3 properties into t1 AND 2 properties + 1 incompatible into t2 in one batch
    const res = executeBatchPaste(
      docsMap,
      [
        { rowResPath: "res://t1.tres", field: field("hp"), entry: hpClip },
        { rowResPath: "res://t1.tres", field: field("meta_dict"), entry: dictClip },
        { rowResPath: "res://t1.tres", field: field("tags"), entry: tagsClip },
        { rowResPath: "res://t2.tres", field: field("meta_dict"), entry: dictClip },
        { rowResPath: "res://t2.tres", field: field("tags"), entry: tagsClip },
        { rowResPath: "res://t2.tres", field: field("enabled"), entry: hpClip }, // int -> bool skipped
      ],
      index
    );

    expect(res.pastedCount).toBe(5);
    expect(res.skippedCount).toBe(1);
    expect(res.updates.length).toBe(2);

    const u1 = res.updates.find((u) => u.rowResPath === "res://t1.tres")!;
    const u2 = res.updates.find((u) => u.rowResPath === "res://t2.tres")!;
    expect(u1.dirtyFieldNames.sort()).toEqual(["hp", "meta_dict", "tags"]);
    expect(u2.dirtyFieldNames.sort()).toEqual(["meta_dict", "tags"]);

    // Verify Dict & Array isolation between t1 and t2
    const d1 = u1.nextDoc.resource.properties.find((p) => p.key === "meta_dict")!.value;
    const d2 = u2.nextDoc.resource.properties.find((p) => p.key === "meta_dict")!.value;
    if (d1.kind === "dict" && d2.kind === "dict") {
      d1.entries[0].value = { kind: "int", value: 999 };
      expect(d2.entries[0].value).toEqual({ kind: "int", value: 3 });
    }

    const a1 = u1.nextDoc.resource.properties.find((p) => p.key === "tags")!.value;
    const a2 = u2.nextDoc.resource.properties.find((p) => p.key === "tags")!.value;
    if (a1.kind === "typed_array" && a2.kind === "typed_array") {
      a1.items.push({ kind: "string", value: "mutated" });
      expect(a2.items).toEqual([{ kind: "string", value: "boss" }]);
    }
  });

  it("resolves Excel block-to-block paste tiling rules across all rectangular and edge cases", () => {
    // 1. Single target cell (1x1) -> paste full srcRows x srcCols
    expect(resolveBlockPastePlan(4, 1, 1, 1, true)).toEqual({
      pasteRows: 4,
      pasteCols: 1,
      mode: "single",
    });
    expect(resolveBlockPastePlan(2, 3, 1, 1, true)).toEqual({
      pasteRows: 2,
      pasteCols: 3,
      mode: "single",
    });

    // 2. Horizontal tiling: dstRows === 1 && dstCols % srcCols === 0
    // Copy 4x1 (1 col of 4 cells), select 1x3 horizontally -> expands downward to 4x3 (12 cells)
    expect(resolveBlockPastePlan(4, 1, 1, 3, true)).toEqual({
      pasteRows: 4,
      pasteCols: 3,
      mode: "tile_horizontal",
    });
    // Copy 2x2, select 1x4 horizontally -> expands downward to 2x4 (8 cells)
    expect(resolveBlockPastePlan(2, 2, 1, 4, true)).toEqual({
      pasteRows: 2,
      pasteCols: 4,
      mode: "tile_horizontal",
    });
    // Copy 1x4, select 1x8 horizontally -> 1x8 (8 cells)
    expect(resolveBlockPastePlan(1, 4, 1, 8, true)).toEqual({
      pasteRows: 1,
      pasteCols: 8,
      mode: "tile_horizontal",
    });

    // 3. Vertical tiling: dstCols === 1 && dstRows % srcRows === 0
    // Copy 1x4 (1 row of 4 cells), select 3x1 vertically -> expands rightward to 3x4 (12 cells)
    expect(resolveBlockPastePlan(1, 4, 3, 1, true)).toEqual({
      pasteRows: 3,
      pasteCols: 4,
      mode: "tile_vertical",
    });
    // Copy 2x2, select 6x1 vertically -> expands rightward to 6x2 (12 cells)
    expect(resolveBlockPastePlan(2, 2, 6, 1, true)).toEqual({
      pasteRows: 6,
      pasteCols: 2,
      mode: "tile_vertical",
    });
    // Copy 4x1, select 8x1 vertically -> 8x1 (8 cells)
    expect(resolveBlockPastePlan(4, 1, 8, 1, true)).toEqual({
      pasteRows: 8,
      pasteCols: 1,
      mode: "tile_vertical",
    });

    // 4. Bidirectional tiling: dstRows % srcRows === 0 && dstCols % srcCols === 0
    expect(resolveBlockPastePlan(2, 3, 4, 6, true)).toEqual({
      pasteRows: 4,
      pasteCols: 6,
      mode: "tile_both",
    });

    // 5. Non-multiple rectangles -> fallback to srcRows x srcCols from top-left
    expect(resolveBlockPastePlan(2, 2, 3, 4, true)).toEqual({
      pasteRows: 2,
      pasteCols: 2,
      mode: "fallback",
    });
    expect(resolveBlockPastePlan(2, 2, 1, 3, true)).toEqual({
      pasteRows: 2,
      pasteCols: 2,
      mode: "fallback",
    });
    expect(resolveBlockPastePlan(2, 2, 3, 1, true)).toEqual({
      pasteRows: 2,
      pasteCols: 2,
      mode: "fallback",
    });
    expect(resolveBlockPastePlan(4, 1, 2, 3, true)).toEqual({
      pasteRows: 4,
      pasteCols: 1,
      mode: "fallback",
    });

    // 6. Non-rectangular (discrete) selection -> fallback to srcRows x srcCols
    expect(resolveBlockPastePlan(2, 2, 4, 4, false)).toEqual({
      pasteRows: 2,
      pasteCols: 2,
      mode: "fallback",
    });
  });

  it("maps modulo source coordinates and clips cleanly at grid boundaries", () => {
    // 2x2 tiled onto 4x4 starting at (1, 1) inside a 4x4 grid -> clips to rows 1..3, cols 1..3 (3x3 = 9 cells)
    const { plan, cells } = planBlockPasteCells(2, 2, 1, 1, 4, 4, true, 4, 4);
    expect(plan).toEqual({ pasteRows: 4, pasteCols: 4, mode: "tile_both" });
    expect(cells.length).toBe(9);
    expect(cells[0]).toEqual({ visRow: 1, visCol: 1, srcRow: 0, srcCol: 0 });
    expect(cells[1]).toEqual({ visRow: 1, visCol: 2, srcRow: 0, srcCol: 1 });
    expect(cells[2]).toEqual({ visRow: 1, visCol: 3, srcRow: 0, srcCol: 0 });
    expect(cells[8]).toEqual({ visRow: 3, visCol: 3, srcRow: 0, srcCol: 0 });

    // 4x1 expanded onto 1x3 starting at (2, 1) in a 5x5 grid -> clips bottom row (only 3 rows fit x 3 cols = 9 cells)
    const clipped = planBlockPasteCells(4, 1, 2, 1, 1, 3, true, 5, 5);
    expect(clipped.plan).toEqual({
      pasteRows: 4,
      pasteCols: 3,
      mode: "tile_horizontal",
    });
    expect(clipped.cells.length).toBe(9);
    expect(clipped.cells.map((c) => c.visRow)).toEqual([
      2, 2, 2, 3, 3, 3, 4, 4, 4,
    ]);
    expect(clipped.cells.map((c) => c.srcRow)).toEqual([
      0, 0, 0, 1, 1, 1, 2, 2, 2,
    ]);
  });

  it("tiles 1-col×4-row copy across 3 files in transposed view (属性竖排) and 1-row×4-col across 3 files in classic view (文件竖排)", () => {
    const srcDoc = makeUnitDoc("1_unit");
    setPropertyInList(srcDoc.resource.properties, "hp", { kind: "int", value: 350 });
    setPropertyInList(srcDoc.resource.properties, "speed", { kind: "float", value: 5.5 });
    setPropertyInList(srcDoc.resource.properties, "enabled", { kind: "bool", value: false });
    setPropertyInList(srcDoc.resource.properties, "title", { kind: "string", value: "Paladin" });

    const fieldDefs = [field("hp"), field("speed"), field("enabled"), field("title")];
    const fieldKeys = fieldDefs.map((f) => f.name);
    const copiedEntries = fieldDefs.map(
      (f) =>
        copyCellToClipboard(
          srcDoc,
          f,
          srcDoc.resource.properties.find((p) => p.key === f.name)?.value,
          index,
          "src.tres"
        )!
    );

    const rowResPaths = [
      "res://src.tres",
      "res://u1.tres",
      "res://u2.tres",
      "res://u3.tres",
    ];

    const runViewPaste = (viewMode: "transposed" | "classic") => {
      const docsMap = new Map<string, TresDocument>([
        ["res://src.tres", cloneTresDocument(srcDoc)],
        ["res://u1.tres", makeUnitDoc("1_unit")],
        ["res://u2.tres", makeUnitDoc("1_unit")],
        ["res://u3.tres", makeUnitDoc("1_unit")],
      ]);

      // In transposed view: 4 visual rows (fields) x 1 visual col (file) -> select 1 visual row (hp) x 3 visual cols (u1..u3)
      // In classic view: 1 visual row (file) x 4 visual cols (fields) -> select 3 visual rows (u1..u3) x 1 visual col (hp)
      const clipRows = viewMode === "transposed" ? 4 : 1;
      const clipCols = viewMode === "transposed" ? 1 : 4;
      const clipMatrix: (CellClipboardEntry | null)[][] =
        viewMode === "transposed"
          ? copiedEntries.map((e) => [e])
          : [copiedEntries];

      const selectedKeys = new Set([
        cellKeyOf("res://u1.tres", "hp"),
        cellKeyOf("res://u2.tres", "hp"),
        cellKeyOf("res://u3.tres", "hp"),
      ]);

      const analysis = analyzeRectangularSelection(
        selectedKeys,
        rowResPaths,
        fieldKeys,
        viewMode
      )!;
      expect(analysis.isRectangular).toBe(true);

      const { visRowCount, visColCount } = getVisualGridDimensions(
        rowResPaths.length,
        fieldKeys.length,
        viewMode
      );
      const { plan, cells } = planBlockPasteCells(
        clipRows,
        clipCols,
        analysis.minVisRow,
        analysis.minVisCol,
        analysis.rowCount,
        analysis.colCount,
        analysis.isRectangular,
        visRowCount,
        visColCount
      );

      expect(plan.mode).toBe(
        viewMode === "transposed" ? "tile_horizontal" : "tile_vertical"
      );
      expect(cells.length).toBe(12);

      const targets: BatchPasteTargetCell[] = cells.map((c) => {
        const { rowIdx, fieldIdx } = fromVisualPos(c.visRow, c.visCol, viewMode);
        return {
          rowResPath: rowResPaths[rowIdx],
          field: fieldDefs[fieldIdx],
          entry: clipMatrix[c.srcRow][c.srcCol]!,
        };
      });

      const batchRes = executeBatchPaste(docsMap, targets, index);
      expect(batchRes.pastedCount).toBe(12);
      expect(batchRes.skippedCount).toBe(0);
      expect(batchRes.updates.length).toBe(3);

      for (const path of ["res://u1.tres", "res://u2.tres", "res://u3.tres"]) {
        const upd = batchRes.updates.find((u) => u.rowResPath === path)!;
        expect(upd.dirtyFieldNames.sort()).toEqual([
          "enabled",
          "hp",
          "speed",
          "title",
        ]);
        expect(
          upd.nextDoc.resource.properties.find((p) => p.key === "hp")?.value
        ).toEqual({ kind: "int", value: 350 });
        expect(
          upd.nextDoc.resource.properties.find((p) => p.key === "speed")?.value
        ).toEqual({ kind: "float", value: 5.5 });
        expect(
          upd.nextDoc.resource.properties.find((p) => p.key === "enabled")?.value
        ).toEqual({ kind: "bool", value: false });
        expect(
          upd.nextDoc.resource.properties.find((p) => p.key === "title")?.value
        ).toEqual({ kind: "string", value: "Paladin" });
      }
    };

    runViewPaste("transposed");
    runViewPaste("classic");
  });
});

describe("cellClipboard — array cells (single & multi-cell, ExtResource, SubResource GC & bilingual rejection)", () => {
  const index = buildTestIndex();
  const unitCls = index.classes["UnitData"];
  const field = (name: string): GdFieldDef => {
    const f = unitCls.allFields.find((x) => x.name === name);
    if (!f) throw new Error(`Missing field ${name}`);
    return f;
  };

  it("supports single-cell and multi-cell copy/paste for primitive arrays and Array[int] -> Array[float] promotion across Transposed & Classic views", () => {
    const srcDoc = makeUnitDoc("1_unit");
    const tagsVal = buildTypedArrayValue(
      srcDoc,
      field("tags"),
      [
        { kind: "string", value: "alpha" },
        { kind: "string", value: "beta" },
      ],
      index
    );
    const intVal = buildTypedArrayValue(
      srcDoc,
      field("int_list"),
      [
        { kind: "int", value: 3 },
        { kind: "int", value: 7 },
      ],
      index
    );
    setPropertyInList(srcDoc.resource.properties, "tags", tagsVal);
    setPropertyInList(srcDoc.resource.properties, "int_list", intVal);

    // Single-cell copy (works identically for collapsed array cells & flattened array header cells)
    const tagsClip = copyCellToClipboard(srcDoc, field("tags"), tagsVal, index, "src.tres")!;
    const intClip = copyCellToClipboard(srcDoc, field("int_list"), intVal, index, "src.tres")!;
    expect(tagsClip).not.toBeNull();
    expect(intClip).not.toBeNull();

    // Single-cell paste: Array[int] -> Array[float] promotes items cleanly
    const singleTarget = makeUnitDoc("1_unit");
    const promoted = pasteCellFromClipboard(
      singleTarget,
      field("float_list"),
      intClip,
      index
    );
    expect(promoted.ok).toBe(true);
    expect(
      promoted.nextDoc!.resource.properties.find((p) => p.key === "float_list")?.value
    ).toEqual({
      kind: "typed_array",
      elementType: { kind: "builtin", name: "float" },
      items: [
        { kind: "float", value: 3 },
        { kind: "float", value: 7 },
      ],
    });

    // Multi-cell broadcast + block paste in both Transposed and Classic views (including flattened __hdr__:field keys)
    const rowResPaths = ["res://u1.tres", "res://u2.tres", "res://u3.tres"];
    const fieldItems = [
      { key: "__hdr__:tags", def: field("tags") },
      { key: "float_list", def: field("float_list") },
    ];
    const fieldKeys = fieldItems.map((f) => f.key);

    for (const viewMode of ["transposed", "classic"] as const) {
      const docsMap = new Map<string, TresDocument>(
        rowResPaths.map((p) => [p, makeUnitDoc("1_unit")])
      );

      // Copy 2 array cells from one file: [tags, int_list] -> paste into [__hdr__:tags, float_list] across 3 files
      const clipRows = viewMode === "transposed" ? 2 : 1;
      const clipCols = viewMode === "transposed" ? 1 : 2;
      const clipMatrix: (CellClipboardEntry | null)[][] =
        viewMode === "transposed"
          ? [[tagsClip], [intClip]]
          : [[tagsClip, intClip]];

      const selectedKeys = new Set(
        rowResPaths.map((rp) => cellKeyOf(rp, "__hdr__:tags"))
      );
      const analysis = analyzeRectangularSelection(
        selectedKeys,
        rowResPaths,
        fieldKeys,
        viewMode
      )!;
      const { visRowCount, visColCount } = getVisualGridDimensions(
        rowResPaths.length,
        fieldKeys.length,
        viewMode
      );
      const { cells } = planBlockPasteCells(
        clipRows,
        clipCols,
        analysis.minVisRow,
        analysis.minVisCol,
        analysis.rowCount,
        analysis.colCount,
        analysis.isRectangular,
        visRowCount,
        visColCount
      );

      const targets: BatchPasteTargetCell[] = cells.map((c) => {
        const { rowIdx, fieldIdx } = fromVisualPos(c.visRow, c.visCol, viewMode);
        return {
          rowResPath: rowResPaths[rowIdx],
          field: fieldItems[fieldIdx].def,
          entry: clipMatrix[c.srcRow][c.srcCol]!,
        };
      });

      const batch = executeBatchPaste(docsMap, targets, index);
      expect(batch.pastedCount).toBe(6);
      expect(batch.skippedCount).toBe(0);
      expect(batch.updates.length).toBe(3);

      for (const upd of batch.updates) {
        expect(
          upd.nextDoc.resource.properties.find((p) => p.key === "tags")?.value
        ).toEqual({
          kind: "typed_array",
          elementType: { kind: "builtin", name: "String" },
          items: [
            { kind: "string", value: "alpha" },
            { kind: "string", value: "beta" },
          ],
        });
        expect(
          upd.nextDoc.resource.properties.find((p) => p.key === "float_list")?.value
        ).toEqual({
          kind: "typed_array",
          elementType: { kind: "builtin", name: "float" },
          items: [
            { kind: "float", value: 3 },
            { kind: "float", value: 7 },
          ],
        });
      }
    }
  });

  it("validates enum arrays strictly and reports clear bilingual skip reasons on mismatch", () => {
    const srcDoc = makeUnitDoc("1_unit");
    const enumArrVal = buildTypedArrayValue(
      srcDoc,
      field("res_types"),
      [
        { kind: "int", value: 0 },
        { kind: "int", value: 2 },
      ],
      index
    );
    const clip = copyCellToClipboard(srcDoc, field("res_types"), enumArrVal, index)!;

    // Matching enum array succeeds
    const targetDoc = makeUnitDoc("1_unit");
    const okRes = pasteCellFromClipboard(targetDoc, field("res_types"), clip, index);
    expect(okRes.ok).toBe(true);
    expect(
      okRes.nextDoc!.resource.properties.find((p) => p.key === "res_types")?.value
    ).toEqual({
      kind: "typed_array",
      elementType: { kind: "builtin", name: "int" },
      items: [
        { kind: "int", value: 0 },
        { kind: "int", value: 2 },
      ],
    });

    // Different enum array & scalar/wrong-element array rejected with clear bilingual reasons
    try {
      setCurrentUiLocale("zh");
      const zhEnumErr = checkCellPasteCompatibility(clip, field("factions"), index);
      expect(zhEnumErr.compatible).toBe(false);
      expect(zhEnumErr.reason).toContain("枚举");

      const zhElemErr = checkCellPasteCompatibility(clip, field("int_list"), index);
      expect(zhElemErr.compatible).toBe(false);
      expect(zhElemErr.reason).toContain("数组元素类型不匹配");

      const zhScalarErr = checkCellPasteCompatibility(clip, field("res_type"), index);
      expect(zhScalarErr.compatible).toBe(false);
      expect(zhScalarErr.reason).toContain("类型不匹配");

      setCurrentUiLocale("en");
      const enEnumErr = checkCellPasteCompatibility(clip, field("factions"), index);
      expect(enEnumErr.compatible).toBe(false);
      expect(enEnumErr.reason).toContain("Array enum type mismatch");

      const enElemErr = checkCellPasteCompatibility(clip, field("int_list"), index);
      expect(enElemErr.compatible).toBe(false);
      expect(enElemErr.reason).toContain("Array element type mismatch");
    } finally {
      setCurrentUiLocale("zh");
    }
  });

  it("registers missing ExtResources across files for Array[Texture2D] and checks resource inheritance compatibility", () => {
    const srcDoc = makeUnitDoc("1_unit");
    srcDoc.extResources.push(
      {
        type: "Texture2D",
        uid: "uid://iconwood",
        path: "res://icons/wood.png",
        id: "2_tex_a",
      },
      {
        type: "Texture2D",
        uid: "uid://icongold",
        path: "res://icons/gold.png",
        id: "3_tex_b",
      }
    );
    const texArrVal = buildTypedArrayValue(
      srcDoc,
      field("icon_list"),
      [
        { kind: "ext_resource", id: "2_tex_a" },
        { kind: "ext_resource", id: "3_tex_b" },
      ],
      index
    );
    setPropertyInList(srcDoc.resource.properties, "icon_list", texArrVal);
    const clip = copyCellToClipboard(srcDoc, field("icon_list"), texArrVal, index)!;

    // Target doc uses colliding ID "2_tex_a" for a DIFFERENT resource and lacks both icons
    const targetDoc = makeUnitDoc("1_unit");
    targetDoc.extResources.push({
      type: "PackedScene",
      uid: "uid://scntower",
      path: "res://scenes/tower.tscn",
      id: "2_tex_a",
    });

    // Cross-file paste into Array[Texture2D] auto-registers both missing ext_resources without ID collision
    const pastedTex = pasteCellFromClipboard(targetDoc, field("icon_list"), clip, index);
    expect(pastedTex.ok).toBe(true);
    const nextTexDoc = pastedTex.nextDoc!;
    const prop = nextTexDoc.resource.properties.find((p) => p.key === "icon_list")!;
    expect(prop.value.kind).toBe("typed_array");
    if (prop.value.kind === "typed_array") {
      expect(prop.value.items.length).toBe(2);
      const resolvedPaths = prop.value.items.map((it) => {
        expect(it.kind).toBe("ext_resource");
        const id = it.kind === "ext_resource" ? it.id : "";
        expect(id).not.toBe("2_tex_a");
        return nextTexDoc.extResources.find((e) => e.id === id)?.path;
      });
      expect(resolvedPaths).toEqual(["res://icons/wood.png", "res://icons/gold.png"]);
    }

    // Inheritance compatibility: Array[Texture2D] -> Array[Resource] succeeds and registers ext_resources
    const pastedGeneric = pasteCellFromClipboard(
      makeUnitDoc("1_unit"),
      field("generic_res_list"),
      clip,
      index
    );
    expect(pastedGeneric.ok).toBe(true);
    expect(
      pastedGeneric.nextDoc!.extResources.map((e) => e.path)
    ).toEqual(
      expect.arrayContaining(["res://icons/wood.png", "res://icons/gold.png"])
    );

    // Incompatible resource arrays rejected
    expect(
      checkCellPasteCompatibility(clip, field("prefab_list"), index).compatible
    ).toBe(false);
    expect(
      checkCellPasteCompatibility(clip, field("actions"), index).compatible
    ).toBe(false);
  });

  it("deep-clones Array[SubResource] with unique IDs, GCs overwritten orphan SubResources, and keeps .tres roundtrip & Undo/Redo consistent", () => {
    const srcDoc = makeUnitDoc("1_unit");
    const srcNestedCost = createSubResourceForClass(srcDoc, "CostEntry", index);
    setPropertyInList(srcNestedCost.properties, "amount", { kind: "int", value: 90 });

    const srcDmg = createSubResourceForClass(srcDoc, "DamageAction", index);
    setPropertyInList(srcDmg.properties, "label", { kind: "string", value: "Meteor" });
    setPropertyInList(srcDmg.properties, "damage", { kind: "int", value: 150 });
    setPropertyInList(srcDmg.properties, "extra_cost", {
      kind: "sub_resource",
      id: srcNestedCost.id,
    });

    const srcArrVal = buildTypedArrayValue(
      srcDoc,
      field("actions"),
      [{ kind: "sub_resource", id: srcDmg.id }],
      index
    );
    setPropertyInList(srcDoc.resource.properties, "actions", srcArrVal);

    const clip = copyCellToClipboard(srcDoc, field("actions"), srcArrVal, index, "src.tres")!;
    expect(clip.bundle.subResources.length).toBe(2);

    // Target doc already holds an existing inline SubResource array + an unrelated retained SubResource
    const targetBaseline = makeUnitDoc("1_unit");
    const oldAction = createSubResourceForClass(targetBaseline, "StunAction", index);
    setPropertyInList(oldAction.properties, "duration", { kind: "float", value: 3.0 });
    const oldActionArr = buildTypedArrayValue(
      targetBaseline,
      field("actions"),
      [{ kind: "sub_resource", id: oldAction.id }],
      index
    );
    setPropertyInList(targetBaseline.resource.properties, "actions", oldActionArr);

    const keepCost = createSubResourceForClass(targetBaseline, "CostEntry", index);
    setPropertyInList(keepCost.properties, "amount", { kind: "int", value: 40 });
    setPropertyInList(targetBaseline.resource.properties, "cost_single", {
      kind: "sub_resource",
      id: keepCost.id,
    });

    // 1. Single paste into Array[SkillAction] deep-clones & GCs oldAction immediately while preserving keepCost
    const beforeUndo = cloneTresDocument(targetBaseline);
    const pasted = pasteCellFromClipboard(
      targetBaseline,
      field("actions"),
      clip,
      index
    );
    expect(pasted.ok).toBe(true);
    const nextDoc = pasted.nextDoc!;

    // Old overwritten SubResource MUST be GC'd from in-memory doc.subResources immediately
    expect(nextDoc.subResources.some((s) => s.id === oldAction.id)).toBe(false);
    // Unrelated SubResource MUST stay intact
    expect(nextDoc.subResources.some((s) => s.id === keepCost.id)).toBe(true);
    // Exactly 3 reachable SubResources: keepCost + cloned DamageAction + cloned CostEntry
    expect(nextDoc.subResources.length).toBe(3);

    const actionsProp = nextDoc.resource.properties.find((p) => p.key === "actions")!;
    expect(actionsProp.value.kind).toBe("typed_array");
    if (actionsProp.value.kind === "typed_array") {
      const clonedRef = actionsProp.value.items[0];
      expect(clonedRef.kind).toBe("sub_resource");
      const clonedId = clonedRef.kind === "sub_resource" ? clonedRef.id : "";
      expect(clonedId).not.toBe(srcDmg.id);
      expect(clonedId).not.toBe(oldAction.id);
    }

    // Serialization + re-parse roundtrip matches in-memory SubResources & topological order
    const serialized = serializeTres(nextDoc);
    expect(serialized).not.toContain(oldAction.id);
    const reparsed = parseTres(serialized);
    expect(reparsed.subResources.length).toBe(nextDoc.subResources.length);
    expect(reparsed.header.loadSteps).toBe(
      reparsed.extResources.length + reparsed.subResources.length + 1
    );

    // Undo / Redo consistency
    expect(
      computeRowDirtyState(targetBaseline, nextDoc, false, index, unitCls)
    ).toEqual({ dirtyFields: ["actions"], isDirty: true });
    expect(
      computeRowDirtyState(targetBaseline, beforeUndo, false, index, unitCls)
    ).toEqual({ dirtyFields: [], isDirty: false });

    // 2. Batch paste into multiple target docs (including subtype target damage_list + incompatible target)
    const batchDocA = cloneTresDocument(targetBaseline);
    const batchDocB = cloneTresDocument(targetBaseline);
    const batchRes = executeBatchPaste(
      new Map([
        ["res://a.tres", batchDocA],
        ["res://b.tres", batchDocB],
      ]),
      [
        { rowResPath: "res://a.tres", field: field("actions"), entry: clip },
        { rowResPath: "res://b.tres", field: field("damage_list"), entry: clip },
        { rowResPath: "res://b.tres", field: field("icon_list"), entry: clip }, // inline SubResource -> Array[Texture2D] rejected
      ],
      index
    );
    expect(batchRes.pastedCount).toBe(2);
    expect(batchRes.skippedCount).toBe(1);

    const updA = batchRes.updates.find((u) => u.rowResPath === "res://a.tres")!;
    const updB = batchRes.updates.find((u) => u.rowResPath === "res://b.tres")!;
    expect(updA.nextDoc.subResources.some((s) => s.id === oldAction.id)).toBe(false);
    expect(updB.nextDoc.subResources.length).toBe(4); // keepCost + untouched oldAction + 2 newly cloned for damage_list

    // 3. Pasting an empty Array[SkillAction] over populated actions GCs all old action SubResources
    const emptyClip = copyCellToClipboard(
      makeUnitDoc("1_unit"),
      field("actions"),
      { kind: "array", items: [] },
      index
    )!;
    const cleared = pasteCellFromClipboard(nextDoc, field("actions"), emptyClip, index);
    expect(cleared.ok).toBe(true);
    expect(cleared.nextDoc!.subResources.map((s) => s.id)).toEqual([keepCost.id]);

    // 4. Polymorphic mismatch: Array[SkillAction] containing StunAction -> Array[DamageAction] rejected
    const stunDoc = makeUnitDoc("1_unit");
    const stunSub = createSubResourceForClass(stunDoc, "StunAction", index);
    const stunArrVal = buildTypedArrayValue(
      stunDoc,
      field("actions"),
      [{ kind: "sub_resource", id: stunSub.id }],
      index
    );
    const stunClip = copyCellToClipboard(stunDoc, field("actions"), stunArrVal, index)!;
    expect(
      checkCellPasteCompatibility(stunClip, field("damage_list"), index).compatible
    ).toBe(false);
  });
});
