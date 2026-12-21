import { describe, expect, it } from "vitest";
import { buildGdProjectIndex } from "../src/godot/gdParser";
import { parseTres } from "../src/godot/tresParser";
import { serializeTres } from "../src/godot/tresSerializer";
import {
  cloneTresDocument,
  inlineExternalTresAsSubResource,
  setPropertyInList,
} from "../src/godot/subResourceOps";
import { findMatchingSheetForTres } from "../src/utils/sheetNavigation";
import { LoadedTresRow, SheetConfig } from "../src/types/workspace";

const BASE_INDEX = buildGdProjectIndex(
  [
    {
      resPath: "res://scripts/effect_config.gd",
      uid: "uid://effcfg001",
      content: `class_name EffectConfig
extends Resource

@export var fade_ratio: float = 0.5
@export var icon: Texture2D
@export var motion_curve: Curve
`,
    },
    {
      resPath: "res://scripts/special_effect_config.gd",
      uid: "uid://speceff001",
      content: `class_name SpecialEffectConfig
extends EffectConfig

@export var intensity: int = 3
`,
    },
    {
      resPath: "res://scripts/item_data.gd",
      uid: "uid://itemdata001",
      content: `class_name ItemData
extends Resource

@export var display_name: String = ""
@export var effect: EffectConfig
`,
    },
  ],
  {
    "res://scripts/effect_config.gd": "uid://effcfg001",
    "res://scripts/special_effect_config.gd": "uid://speceff001",
    "res://scripts/item_data.gd": "uid://itemdata001",
    "res://icons/spark.png": "uid://iconspark1",
  },
  [
    "res://data/effects/damage_popup.tres",
    "res://data/effects/boss/mega_popup.tres",
    "res://shared/orphan_effect.tres",
    "res://icons/spark.png",
  ],
  {
    "res://data/effects/damage_popup.tres": "EffectConfig",
    "res://data/effects/boss/mega_popup.tres": "SpecialEffectConfig",
    "res://shared/orphan_effect.tres": "EffectConfig",
  }
);

describe("inlineExternalTresAsSubResource", () => {
  it("deep-clones properties, nested sub_resources, and remapped ext_resources into a valid inline SubResource", () => {
    const extRaw = `[gd_resource type="Resource" script_class="EffectConfig" load_steps=4 format=3 uid="uid://exteff1"]

[ext_resource type="Script" uid="uid://effcfg001" path="res://scripts/effect_config.gd" id="1_eff"]
[ext_resource type="Texture2D" uid="uid://iconspark1" path="res://icons/spark.png" id="2_ico"]

[sub_resource type="Curve" id="Curve_ext1"]
point_count = 2

[resource]
script = ExtResource("1_eff")
fade_ratio = 0.75
icon = ExtResource("2_ico")
motion_curve = SubResource("Curve_ext1")
`;

    const targetRaw = `[gd_resource type="Resource" script_class="ItemData" load_steps=3 format=3 uid="uid://item1"]

[ext_resource type="Script" uid="uid://itemdata001" path="res://scripts/item_data.gd" id="1_item"]
[ext_resource type="Resource" path="res://data/effects/damage_popup.tres" id="2_extfx"]

[resource]
script = ExtResource("1_item")
display_name = "Fire Blade"
effect = ExtResource("2_extfx")
`;

    const extDoc = parseTres(extRaw);
    const targetDoc = parseTres(targetRaw);
    const beforeSnapshot = cloneTresDocument(targetDoc);

    const created = inlineExternalTresAsSubResource(
      targetDoc,
      extDoc,
      "EffectConfig",
      BASE_INDEX
    );
    expect(created).not.toBeNull();
    setPropertyInList(targetDoc.resource.properties, "effect", {
      kind: "sub_resource",
      id: created!.id,
    });

    // Serialize and re-parse to verify strict Godot 4 roundtrip validity
    const serialized = serializeTres(targetDoc);
    const reparsed = parseTres(serialized);

    const effectProp = reparsed.resource.properties.find((p) => p.key === "effect");
    expect(effectProp?.value.kind).toBe("sub_resource");
    const inlinedSub = reparsed.subResources.find(
      (s) => effectProp?.value.kind === "sub_resource" && s.id === effectProp.value.id
    );
    expect(inlinedSub).toBeDefined();

    // Scalar property preserved
    expect(inlinedSub?.properties.find((p) => p.key === "fade_ratio")?.value).toEqual({
      kind: "float",
      value: 0.75,
      raw: "0.75",
    });

    // External texture remapped to targetDoc's extResources
    const iconProp = inlinedSub?.properties.find((p) => p.key === "icon");
    expect(iconProp?.value.kind).toBe("ext_resource");
    if (iconProp?.value.kind === "ext_resource") {
      const extEntry = reparsed.extResources.find((e) => e.id === iconProp.value.id);
      expect(extEntry?.path).toBe("res://icons/spark.png");
    }

    // Nested Curve sub_resource cloned with a fresh ID and placed before parent in topological order
    const curveProp = inlinedSub?.properties.find((p) => p.key === "motion_curve");
    expect(curveProp?.value.kind).toBe("sub_resource");
    if (curveProp?.value.kind === "sub_resource") {
      expect(curveProp.value.id).not.toBe("Curve_ext1");
      const curveIdx = reparsed.subResources.findIndex(
        (s) => s.id === curveProp.value.id
      );
      const parentIdx = reparsed.subResources.findIndex(
        (s) => s.id === inlinedSub!.id
      );
      expect(curveIdx).toBeGreaterThanOrEqual(0);
      expect(curveIdx).toBeLessThan(parentIdx);
    }

    // Script & metadata/_custom_type_script attached
    expect(
      inlinedSub?.properties.find((p) => p.key === "metadata/_custom_type_script")?.value
    ).toEqual({ kind: "string", value: "uid://effcfg001" });

    // Original beforeSnapshot untouched (Undo safety)
    expect(beforeSnapshot.resource.properties.find((p) => p.key === "effect")?.value).toEqual({
      kind: "ext_resource",
      id: "2_extfx",
    });
  });
});

describe("findMatchingSheetForTres", () => {
  const sheets: SheetConfig[] = [
    {
      id: "sheet_effects",
      name: "Effects",
      className: "EffectConfig",
      dirRelPath: "data/effects",
    },
    {
      id: "sheet_boss_effects",
      name: "Boss Effects",
      className: "SpecialEffectConfig",
      dirRelPath: "data/effects/boss",
    },
    {
      id: "sheet_items",
      name: "Items",
      className: "ItemData",
      dirRelPath: "data/items",
    },
  ];

  function makeDummyRow(resPath: string): LoadedTresRow {
    const doc = parseTres(`[gd_resource type="Resource" format=3]\n\n[resource]\n`);
    return {
      resPath,
      absPath: resPath,
      relToDir: resPath.split("/").pop() ?? resPath,
      fileName: resPath.split("/").pop() ?? resPath,
      originalContent: "",
      baselineDoc: doc,
      doc,
      mtimeMs: 0,
      dirtyFields: [],
      isDirty: false,
    };
  }

  it("matches authoritative loaded row first", () => {
    const rowsBySheet: Record<string, LoadedTresRow[]> = {
      sheet_effects: [makeDummyRow("res://data/effects/damage_popup.tres")],
      sheet_boss_effects: [],
      sheet_items: [],
    };
    const hit = findMatchingSheetForTres(
      "res://data/effects/damage_popup.tres",
      sheets,
      rowsBySheet,
      BASE_INDEX
    );
    expect(hit?.id).toBe("sheet_effects");
  });

  it("falls back to most specific directory + class inheritance when rows are not yet loaded", () => {
    const hit = findMatchingSheetForTres(
      "res://data/effects/boss/mega_popup.tres",
      sheets,
      {},
      BASE_INDEX
    );
    expect(hit?.id).toBe("sheet_boss_effects");
  });

  it("returns null when external .tres does not belong to any configured sheet", () => {
    const hit = findMatchingSheetForTres(
      "res://shared/orphan_effect.tres",
      sheets,
      {},
      BASE_INDEX
    );
    expect(hit).toBeNull();
  });
});
