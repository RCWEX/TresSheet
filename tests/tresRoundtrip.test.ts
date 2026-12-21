import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { parseTres } from "../src/godot/tresParser";
import { serializeTres } from "../src/godot/tresSerializer";
import { buildGdProjectIndex } from "../src/godot/gdParser";
import { parseUidFileContent } from "../src/godot/uidHelper";
import {
  buildTypedArrayValue,
  createSubResourceForClass,
  exportSubResourceBundle,
  getTwoFieldSubResourceSpec,
  importSubResourceBundle,
  setPropertyInList,
} from "../src/godot/subResourceOps";
import { GdScriptFileInput } from "../src/godot/types";

const FIXTURE_ROOT = path.resolve(__dirname, "fixtures/sample_project");

function loadFixtureIndex() {
  const scripts: GdScriptFileInput[] = [];
  const uidsByPath: Record<string, string> = {};
  function walk(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".gd")) {
        const rel = path.relative(FIXTURE_ROOT, full).replace(/\\/g, "/");
        const resPath = `res://${rel}`;
        const uidFile = `${full}.uid`;
        let uid: string | undefined;
        if (fs.existsSync(uidFile)) {
          uid = parseUidFileContent(fs.readFileSync(uidFile, "utf8"));
          if (uid) uidsByPath[resPath] = uid;
        }
        scripts.push({ resPath, content: fs.readFileSync(full, "utf8"), uid });
      }
    }
  }
  walk(FIXTURE_ROOT);
  return buildGdProjectIndex(scripts, uidsByPath);
}

const SAMPLE_TRES_FILES = [
  "data/items/iron_sword.tres",
  "data/items/magic_shield.tres",
  "data/units/scout.tres",
  "data/units/vanguard.tres",
  "data/effects/damage_popup.tres",
];

describe("tresParser & tresSerializer — Lossless round-trip and mutations", () => {
  const index = loadFixtureIndex();

  it.each(SAMPLE_TRES_FILES)(
    "losslessly round-trips %s with valid load_steps and AST equality",
    (relPath) => {
      const fullPath = path.join(FIXTURE_ROOT, relPath);
      const original = fs.readFileSync(fullPath, "utf8");
      const ast1 = parseTres(original);
      const serialized1 = serializeTres(ast1);
      const ast2 = parseTres(serialized1);
      const serialized2 = serializeTres(ast2);

      // Idempotent serialization
      expect(serialized2).toBe(serialized1);

      // load_steps = ext_resource + sub_resource + 1
      const expectedSteps = ast2.extResources.length + ast2.subResources.length + 1;
      expect(ast2.header.loadSteps).toBe(expectedSteps);
      expect(serialized1).toContain(`load_steps=${expectedSteps}`);

      // Same ext_resources, sub_resources count, and resource property count
      expect(ast2.extResources.length).toBe(ast1.extResources.length);
      expect(ast2.subResources.length).toBe(ast1.subResources.length);
      expect(ast2.resource.properties.length).toBe(ast1.resource.properties.length);
    }
  );

  it("preserves unknown properties and built-in Curve sub-resources untouched", () => {
    const raw = fs.readFileSync(
      path.join(FIXTURE_ROOT, "data/effects/damage_popup.tres"),
      "utf8"
    );
    // Inject an unknown property to verify preservation
    const withUnknown = raw.replace(
      "tint_color =",
      'mystery_custom_prop = Object(InputEventKey,"keycode":70)\ntint_color ='
    );
    const doc = parseTres(withUnknown);

    // Modify an unrelated property (duration)
    setPropertyInList(doc.resource.properties, "duration", {
      kind: "float",
      value: 1.25,
    });

    const out = serializeTres(doc);
    // Built-in Curve sub_resource and its _data array are preserved verbatim
    expect(out).toContain('[sub_resource type="Curve" id="Curve_sample1"]');
    expect(out).toContain(
      "_data = [Vector2(0, 0), 0.0, 5.0, 0, 0, Vector2(0.4, 1), 0.0, 0.0, 0, 0, Vector2(1, 0), -4.0, 0.0, 0, 0]"
    );
    // Unmodified Color scientific notation preserved verbatim
    expect(out).toContain(
      "tint_color = Color(0.90526885, 3.3450872e-06, 1.1551381e-06, 1)"
    );
    // Unknown property preserved verbatim
    expect(out).toContain(
      'mystery_custom_prop = Object(InputEventKey,"keycode":70)'
    );
    // New property added cleanly
    expect(out).toContain("duration = 1.25");
  });

  it("topologically sorts nested SubResources (dependencies always before dependents)", () => {
    const raw = fs.readFileSync(
      path.join(FIXTURE_ROOT, "data/units/vanguard.tres"),
      "utf8"
    );
    const doc = parseTres(raw);
    // Intentionally reverse subResources so parent comes before child!
    doc.subResources.reverse();
    expect(doc.subResources[0].id).toBe("Resource_abil1"); // AbilityData (parent)
    expect(doc.subResources[2].id).toBe("Resource_mod1"); // StatModifier (leaf)

    const out = serializeTres(doc);
    const reparsed = parseTres(out);
    const ids = reparsed.subResources.map((s) => s.id);
    // Must be leaf -> middle -> top!
    expect(ids.indexOf("Resource_mod1")).toBeLessThan(ids.indexOf("Resource_step1"));
    expect(ids.indexOf("Resource_step1")).toBeLessThan(ids.indexOf("Resource_abil1"));
  });

  it("garbage-collects orphaned nested SubResources and recalculates load_steps", () => {
    const raw = fs.readFileSync(
      path.join(FIXTURE_ROOT, "data/units/vanguard.tres"),
      "utf8"
    );
    const doc = parseTres(raw);
    expect(doc.subResources.length).toBe(3);

    // Clear abilities -> all 3 nested sub_resources become orphans!
    setPropertyInList(doc.resource.properties, "abilities", {
      kind: "array",
      items: [],
    });

    const out = serializeTres(doc);
    const reparsed = parseTres(out);
    expect(reparsed.subResources.length).toBe(0);
    expect(reparsed.header.loadSteps).toBe(reparsed.extResources.length + 0 + 1);
  });

  it("adds polymorphic SubResource subclasses with real .gd.uid, base-class typed array, and valid topo order", () => {
    const raw = fs.readFileSync(
      path.join(FIXTURE_ROOT, "data/items/iron_sword.tres"),
      "utf8"
    );
    const doc = parseTres(raw);
    const itemCls = index.classes["ItemData"];
    const unlockField = itemCls.allFields.find(
      (f) => f.name === "unlock_conditions"
    )!;
    const allCls = index.classes["AllCondition"];
    const allCondsField = allCls.allFields.find((f) => f.name === "conditions")!;

    // Create leaf LevelCondition inside parent AllCondition
    const leaf = createSubResourceForClass(doc, "LevelCondition", index);
    setPropertyInList(leaf.properties, "required_level", { kind: "int", value: 2 });

    const parent = createSubResourceForClass(doc, "AllCondition", index);
    const nestedArr = buildTypedArrayValue(
      doc,
      allCondsField,
      [{ kind: "sub_resource", id: leaf.id }],
      index
    );
    setPropertyInList(parent.properties, "conditions", nestedArr);

    // Deliberately put parent before leaf in array to test topo sort too
    const parentIdx = doc.subResources.indexOf(parent);
    const leafIdx = doc.subResources.indexOf(leaf);
    if (leafIdx < parentIdx) {
      [doc.subResources[leafIdx], doc.subResources[parentIdx]] = [
        doc.subResources[parentIdx],
        doc.subResources[leafIdx],
      ];
    }

    const rootArr = buildTypedArrayValue(
      doc,
      unlockField,
      [{ kind: "sub_resource", id: parent.id }],
      index
    );
    setPropertyInList(doc.resource.properties, "unlock_conditions", rootArr);

    const out = serializeTres(doc);
    const reparsed = parseTres(out);

    // ExtResource for AllCondition & LevelCondition auto-added with real uid://
    const allExt = reparsed.extResources.find((e) =>
      e.path.endsWith("all_condition.gd")
    );
    const levelExt = reparsed.extResources.find((e) =>
      e.path.endsWith("level_condition.gd")
    );
    expect(allExt?.uid).toBe(index.classes["AllCondition"].uid);
    expect(levelExt?.uid).toBe(index.classes["LevelCondition"].uid);

    // Leaf must appear before parent
    const ids = reparsed.subResources.map((s) => s.id);
    expect(ids.indexOf(leaf.id)).toBeLessThan(ids.indexOf(parent.id));

    // load_steps recalculated
    expect(reparsed.header.loadSteps).toBe(
      reparsed.extResources.length + reparsed.subResources.length + 1
    );
  });

  it("deep-clones nested SubResource array across documents with remapped ExtResources and fresh SubResource IDs", () => {
    const srcRaw = fs.readFileSync(
      path.join(FIXTURE_ROOT, "data/units/vanguard.tres"),
      "utf8"
    );
    const srcDoc = parseTres(srcRaw);
    const abilitiesProp = srcDoc.resource.properties.find(
      (p) => p.key === "abilities"
    )!;

    const bundle = exportSubResourceBundle(srcDoc, abilitiesProp.value, true);
    expect(bundle.subResources.length).toBe(3);

    // Target is a completely fresh minimal UnitData .tres
    const targetDoc = parseTres(`[gd_resource type="Resource" script_class="UnitData" format=3 uid="uid://testtarget001"]

[ext_resource type="Script" uid="uid://smplunit00001" path="res://scripts/resources/unit_data.gd" id="1_unit"]

[resource]
script = ExtResource("1_unit")
unit_name = "Cloned Unit"
`);

    const importedVal = importSubResourceBundle(targetDoc, bundle, index);
    setPropertyInList(targetDoc.resource.properties, "abilities", importedVal);

    const out = serializeTres(targetDoc);
    const reparsed = parseTres(out);

    // All 3 nested sub_resources were cloned with brand-new IDs
    expect(reparsed.subResources.length).toBe(3);
    const origIds = new Set(srcDoc.subResources.map((s) => s.id));
    for (const sub of reparsed.subResources) {
      expect(origIds.has(sub.id)).toBe(false);
    }
    // All required script & texture ext_resources were imported into targetDoc
    expect(
      reparsed.extResources.some((e) => e.path.endsWith("ability_data.gd"))
    ).toBe(true);
    expect(
      reparsed.extResources.some((e) => e.path.endsWith("stat_modifier.gd"))
    ).toBe(true);
    expect(
      reparsed.extResources.some((e) => e.path.endsWith("sample_icon.svg"))
    ).toBe(true);
    expect(reparsed.header.loadSteps).toBe(
      reparsed.extResources.length + reparsed.subResources.length + 1
    );
  });

  it("identifies 2-field lightweight SubResources and produces valid .tres when edited/appended inline", () => {
    const unitCls = index.classes["UnitData"];
    const recruitCostField = unitCls.allFields.find((f) => f.name === "recruit_cost")!;
    const unlockField = unitCls.allFields.find(
      (f) => f.name === "unlock_conditions"
    )!;

    // CurrencyCost has exactly 2 fields (currency enum + amount int) and 0 subclasses
    const spec = getTwoFieldSubResourceSpec(recruitCostField, index);
    expect(spec).not.toBeNull();
    expect(spec!.cls.className).toBe("CurrencyCost");
    expect(spec!.fieldA.name).toBe("currency");
    expect(spec!.fieldA.kind).toBe("enum");
    expect(spec!.fieldA.enumRef).toBe("CurrencyDefs.CurrencyType");
    expect(spec!.fieldB.name).toBe("amount");
    expect(spec!.fieldB.kind).toBe("int");

    // Polymorphic RequirementCondition must NOT be treated as 2-field inline
    expect(getTwoFieldSubResourceSpec(unlockField, index)).toBeNull();

    // Simulate inline editing scout.tres recruit_cost[0] and appending a second CurrencyCost
    const scoutRaw = fs.readFileSync(
      path.join(FIXTURE_ROOT, "data/units/scout.tres"),
      "utf8"
    );
    const doc = parseTres(scoutRaw);
    const firstSub = doc.subResources.find((s) => s.id === "Resource_cost1")!;
    setPropertyInList(firstSub.properties, "amount", { kind: "int", value: 12 });

    const appended = createSubResourceForClass(doc, "CurrencyCost", index);
    setPropertyInList(appended.properties, "currency", { kind: "int", value: 1 }); // CRYSTAL
    setPropertyInList(appended.properties, "amount", { kind: "int", value: 5 });

    const curProp = doc.resource.properties.find((p) => p.key === "recruit_cost")!;
    const items =
      curProp.value.kind === "typed_array" ? [...curProp.value.items] : [];
    items.push({ kind: "sub_resource", id: appended.id });
    setPropertyInList(
      doc.resource.properties,
      "recruit_cost",
      buildTypedArrayValue(doc, recruitCostField, items, index)
    );

    const out = serializeTres(doc);
    const reparsed = parseTres(out);
    expect(reparsed.subResources.length).toBe(3);
    expect(out).toContain("amount = 12");
    expect(out).toContain("currency = 1");
    expect(out).toContain("amount = 5");
    expect(reparsed.header.loadSteps).toBe(
      reparsed.extResources.length + reparsed.subResources.length + 1
    );
  });

  it("escapes and round-trips @export_multiline strings with Godot-compliant \\n sequences", () => {
    const doc = parseTres(`[gd_resource type="Resource" script_class="ItemData" load_steps=2 format=3 uid="uid://mltest001"]

[ext_resource type="Script" uid="uid://smplitem00001" path="res://scripts/resources/item_data.gd" id="1_item"]

[resource]
script = ExtResource("1_item")
description = "单行描述"
`);

    const multilineText = '第一行 "引号" \\ 路径\n第二行\n\n第四行：结尾';
    setPropertyInList(doc.resource.properties, "description", {
      kind: "string",
      value: multilineText,
    });

    const serialized = serializeTres(doc);
    expect(serialized).toContain(
      'description = "第一行 \\"引号\\" \\\\ 路径\\n第二行\\n\\n第四行：结尾"'
    );

    const reparsed = parseTres(serialized);
    expect(
      reparsed.resource.properties.find((p) => p.key === "description")?.value
    ).toEqual({
      kind: "string",
      value: multilineText,
    });
  });
});
