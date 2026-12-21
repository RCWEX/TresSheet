import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { buildGdProjectIndex, isSubclassOrSame } from "../src/godot/gdParser";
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
});
