import { describe, expect, it } from "vitest";
import {
  normalizeProjectPathKey,
  resolveProjectAliasesWithMigration,
} from "../src/utils/projectAliases";

describe("projectAliases — per-project isolation and legacy migration", () => {
  it("normalizes Windows paths consistently across slash direction, duplicate slashes, trailing slash, and casing", () => {
    const expected = "d:/games/my_project";
    expect(normalizeProjectPathKey("D:\\Games\\My_Project")).toBe(expected);
    expect(normalizeProjectPathKey("d:/games/my_project/")).toBe(expected);
    expect(normalizeProjectPathKey("  D:\\\\Games\\\\My_Project\\\\  ")).toBe(
      expected
    );
    expect(normalizeProjectPathKey("d:/Games/MY_PROJECT///")).toBe(expected);
    expect(normalizeProjectPathKey("\\\\Server\\Share\\GodotProj\\")).toBe(
      "//server/share/godotproj"
    );
  });

  it("migrates legacy global field & group aliases to the first opened project and clears global keys", () => {
    const res = resolveProjectAliasesWithMigration(
      {
        fieldAliases: { ItemData: { item_name: "物品名称" } },
        groupAliases: { ItemData: { "base / Info": "基础信息" } },
      },
      "D:\\Projects\\GameA\\"
    );

    expect(res.migrated).toBe(true);
    expect(res.legacyFieldAliases).toBeUndefined();
    expect(res.legacyGroupAliases).toBeUndefined();
    expect(res.fieldAliasesByProject["d:/projects/gamea"]).toEqual({
      ItemData: { item_name: "物品名称" },
    });
    expect(res.groupAliasesByProject["d:/projects/gamea"]).toEqual({
      ItemData: { "base / Info": "基础信息" },
    });

    // Opening a second project afterwards starts completely empty (no cross-project bleed)
    const second = resolveProjectAliasesWithMigration(
      {
        fieldAliasesByProject: res.fieldAliasesByProject,
        groupAliasesByProject: res.groupAliasesByProject,
      },
      "D:\\Projects\\GameB"
    );
    expect(second.migrated).toBe(false);
    expect(second.fieldAliasesByProject["d:/projects/gameb"]).toBeUndefined();
    expect(second.groupAliasesByProject["d:/projects/gameb"]).toBeUndefined();
    expect(second.fieldAliasesByProject["d:/projects/gamea"]).toEqual({
      ItemData: { item_name: "物品名称" },
    });
  });

  it("preserves legacy global aliases while no project is open, then migrates on first project open", () => {
    const atStartup = resolveProjectAliasesWithMigration(
      {
        fieldAliases: { UnitData: { hp: "生命值" } },
        groupAliases: {},
      },
      null
    );
    expect(atStartup.migrated).toBe(false);
    expect(atStartup.legacyFieldAliases).toEqual({
      UnitData: { hp: "生命值" },
    });
    expect(atStartup.legacyGroupAliases).toBeUndefined();

    const afterOpen = resolveProjectAliasesWithMigration(
      {
        fieldAliases: atStartup.legacyFieldAliases,
        groupAliases: atStartup.legacyGroupAliases,
        fieldAliasesByProject: atStartup.fieldAliasesByProject,
        groupAliasesByProject: atStartup.groupAliasesByProject,
      },
      "c:/Work/MyRPG/"
    );
    expect(afterOpen.migrated).toBe(true);
    expect(afterOpen.legacyFieldAliases).toBeUndefined();
    expect(afterOpen.fieldAliasesByProject["c:/work/myrpg"]).toEqual({
      UnitData: { hp: "生命值" },
    });
  });

  it("does not overwrite existing per-project aliases and cleans up legacy global keys", () => {
    const res = resolveProjectAliasesWithMigration(
      {
        fieldAliases: { ItemData: { item_name: "旧名称" } },
        fieldAliasesByProject: {
          "D:\\Projects\\GameA": { ItemData: { item_name: "项目A专属名称" } },
        },
      },
      "d:/projects/gamea/"
    );

    expect(res.migrated).toBe(false);
    expect(res.legacyFieldAliases).toBeUndefined();
    expect(res.fieldAliasesByProject["d:/projects/gamea"]).toEqual({
      ItemData: { item_name: "项目A专属名称" },
    });
  });

  it("cleans up empty legacy global alias objects without creating empty project entries", () => {
    const res = resolveProjectAliasesWithMigration(
      {
        fieldAliases: { ItemData: {} },
        groupAliases: {},
      },
      "D:\\Projects\\EmptyProj"
    );
    expect(res.migrated).toBe(false);
    expect(res.legacyFieldAliases).toBeUndefined();
    expect(res.legacyGroupAliases).toBeUndefined();
    expect(res.fieldAliasesByProject).toEqual({});
    expect(res.groupAliasesByProject).toEqual({});
  });
});
