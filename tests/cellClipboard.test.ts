import { describe, expect, it } from "vitest";
import { buildGdProjectIndex } from "../src/godot/gdParser";
import { computeRowDirtyState } from "../src/godot/dirtyState";
import {
  checkCellPasteCompatibility,
  copyCellToClipboard,
  executeBatchPaste,
  pasteCellFromClipboard,
} from "../src/godot/cellClipboard";
import {
  cloneTresDocument,
  createSubResourceForClass,
  setPropertyInList,
} from "../src/godot/subResourceOps";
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
@export var tags: Array[String] = []
@export var int_list: Array[int] = []
@export var float_list: Array[float] = []
@export var res_types: Array[GameDefs.ResourceType] = []
@export var factions: Array[GameDefs.Faction] = []
@export var primary_action: SkillAction
@export var damage_only: DamageAction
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
});
