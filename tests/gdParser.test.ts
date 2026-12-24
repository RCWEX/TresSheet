import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { buildGdProjectIndex, isSubclassOrSame } from "../src/godot/gdParser";
import { parseTres } from "../src/godot/tresParser";
import { parseUidFileContent } from "../src/godot/uidHelper";
import { GdScriptFileInput } from "../src/godot/types";

const FIXTURE_ROOT = path.resolve(__dirname, "fixtures/sample_project");

function loadFixtureProjectIndex() {
  const scripts: GdScriptFileInput[] = [];
  const uidsByPath: Record<string, string> = {};

  function walk(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith(".gd")) {
        const rel = path.relative(FIXTURE_ROOT, full).replace(/\\/g, "/");
        const resPath = `res://${rel}`;
        const content = fs.readFileSync(full, "utf8");
        const uidFile = `${full}.uid`;
        let uid: string | undefined;
        if (fs.existsSync(uidFile)) {
          uid = parseUidFileContent(fs.readFileSync(uidFile, "utf8"));
          if (uid) uidsByPath[resPath] = uid;
        }
        scripts.push({ resPath, content, uid });
      }
    }
  }
  walk(FIXTURE_ROOT);
  return buildGdProjectIndex(scripts, uidsByPath);
}

describe("gdParser — sample project fixtures", () => {
  const index = loadFixtureProjectIndex();

  it("identifies Resource classes vs non-Resource classes accurately", () => {
    expect(index.classes["ItemData"]?.isResource).toBe(true);
    expect(index.classes["UnitData"]?.isResource).toBe(true);
    expect(index.classes["CurrencyCost"]?.isResource).toBe(true);
    expect(index.classes["PopupEffectConfig"]?.isResource).toBe(true);
    expect(index.classes["AbilityData"]?.isResource).toBe(true);
    expect(index.classes["AbilityStep"]?.isResource).toBe(true);
    expect(index.classes["StatModifier"]?.isResource).toBe(true);
    expect(index.classes["AllCondition"]?.isResource).toBe(true);

    expect(index.classes["SampleActor"]?.isResource).toBe(false);
    expect(index.classes["CurrencyDefs"]?.isResource).toBe(false);
    expect(index.classes["ElementDefs"]?.isResource).toBe(false);
    expect(index.classes["UnitTags"]?.isResource).toBe(false);
  });

  it("discovers polymorphic subclasses transitively", () => {
    expect(index.classes["UnitTrait"].subclasses).toEqual(
      expect.arrayContaining(["BonusDamageTrait", "ShieldTrait"])
    );
    expect(index.classes["RequirementCondition"].subclasses).toEqual(
      expect.arrayContaining([
        "AllCondition",
        "AnyCondition",
        "LevelCondition",
      ])
    );
    expect(isSubclassOrSame(index, "AllCondition", "RequirementCondition")).toBe(true);
    expect(isSubclassOrSame(index, "RequirementCondition", "RequirementCondition")).toBe(true);
    expect(isSubclassOrSame(index, "ItemData", "RequirementCondition")).toBe(false);
  });

  it("parses @export_category, @export_group, @export_multiline, @export_range, defaults & doc comments", () => {
    const item = index.classes["ItemData"];
    const nameField = item.allFields.find((f) => f.name === "item_name")!;
    expect(nameField.category).toBe("base");
    expect(nameField.kind).toBe("String");
    expect(nameField.docComment).toBe("Display name of the sample item");
    expect(nameField.defaultValue).toEqual({ kind: "string", value: "Sample Item" });

    const descField = item.allFields.find((f) => f.name === "description")!;
    expect(descField.multiline).toBe(true);

    const spriteOffset = item.allFields.find((f) => f.name === "sprite_offset")!;
    expect(spriteOffset.category).toBe("visual");
    expect(spriteOffset.group).toBe("Sprite");
    expect(spriteOffset.kind).toBe("Vector2");
    expect(spriteOffset.defaultValue).toEqual({ kind: "vector2", x: 0, y: -16 });

    const fx = index.classes["PopupEffectConfig"];
    const fade = fx.allFields.find((f) => f.name === "fade_start_ratio")!;
    expect(fade.range).toEqual({ min: 0, max: 1, step: undefined, hints: [] });
    const curve = fx.allFields.find((f) => f.name === "motion_curve")!;
    expect(curve.kind).toBe("readonly");
    const color = fx.allFields.find((f) => f.name === "tint_color")!;
    expect(color.kind).toBe("Color");
    expect(color.defaultValue).toEqual({ kind: "color", r: 1, g: 1, b: 1, a: 1 });
  });

  it("resolves local and cross-script enums including negative values and enum arrays", () => {
    const item = index.classes["ItemData"];
    const rarity = item.allFields.find((f) => f.name === "rarity")!;
    expect(rarity.kind).toBe("enum");
    expect(rarity.enumRef).toBe("ItemData.Rarity");
    expect(index.enums[rarity.enumRef!].values).toEqual([
      { name: "COMMON", value: 0 },
      { name: "RARE", value: 1 },
      { name: "EPIC", value: 2 },
    ]);

    const cost = index.classes["CurrencyCost"];
    const currencyField = cost.allFields.find((f) => f.name === "currency")!;
    expect(currencyField.kind).toBe("enum");
    expect(currencyField.enumRef).toBe("CurrencyDefs.CurrencyType");
    expect(currencyField.defaultValue).toEqual({ kind: "int", value: 0 });

    const allowedRoles = item.allFields.find((f) => f.name === "allowed_roles")!;
    expect(allowedRoles.kind).toBe("array");
    expect(allowedRoles.elementKind).toBe("enum");
    expect(allowedRoles.enumRef).toBe("UnitTags.RoleTag");

    // Negative enum value in ElementDefs
    const elementEnum = index.enums["ElementDefs.ElementType"];
    expect(elementEnum.values).toEqual([
      { name: "NONE", value: -1 },
      { name: "FIRE", value: 0 },
      { name: "ICE", value: 1 },
      { name: "WIND", value: 2 },
    ]);
  });

  it("merges inherited @export fields and supports @export_enum / @export_flags / @export_file / @export_subgroup", () => {
    const syntheticIndex = buildGdProjectIndex([
      {
        resPath: "res://base.gd",
        content: `
class_name BaseCfg
extends Resource
@export_group("General")
@export var id: String = "base"
@export_enum("Low", "Mid:5", "High") var tier: int = 0
@export_flags("Fire", "Ice", "Lightning") var elements: int = 0
`,
      },
      {
        resPath: "res://child.gd",
        content: `
class_name ChildCfg
extends BaseCfg
@export_subgroup("Paths")
@export_file("*.tres", "*.png") var asset_path: String = ""
@export_range(1, 100, 5, "or_greater") var power: int = 10
`,
      },
    ]);

    const child = syntheticIndex.classes["ChildCfg"];
    expect(child.isResource).toBe(true);
    expect(child.allFields.map((f) => f.name)).toEqual([
      "id",
      "tier",
      "elements",
      "asset_path",
      "power",
    ]);
    const tier = child.allFields.find((f) => f.name === "tier")!;
    expect(tier.kind).toBe("enum");
    expect(tier.inlineEnumOptions).toEqual([
      { name: "Low", value: 0 },
      { name: "Mid", value: 5 },
      { name: "High", value: 6 },
    ]);
    const flags = child.allFields.find((f) => f.name === "elements")!;
    expect(flags.kind).toBe("flags");
    expect(flags.inlineEnumOptions).toEqual([
      { name: "Fire", value: 1 },
      { name: "Ice", value: 2 },
      { name: "Lightning", value: 4 },
    ]);
    const fileField = child.allFields.find((f) => f.name === "asset_path")!;
    expect(fileField.kind).toBe("file");
    expect(fileField.fileFilters).toEqual(["*.tres", "*.png"]);
    expect(fileField.subgroup).toBe("Paths");
    const power = child.allFields.find((f) => f.name === "power")!;
    expect(power.range).toEqual({ min: 1, max: 100, step: 5, hints: ["or_greater"] });
  });

  it("classifies generic Resource and Array[Resource] as editable sub_resource fields", () => {
    const idx = buildGdProjectIndex([
      {
        resPath: "res://sample.gd",
        content: `
class_name GenericSample
extends Resource
@export var active_skills: Array[Resource] = []
@export var extra: Resource = null
`,
      },
    ]);
    const cls = idx.classes["GenericSample"];
    const skills = cls.allFields.find((f) => f.name === "active_skills")!;
    expect(skills.kind).toBe("array");
    expect(skills.elementKind).toBe("sub_resource");
    expect(skills.resourceType).toBe("Resource");

    const extra = cls.allFields.find((f) => f.name === "extra")!;
    expect(extra.kind).toBe("sub_resource");
    expect(extra.resourceType).toBe("Resource");
  });

  it("recognizes @export_multiline across typed, untyped, and multi-line annotation forms", () => {
    const idx = buildGdProjectIndex([
      {
        resPath: "res://multiline_sample.gd",
        content: `
class_name MultilineSample
extends Resource
@export_multiline var typed_desc: String = ""
@export_multiline
var stacked_desc: String = "a\\nb"
@export_multiline var untyped_note
@export var plain_title: String = ""
`,
      },
    ]);
    const cls = idx.classes["MultilineSample"];
    const typed = cls.allFields.find((f) => f.name === "typed_desc")!;
    expect(typed.kind).toBe("String");
    expect(typed.multiline).toBe(true);

    const stacked = cls.allFields.find((f) => f.name === "stacked_desc")!;
    expect(stacked.kind).toBe("String");
    expect(stacked.multiline).toBe(true);
    expect(stacked.defaultValue).toEqual({ kind: "string", value: "a\nb" });

    const untyped = cls.allFields.find((f) => f.name === "untyped_note")!;
    expect(untyped.kind).toBe("String");
    expect(untyped.multiline).toBe(true);

    const plain = cls.allFields.find((f) => f.name === "plain_title")!;
    expect(plain.kind).toBe("String");
    expect(plain.multiline).toBe(false);
  });

  it("supports Chinese paths, Unicode class_name/enum/var/types, and Chinese .tres property keys", () => {
    const idx = buildGdProjectIndex([
      {
        resPath: "res://数据包/实体/技能/技能基类.gd",
        uid: "uid://skillbase1",
        content: `
class_name 技能基类
extends Resource

enum 伤害类型 { 物理, 法术 = 2 }

@export var 技能名称: String = "默认技能"
@export var 伤害: 伤害类型 = 伤害类型.法术
`,
      },
      {
        resPath: "res://数据包/实体/技能/梅技能数据_回合制.gd",
        uid: "uid://meiskill1",
        content: `
class_name 梅技能数据_回合制 extends 技能基类

@export var 追击技能: 梅技能数据_回合制 = null
@export var 派生列表: Array[梅技能数据_回合制] = []
@export var 消耗: int = 10
`,
      },
    ]);

    const base = idx.classes["技能基类"];
    const child = idx.classes["梅技能数据_回合制"];
    expect(base?.isResource).toBe(true);
    expect(child?.isResource).toBe(true);
    expect(child.extendsName).toBe("技能基类");
    expect(base.subclasses).toEqual(["梅技能数据_回合制"]);
    expect(isSubclassOrSame(idx, "梅技能数据_回合制", "技能基类")).toBe(true);

    expect(child.allFields.map((f) => f.name)).toEqual([
      "技能名称",
      "伤害",
      "追击技能",
      "派生列表",
      "消耗",
    ]);

    const dmgField = child.allFields.find((f) => f.name === "伤害")!;
    expect(dmgField.kind).toBe("enum");
    expect(dmgField.enumRef).toBe("技能基类.伤害类型");
    expect(dmgField.defaultValue).toEqual({ kind: "int", value: 2 });

    const subField = child.allFields.find((f) => f.name === "追击技能")!;
    expect(subField.kind).toBe("sub_resource");
    expect(subField.resourceType).toBe("梅技能数据_回合制");

    const arrField = child.allFields.find((f) => f.name === "派生列表")!;
    expect(arrField.kind).toBe("array");
    expect(arrField.elementKind).toBe("sub_resource");
    expect(arrField.resourceType).toBe("梅技能数据_回合制");

    // Verify .tres with UTF-8 BOM, Chinese script_class, Chinese path & Chinese property keys
    const tresDoc = parseTres(
      `\uFEFF[gd_resource type="Resource" script_class="梅技能数据_回合制" load_steps=2 format=3]\n\n` +
        `[ext_resource type="Script" path="res://数据包/实体/技能/梅技能数据_回合制.gd" id="1_abc"]\n\n` +
        `[resource]\nscript = ExtResource("1_abc")\n技能名称 = "落梅斩"\n消耗 = 25\n`
    );
    expect(tresDoc.header.scriptClass).toBe("梅技能数据_回合制");
    expect(tresDoc.extResources[0].path).toBe("res://数据包/实体/技能/梅技能数据_回合制.gd");
    expect(tresDoc.resource.properties.find((p) => p.key === "技能名称")?.value).toEqual({
      kind: "string",
      value: "落梅斩",
    });
    expect(tresDoc.resource.properties.find((p) => p.key === "消耗")?.value).toEqual({
      kind: "int",
      value: 25,
    });
  });

  it("handles UTF-8 BOM, swapped/same-line class_name & extends, and script header annotations", () => {
    const idx = buildGdProjectIndex([
      {
        resPath: "res://bom_class_first.gd",
        content: `\uFEFFclass_name BomClassFirst\nextends Resource\n@export var a: int = 1\n`,
      },
      {
        resPath: "res://bom_extends_first.gd",
        content: `\uFEFFextends Resource\nclass_name BomExtendsFirst\n@export var b: int = 2\n`,
      },
      {
        resPath: "res://same_line_semi.gd",
        content: `extends Resource; class_name SemiSwapped\n@export var c: int = 3\n`,
      },
      {
        resPath: "res://annotated_header.gd",
        content: `@tool @abstract @icon("res://数据包/图标 (1).svg") class_name AnnotatedBase extends Resource\n@export var d: int = 4\n`,
      },
      {
        resPath: "res://annotated_child.gd",
        content: `class_name AnnotatedChild; extends AnnotatedBase\n@export var e: int = 5\n`,
      },
    ]);

    expect(idx.classes["BomClassFirst"]?.isResource).toBe(true);
    expect(idx.classes["BomExtendsFirst"]?.isResource).toBe(true);
    expect(idx.classes["SemiSwapped"]?.isResource).toBe(true);
    expect(idx.classes["AnnotatedBase"]?.isResource).toBe(true);
    expect(idx.classes["AnnotatedChild"]?.isResource).toBe(true);
    expect(idx.classes["AnnotatedBase"].subclasses).toEqual(["AnnotatedChild"]);
    expect(idx.classes["AnnotatedChild"].allFields.map((f) => f.name)).toEqual(["d", "e"]);
  });

  it("resolves path-based extends (with spaces/Chinese/relative/uid) and anonymous intermediate bases", () => {
    const idx = buildGdProjectIndex(
      [
        {
          resPath: "res://数据包/基础 目录/named_root.gd",
          uid: "uid://namedroot1",
          content: `class_name NamedRoot\nextends Resource\n@export var root_id: String = ""\n`,
        },
        {
          resPath: "res://数据包/基础 目录/anon_mid.gd",
          content: `extends "./named_root.gd"\n@export var mid_power: int = 5\n`,
        },
        {
          resPath: "res://数据包/实体/leaf_path.gd",
          content: `class_name LeafByPath extends "res://数据包/基础 目录/anon_mid.gd"\n@export var leaf_tag: String = "ok"\n`,
        },
        {
          resPath: "res://数据包/实体/leaf_uid.gd",
          content: `class_name LeafByUid extends "uid://namedroot1"\n@export var uid_val: int = 1\n`,
        },
      ],
      { "res://数据包/基础 目录/named_root.gd": "uid://namedroot1" }
    );

    expect(idx.classes["LeafByPath"]?.isResource).toBe(true);
    expect(idx.classes["LeafByPath"].allFields.map((f) => f.name)).toEqual([
      "root_id",
      "mid_power",
      "leaf_tag",
    ]);
    expect(idx.classes["LeafByUid"]?.isResource).toBe(true);
    expect(idx.classes["LeafByUid"].extendsName).toBe("NamedRoot");
    expect(idx.classes["NamedRoot"].subclasses).toEqual([
      "LeafByPath",
      "LeafByUid",
    ]);
  });

  it("safely guards against cyclic extends without infinite loops", () => {
    const idx = buildGdProjectIndex([
      {
        resPath: "res://cycle_a.gd",
        content: `class_name CycleA extends CycleB\n@export var a: int = 1\n`,
      },
      {
        resPath: "res://cycle_b.gd",
        content: `class_name CycleB extends CycleA\n@export var b: int = 2\n`,
      },
      {
        resPath: "res://self_cycle.gd",
        content: `class_name SelfCycle extends SelfCycle\n@export var s: int = 3\n`,
      },
      {
        resPath: "res://path_cycle_1.gd",
        content: `class_name PathCycle1 extends "res://path_cycle_2.gd"\n@export var p1: int = 1\n`,
      },
      {
        resPath: "res://path_cycle_2.gd",
        content: `extends "res://path_cycle_1.gd"\n@export var p2: int = 2\n`,
      },
    ]);

    expect(idx.classes["CycleA"]?.isResource).toBe(false);
    expect(idx.classes["CycleB"]?.isResource).toBe(false);
    expect(idx.classes["SelfCycle"]?.isResource).toBe(false);
    expect(idx.classes["PathCycle1"]?.isResource).toBe(false);
  });
});
