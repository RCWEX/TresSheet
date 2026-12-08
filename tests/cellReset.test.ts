import { describe, expect, it } from "vitest";
import { executeBatchReset } from "../src/godot/cellReset";
import { parseTres } from "../src/godot/tresParser";
import { serializeTres } from "../src/godot/tresSerializer";
import { GdFieldDef, GdProjectIndex, TresDocument } from "../src/godot/types";

const EMPTY_INDEX: GdProjectIndex = {
  classes: {},
  enums: {
    "Test.Kind": {
      ownerClass: "Test",
      name: "Kind",
      values: [
        { name: "FIRST", value: 1 },
        { name: "SECOND", value: 2 },
      ],
    },
  },
  scriptPathToClass: {},
  uidMap: {},
  projectFiles: [],
  tresScriptClasses: {},
};

function makeField(
  name: string,
  kind: GdFieldDef["kind"],
  rawType: string,
  extra: Partial<GdFieldDef> = {}
): GdFieldDef {
  return {
    name,
    kind,
    rawType,
    definedIn: "Test",
    ...extra,
  };
}

describe("cellReset", () => {
  it("removes override keys across multiple cell types and rows into atomic batch updates", () => {
    const sampleTres = `[gd_resource type="Resource" script_class="Test" load_steps=2 format=3]

[ext_resource type="Texture2D" path="res://icon.png" id="1_abc"]

[resource]
title = "Sample"
hp = 250
speed = 3.5
enabled = true
icon = ExtResource("1_abc")
tags = Array[String](["a", "b"])
meta_dict = { "k": 1 }
kind = 2
kept = 42
`;
    const doc1 = parseTres(sampleTres);
    const doc2 = parseTres(sampleTres);
    const docs = new Map<string, TresDocument>([
      ["res://a.tres", doc1],
      ["res://b.tres", doc2],
    ]);

    const fields = {
      title: makeField("title", "String", "String"),
      hp: makeField("hp", "int", "int"),
      speed: makeField("speed", "float", "float"),
      enabled: makeField("enabled", "bool", "bool"),
      icon: makeField("icon", "ext_resource", "Texture2D", {
        resourceType: "Texture2D",
      }),
      tags: makeField("tags", "array", "Array[String]", {
        elementKind: "String",
        elementRawType: "String",
      }),
      meta_dict: makeField("meta_dict", "readonly", "Dictionary"),
      kind: makeField("kind", "enum", "Kind", { enumRef: "Test.Kind" }),
    };

    const res = executeBatchReset(
      docs,
      [
        { rowResPath: "res://a.tres", field: fields.title },
        { rowResPath: "res://a.tres", field: fields.hp },
        { rowResPath: "res://a.tres", field: fields.speed },
        { rowResPath: "res://a.tres", field: fields.enabled },
        { rowResPath: "res://a.tres", field: fields.icon },
        { rowResPath: "res://a.tres", field: fields.tags },
        { rowResPath: "res://a.tres", field: fields.meta_dict },
        { rowResPath: "res://a.tres", field: fields.kind },
        { rowResPath: "res://b.tres", field: fields.hp },
      ],
      EMPTY_INDEX
    );

    expect(res.resetCount).toBe(9);
    expect(res.skippedCount).toBe(0);
    expect(res.alreadyDefaultCount).toBe(0);
    // Consolidated per file: 2 updates total (one per affected .tres)
    expect(res.updates).toHaveLength(2);

    const updA = res.updates.find((u) => u.rowResPath === "res://a.tres")!;
    const propA = (k: string) =>
      updA.nextDoc.resource.properties.find((p) => p.key === k);

    expect(propA("title")).toBeUndefined();
    expect(propA("hp")).toBeUndefined();
    expect(propA("speed")).toBeUndefined();
    expect(propA("enabled")).toBeUndefined();
    expect(propA("icon")).toBeUndefined();
    expect(propA("tags")).toBeUndefined();
    expect(propA("meta_dict")).toBeUndefined();
    expect(propA("kind")).toBeUndefined();
    // Unselected properties stay untouched
    expect(propA("kept")?.value).toEqual({ kind: "int", value: 42 });

    // Original doc1 is not mutated (preserves clean undo snapshot)
    expect(doc1.resource.properties.find((p) => p.key === "hp")?.value).toEqual({
      kind: "int",
      value: 250,
    });

    const updB = res.updates.find((u) => u.rowResPath === "res://b.tres")!;
    expect(
      updB.nextDoc.resource.properties.find((p) => p.key === "hp")
    ).toBeUndefined();
    expect(
      updB.nextDoc.resource.properties.find((p) => p.key === "title")?.value
    ).toEqual({ kind: "string", value: "Sample" });
  });

  it("skips implicit-default cells and unsupported readonly fields without creating empty updates", () => {
    const sampleTres = `[gd_resource type="Resource" script_class="Test" load_steps=2 format=3]

[sub_resource type="Curve" id="Curve_1"]
point_count = 0

[resource]
motion_curve = SubResource("Curve_1")
`;
    const doc = parseTres(sampleTres);
    const docs = new Map<string, TresDocument>([["res://a.tres", doc]]);

    const hpField = makeField("hp", "int", "int", {
      defaultValue: { kind: "int", value: 100 },
    });
    const curveField = makeField("motion_curve", "readonly", "Curve");

    // 1. Only implicit-default cell -> no updates, no undo entry
    const resDefaultOnly = executeBatchReset(
      docs,
      [{ rowResPath: "res://a.tres", field: hpField }],
      EMPTY_INDEX
    );
    expect(resDefaultOnly.updates).toHaveLength(0);
    expect(resDefaultOnly.resetCount).toBe(0);
    expect(resDefaultOnly.alreadyDefaultCount).toBe(1);
    expect(resDefaultOnly.skippedCount).toBe(0);

    // 2. Implicit-default + unsupported Curve -> still no updates
    const resMixed = executeBatchReset(
      docs,
      [
        { rowResPath: "res://a.tres", field: hpField },
        { rowResPath: "res://a.tres", field: curveField },
      ],
      EMPTY_INDEX
    );
    expect(resMixed.updates).toHaveLength(0);
    expect(resMixed.resetCount).toBe(0);
    expect(resMixed.alreadyDefaultCount).toBe(1);
    expect(resMixed.skippedCount).toBe(1);
  });

  it("garbage-collects orphaned sub_resources when resetting a sub_resource reference field", () => {
    const sampleTres = `[gd_resource type="Resource" script_class="UnitData" load_steps=6 format=3]

[ext_resource type="Script" path="res://scripts/unit_data.gd" id="1_unit"]
[ext_resource type="Script" path="res://scripts/ability.gd" id="2_abil"]
[ext_resource type="Script" path="res://scripts/mod.gd" id="3_mod"]

[sub_resource type="Resource" id="Resource_mod1"]
script = ExtResource("3_mod")
delta = 4.0

[sub_resource type="Resource" id="Resource_abil1"]
script = ExtResource("2_abil")
modifier = SubResource("Resource_mod1")

[sub_resource type="Resource" id="Resource_keep1"]
script = ExtResource("3_mod")
delta = 1.0

[resource]
script = ExtResource("1_unit")
primary_ability = SubResource("Resource_abil1")
passive_mod = SubResource("Resource_keep1")
`;
    const doc = parseTres(sampleTres);
    const docs = new Map<string, TresDocument>([["res://unit.tres", doc]]);
    const abilityField = makeField("primary_ability", "sub_resource", "AbilityData", {
      resourceType: "AbilityData",
    });

    const res = executeBatchReset(
      docs,
      [{ rowResPath: "res://unit.tres", field: abilityField }],
      EMPTY_INDEX
    );

    expect(res.resetCount).toBe(1);
    expect(res.updates).toHaveLength(1);
    const nextDoc = res.updates[0].nextDoc;

    // Property key removed
    expect(
      nextDoc.resource.properties.find((p) => p.key === "primary_ability")
    ).toBeUndefined();
    // Orphaned Resource_abil1 AND its nested child Resource_mod1 are GC'd, while Resource_keep1 stays
    expect(nextDoc.subResources.map((s) => s.id)).toEqual(["Resource_keep1"]);

    // Serialized .tres contains no orphaned sub_resources and valid load_steps
    const serialized = serializeTres(nextDoc);
    expect(serialized).not.toContain("primary_ability");
    expect(serialized).not.toContain("Resource_abil1");
    expect(serialized).not.toContain("Resource_mod1");
    expect(serialized).toContain("Resource_keep1");
    expect(serialized).toContain("load_steps=5");

    // Original doc remains intact for Ctrl+Z undo restoration
    expect(doc.subResources.map((s) => s.id)).toEqual([
      "Resource_mod1",
      "Resource_abil1",
      "Resource_keep1",
    ]);
    expect(
      doc.resource.properties.find((p) => p.key === "primary_ability")
    ).toBeDefined();
  });

  it("removes only the child property key when resetting a flattened sub_resource child field", () => {
    const sampleTres = `[gd_resource type="Resource" script_class="UnitData" load_steps=4 format=3]

[ext_resource type="Script" path="res://scripts/unit_data.gd" id="1_unit"]
[ext_resource type="Script" path="res://scripts/cost.gd" id="2_cost"]

[sub_resource type="Resource" id="Resource_cost1"]
script = ExtResource("2_cost")
currency = 1
amount = 50

[resource]
script = ExtResource("1_unit")
base_cost = SubResource("Resource_cost1")
`;
    const doc = parseTres(sampleTres);
    const docs = new Map<string, TresDocument>([["res://unit.tres", doc]]);
    const parentSubField = makeField("base_cost", "sub_resource", "CurrencyCost", {
      resourceType: "CurrencyCost",
    });
    const amountField = makeField("amount", "int", "int", {
      defaultValue: { kind: "int", value: 10 },
    });
    const missingChildField = makeField("bonus", "int", "int");

    const res = executeBatchReset(
      docs,
      [
        {
          rowResPath: "res://unit.tres",
          field: amountField,
          parentSubField,
        },
        {
          rowResPath: "res://unit.tres",
          field: missingChildField,
          parentSubField,
        },
      ],
      EMPTY_INDEX
    );

    expect(res.resetCount).toBe(1);
    expect(res.alreadyDefaultCount).toBe(1);
    expect(res.updates).toHaveLength(1);
    expect(res.updates[0].dirtyFieldNames).toEqual(["base_cost"]);

    const sub = res.updates[0].nextDoc.subResources.find(
      (s) => s.id === "Resource_cost1"
    )!;
    expect(sub).toBeDefined();
    expect(sub.properties.find((p) => p.key === "amount")).toBeUndefined();
    expect(sub.properties.find((p) => p.key === "currency")?.value).toEqual({
      kind: "int",
      value: 1,
    });
  });
});
