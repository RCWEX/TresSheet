import { describe, expect, it } from "vitest";
import { buildGdProjectIndex } from "../src/godot/gdParser";
import { parseTres } from "../src/godot/tresParser";
import {
  getSubResourceClassChoices,
  isSubResourceClassDirectlyInstantiable,
} from "../src/godot/subResourceOps";
import {
  copyCellToClipboard,
  executeBatchPaste,
} from "../src/godot/cellClipboard";
import { executeBatchClear } from "../src/godot/cellReset";
import { GdFieldDef } from "../src/godot/types";

const ABSTRACT_INDEX = buildGdProjectIndex(
  [
    {
      resPath: "res://scripts/abstract_effect.gd",
      uid: "uid://abseff",
      content: `@abstract
class_name AbstractEffect
extends Resource

@export var power: int = 10
@export var label: String = "base"
`,
    },
    {
      resPath: "res://scripts/inline_abstract.gd",
      uid: "uid://inlabs",
      content: `@tool
@abstract class_name InlineAbstractEffect
extends Resource

@export var radius: float = 2.0
`,
    },
    {
      resPath: "res://scripts/concrete_effect.gd",
      uid: "uid://conceff",
      content: `class_name ConcreteEffect
extends AbstractEffect

@export var bonus: int = 5

@abstract
func apply() -> void:
	pass
`,
    },
    {
      resPath: "res://scripts/holder.gd",
      uid: "uid://holder",
      content: `class_name EffectHolder
extends Resource

@export var abs_fx: AbstractEffect
@export var conc_fx: ConcreteEffect
`,
    },
  ],
  {
    "res://scripts/abstract_effect.gd": "uid://abseff",
    "res://scripts/inline_abstract.gd": "uid://inlabs",
    "res://scripts/concrete_effect.gd": "uid://conceff",
    "res://scripts/holder.gd": "uid://holder",
  }
);

describe("@abstract parsing & SubResource null column instantiability", () => {
  it("parses class-level @abstract (standalone and inline) without false positives on @abstract func", () => {
    expect(ABSTRACT_INDEX.classes["AbstractEffect"].isAbstract).toBe(true);
    expect(ABSTRACT_INDEX.classes["InlineAbstractEffect"].isAbstract).toBe(true);
    expect(ABSTRACT_INDEX.classes["ConcreteEffect"].isAbstract).toBeUndefined();
    expect(ABSTRACT_INDEX.classes["EffectHolder"].isAbstract).toBeUndefined();
  });

  it("blocks direct instantiation for abstract classes and excludes them from inline SubResource choices", () => {
    expect(
      isSubResourceClassDirectlyInstantiable("AbstractEffect", ABSTRACT_INDEX)
    ).toBe(false);
    expect(
      isSubResourceClassDirectlyInstantiable("InlineAbstractEffect", ABSTRACT_INDEX)
    ).toBe(false);
    expect(
      isSubResourceClassDirectlyInstantiable("ConcreteEffect", ABSTRACT_INDEX)
    ).toBe(true);
    expect(
      isSubResourceClassDirectlyInstantiable("Resource", ABSTRACT_INDEX)
    ).toBe(false);

    // AbstractEffect choices exclude AbstractEffect itself and offer concrete subclass ConcreteEffect
    expect(getSubResourceClassChoices("AbstractEffect", ABSTRACT_INDEX)).toEqual([
      "ConcreteEffect",
    ]);
    expect(getSubResourceClassChoices("Resource", ABSTRACT_INDEX)).toEqual([
      "ConcreteEffect",
      "EffectHolder",
    ]);
  });

  it("auto-creates ONE inline SubResource when batch-pasting into multiple null concrete child cells, and blocks abstract null cells cleanly", () => {
    const raw = `[gd_resource type="Resource" script_class="EffectHolder" load_steps=2 format=3]

[ext_resource type="Script" uid="uid://holder" path="res://scripts/holder.gd" id="1_hold"]

[resource]
script = ExtResource("1_hold")
`;
    const doc = parseTres(raw);
    const holderCls = ABSTRACT_INDEX.classes["EffectHolder"];
    const concParent = holderCls.allFields.find((f) => f.name === "conc_fx")!;
    const absParent = holderCls.allFields.find((f) => f.name === "abs_fx")!;
    const concCls = ABSTRACT_INDEX.classes["ConcreteEffect"];
    const powerField = concCls.allFields.find((f) => f.name === "power")!;
    const bonusField = concCls.allFields.find((f) => f.name === "bonus")!;

    const intEntry = copyCellToClipboard(
      doc,
      powerField,
      { kind: "int", value: 77 },
      ABSTRACT_INDEX
    )!;

    // 1. Pasting into two blank child cells of concrete `null` SubResource creates ONE SubResource in ONE update
    const concPaste = executeBatchPaste(
      new Map([["res://h.tres", doc]]),
      [
        {
          rowResPath: "res://h.tres",
          field: powerField,
          parentSubField: concParent,
          entry: intEntry,
        },
        {
          rowResPath: "res://h.tres",
          field: bonusField,
          parentSubField: concParent,
          entry: intEntry,
        },
      ],
      ABSTRACT_INDEX
    );

    expect(concPaste.pastedCount).toBe(2);
    expect(concPaste.updates).toHaveLength(1);
    const nextDoc = concPaste.updates[0].nextDoc;
    expect(nextDoc.subResources).toHaveLength(1);
    const createdSub = nextDoc.subResources[0];
    expect(createdSub.properties.find((p) => p.key === "power")?.value).toEqual({
      kind: "int",
      value: 77,
    });
    expect(createdSub.properties.find((p) => p.key === "bonus")?.value).toEqual({
      kind: "int",
      value: 77,
    });
    // Original doc remains `null` (single Undo restores to `null`)
    expect(doc.subResources).toHaveLength(0);

    // 2. Pasting into abstract `null` SubResource child cell is blocked with zero mutation
    const absPaste = executeBatchPaste(
      new Map([["res://h.tres", doc]]),
      [
        {
          rowResPath: "res://h.tres",
          field: powerField,
          parentSubField: absParent,
          entry: intEntry,
        },
      ],
      ABSTRACT_INDEX
    );
    expect(absPaste.pastedCount).toBe(0);
    expect(absPaste.skippedCount).toBe(1);
    expect(absPaste.updates).toHaveLength(0);
    expect(absPaste.firstErrorReason).toContain("不可直接实例化");
  });

  it("skips flattened SubResource child fields when parent header is cleared in the same batch Delete", () => {
    const raw = `[gd_resource type="Resource" script_class="EffectHolder" load_steps=4 format=3]

[ext_resource type="Script" uid="uid://holder" path="res://scripts/holder.gd" id="1_hold"]
[ext_resource type="Script" uid="uid://conceff" path="res://scripts/concrete_effect.gd" id="2_conc"]

[sub_resource type="Resource" id="Resource_c1"]
script = ExtResource("2_conc")
power = 99
bonus = 12

[resource]
script = ExtResource("1_hold")
conc_fx = SubResource("Resource_c1")
`;
    const doc = parseTres(raw);
    const holderCls = ABSTRACT_INDEX.classes["EffectHolder"];
    const concParent = holderCls.allFields.find((f) => f.name === "conc_fx")!;
    const concCls = ABSTRACT_INDEX.classes["ConcreteEffect"];
    const powerField: GdFieldDef = concCls.allFields.find((f) => f.name === "power")!;

    const res = executeBatchClear(
      new Map([["res://h.tres", doc]]),
      [
        {
          rowResPath: "res://h.tres",
          field: powerField,
          parentSubField: concParent,
        },
        {
          rowResPath: "res://h.tres",
          field: concParent,
        },
      ],
      ABSTRACT_INDEX
    );

    expect(res.clearedCount).toBe(1);
    expect(res.updates).toHaveLength(1);
    const nextDoc = res.updates[0].nextDoc;
    expect(
      nextDoc.resource.properties.find((p) => p.key === "conc_fx")
    ).toBeUndefined();
    expect(nextDoc.subResources).toHaveLength(0);
  });
});
