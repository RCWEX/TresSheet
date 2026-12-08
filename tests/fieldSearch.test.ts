import { describe, expect, it } from "vitest";
import {
  matchesFieldSearchItem,
  parseFieldSearch,
  SearchableFieldMeta,
} from "../src/utils/fieldSearch";

const SAMPLE_FIELDS: SearchableFieldMeta[] = [
  {
    key: "id",
    fieldName: "id",
    fieldAlias: "编号",
    groupName: "",
    groupAlias: "",
  },
  {
    key: "max_hp",
    fieldName: "max_hp",
    fieldAlias: "最大生命",
    groupName: "base",
    groupAlias: "基础属性",
  },
  {
    key: "population_cap",
    fieldName: "population_cap",
    fieldAlias: "人口上限",
    groupName: "base",
    groupAlias: "基础属性",
  },
  {
    key: "attack_damage",
    fieldName: "attack_damage",
    fieldAlias: "攻击力",
    groupName: "combat",
    groupAlias: "战斗数值",
  },
  {
    key: "attack_range",
    fieldName: "attack_range",
    fieldAlias: "射程",
    groupName: "combat",
    groupAlias: "战斗数值",
  },
];

describe("fieldSearch", () => {
  it("matches strictly by raw variable name or Chinese alias in default mode, never by group name", () => {
    const parsedByGroupWord = parseFieldSearch("base", false);
    expect(parsedByGroupWord.isActive).toBe(true);
    expect(parsedByGroupWord.mode).toBe("field");

    const hits = SAMPLE_FIELDS.filter((f) =>
      matchesFieldSearchItem(f, parsedByGroupWord)
    );
    expect(hits).toEqual([]);

    const parsedByAlias = parseFieldSearch("人口", false);
    const aliasHits = SAMPLE_FIELDS.filter((f) =>
      matchesFieldSearchItem(f, parsedByAlias)
    );
    expect(aliasHits.map((f) => f.fieldName)).toEqual(["population_cap"]);

    const parsedByRaw = parseFieldSearch("ATTACK", false);
    const rawHits = SAMPLE_FIELDS.filter((f) =>
      matchesFieldSearchItem(f, parsedByRaw)
    );
    expect(rawHits.map((f) => f.fieldName)).toEqual([
      "attack_damage",
      "attack_range",
    ]);
  });

  it("matches strictly by group name (case-insensitive) when '#' toggle is active", () => {
    const parsed = parseFieldSearch("b", true);
    expect(parsed.isActive).toBe(true);
    expect(parsed.mode).toBe("group");

    const hits = SAMPLE_FIELDS.filter((f) =>
      matchesFieldSearchItem(f, parsed)
    );
    // "b" matches both "base" and "combat" groups, expanding all attributes in them, excluding ungrouped "id"
    expect(hits.map((f) => f.fieldName)).toEqual([
      "max_hp",
      "population_cap",
      "attack_damage",
      "attack_range",
    ]);

    // Does NOT match property name "population" in group mode
    const propTermInGroupMode = parseFieldSearch("population", true);
    const propHits = SAMPLE_FIELDS.filter((f) =>
      matchesFieldSearchItem(f, propTermInGroupMode)
    );
    expect(propHits).toEqual([]);
  });

  it("supports typing leading '#' prefix directly even when toggle is off", () => {
    const parsedShort = parseFieldSearch("#b", false);
    expect(parsedShort.isActive).toBe(true);
    expect(parsedShort.mode).toBe("group");
    expect(parsedShort.needle).toBe("b");

    const hitsShort = SAMPLE_FIELDS.filter((f) =>
      matchesFieldSearchItem(f, parsedShort)
    );
    expect(hitsShort.map((f) => f.fieldName)).toEqual([
      "max_hp",
      "population_cap",
      "attack_damage",
      "attack_range",
    ]);

    const parsedBase = parseFieldSearch("#BASE", false);
    const hitsBase = SAMPLE_FIELDS.filter((f) =>
      matchesFieldSearchItem(f, parsedBase)
    );
    expect(hitsBase.map((f) => f.fieldName)).toEqual([
      "max_hp",
      "population_cap",
    ]);

    // Custom Chinese group alias also matches in group mode
    const parsedChineseGroup = parseFieldSearch("#战斗", false);
    const hitsChinese = SAMPLE_FIELDS.filter((f) =>
      matchesFieldSearchItem(f, parsedChineseGroup)
    );
    expect(hitsChinese.map((f) => f.fieldName)).toEqual([
      "attack_damage",
      "attack_range",
    ]);
  });

  it("treats bare '#' or empty input as inactive rather than empty-flashing", () => {
    expect(parseFieldSearch("", false).isActive).toBe(false);
    expect(parseFieldSearch("   ", true).isActive).toBe(false);
    expect(parseFieldSearch("#", false).isActive).toBe(false);
    expect(parseFieldSearch("#   ", true).isActive).toBe(false);
  });

  it("returns empty array with no fallback when nothing matches", () => {
    const parsedField = parseFieldSearch("does_not_exist", false);
    expect(
      SAMPLE_FIELDS.filter((f) => matchesFieldSearchItem(f, parsedField))
    ).toEqual([]);

    const parsedGroup = parseFieldSearch("does_not_exist", true);
    expect(
      SAMPLE_FIELDS.filter((f) => matchesFieldSearchItem(f, parsedGroup))
    ).toEqual([]);
  });
});
