import { describe, expect, it } from "vitest";
import {
  computeRowDirtyState,
  isFieldValueEqualToDefault,
  isFlattenedSubFieldDirty,
  isFlattenedSubResourceHeaderDirty,
  isGroupDirtyForRow,
} from "../src/godot/dirtyState";
import {
  cloneTresDocument,
  setPropertyInList,
} from "../src/godot/subResourceOps";
import { GdClassDef, GdFieldDef, TresDocument } from "../src/godot/types";

function makeDoc(props: TresDocument["resource"]["properties"] = []): TresDocument {
  return {
    header: { type: "Resource", format: 3, extraAttrs: {} },
    extResources: [
      { type: "Texture2D", path: "res://icons/wood.png", id: "1_wood" },
    ],
    subResources: [
      {
        type: "Resource",
        id: "Resource_cost1",
        properties: [
          { key: "resource_type", value: { kind: "int", value: 0 } },
          { key: "amount", value: { kind: "int", value: 60 } },
        ],
      },
    ],
    resource: { properties: props },
    lineEnding: "\n",
  };
}

const sampleClass: GdClassDef = {
  className: "SampleBuilding",
  extendsName: "Resource",
  resPath: "res://sample_building.gd",
  ownFields: [],
  allFields: [
    {
      name: "max_level",
      rawType: "int",
      kind: "int",
      defaultValue: { kind: "int", value: 1 },
      definedIn: "SampleBuilding",
    },
    {
      name: "hp",
      rawType: "int",
      kind: "int",
      definedIn: "SampleBuilding",
    },
    {
      name: "offset",
      rawType: "Vector2",
      kind: "Vector2",
      definedIn: "SampleBuilding",
    },
  ],
  enums: {},
  isResource: true,
  subclasses: [],
};

describe("dirtyState real-value baseline comparison", () => {
  it("clears dirty state when an implicit-default int is changed from 1 to 0 and back to 1", () => {
    const baseline = makeDoc([]); // max_level omitted in .tres (implicit default = 1)
    const current = cloneTresDocument(baseline);

    setPropertyInList(current.resource.properties, "max_level", {
      kind: "int",
      value: 0,
    });
    expect(computeRowDirtyState(baseline, current, false, null, sampleClass)).toEqual({
      dirtyFields: ["max_level"],
      isDirty: true,
    });

    setPropertyInList(current.resource.properties, "max_level", {
      kind: "int",
      value: 1,
    });
    expect(computeRowDirtyState(baseline, current, false, null, sampleClass)).toEqual({
      dirtyFields: [],
      isDirty: false,
    });
  });

  it("clears individual cell dirty highlight while keeping other edited fields dirty", () => {
    const baseline = makeDoc([
      { key: "hp", value: { kind: "int", value: 100 }, rawValue: "100" },
      { key: "offset", value: { kind: "vector2", x: 1, y: 2 } },
    ]);
    const current = cloneTresDocument(baseline);

    setPropertyInList(current.resource.properties, "hp", { kind: "int", value: 250 });
    setPropertyInList(current.resource.properties, "offset", {
      kind: "vector2",
      x: 5,
      y: 2,
    });
    expect(computeRowDirtyState(baseline, current, false, null, sampleClass)).toEqual({
      dirtyFields: ["hp", "offset"],
      isDirty: true,
    });

    // Restore hp back to 100
    setPropertyInList(current.resource.properties, "hp", { kind: "int", value: 100 });
    expect(computeRowDirtyState(baseline, current, false, null, sampleClass)).toEqual({
      dirtyFields: ["offset"],
      isDirty: true,
    });

    // Restore offset back to Vector2(1, 2)
    setPropertyInList(current.resource.properties, "offset", {
      kind: "vector2",
      x: 1,
      y: 2,
    });
    expect(computeRowDirtyState(baseline, current, false, null, sampleClass)).toEqual({
      dirtyFields: [],
      isDirty: false,
    });
  });

  it("deep-compares arrays, dictionaries, and inline sub_resources by content", () => {
    const baseline = makeDoc([
      {
        key: "cost",
        value: {
          kind: "typed_array",
          elementType: { kind: "builtin", name: "Resource" },
          items: [{ kind: "sub_resource", id: "Resource_cost1" }],
        },
      },
      {
        key: "meta_map",
        value: {
          kind: "dict",
          entries: [
            { key: { kind: "string", value: "a" }, value: { kind: "int", value: 1 } },
            { key: { kind: "string", value: "b" }, value: { kind: "int", value: 2 } },
          ],
        },
      },
    ]);

    const current = cloneTresDocument(baseline);
    // Edit sub_resource amount: 60 -> 90 -> 60
    current.subResources[0].properties[1].value = { kind: "int", value: 90 };
    expect(computeRowDirtyState(baseline, current, false).dirtyFields).toEqual(["cost"]);

    current.subResources[0].properties[1].value = { kind: "int", value: 60 };
    // Reorder dict entries with identical key/value pairs
    current.resource.properties[1].value = {
      kind: "dict",
      entries: [
        { key: { kind: "string", value: "b" }, value: { kind: "int", value: 2 } },
        { key: { kind: "string", value: "a" }, value: { kind: "int", value: 1 } },
      ],
    };
    expect(computeRowDirtyState(baseline, current, false)).toEqual({
      dirtyFields: [],
      isDirty: false,
    });
  });

  it("treats newly cloned rows as dirty until saved", () => {
    const baseline = makeDoc([{ key: "hp", value: { kind: "int", value: 100 } }]);
    const current = cloneTresDocument(baseline);
    expect(computeRowDirtyState(baseline, current, true)).toEqual({
      dirtyFields: [],
      isDirty: true,
    });
  });
});

describe("flattened SubResource fine-grained dirty state & collapsed group dirty detection", () => {
  const parentAttackField: GdFieldDef = {
    name: "primary_attack",
    rawType: "AttackConfig",
    kind: "sub_resource",
    resourceType: "AttackConfig",
    definedIn: "UnitData",
  };
  const subDamageField: GdFieldDef = {
    name: "damage",
    rawType: "int",
    kind: "int",
    defaultValue: { kind: "int", value: 10 },
    definedIn: "AttackConfig",
  };
  const subCritField: GdFieldDef = {
    name: "crit_rate",
    rawType: "float",
    kind: "float",
    defaultValue: { kind: "float", value: 0.1 },
    definedIn: "AttackConfig",
  };
  const subLabelField: GdFieldDef = {
    name: "label",
    rawType: "String",
    kind: "String",
    definedIn: "AttackConfig",
  };

  function makeAttackDoc(withSub: boolean): TresDocument {
    return {
      header: { type: "Resource", format: 3, extraAttrs: {} },
      extResources: [
        { type: "Script", path: "res://attack_config.gd", id: "1_atk" },
        { type: "Resource", path: "res://shared_attack.tres", id: "2_shared" },
      ],
      subResources: withSub
        ? [
            {
              type: "Resource",
              id: "Resource_atk1",
              properties: [
                { key: "script", value: { kind: "ext_resource", id: "1_atk" } },
                { key: "damage", value: { kind: "int", value: 20 } },
                // crit_rate omitted (implicit default = 0.1)
                // label omitted (implicit fallback = "")
              ],
            },
          ]
        : [],
      resource: {
        properties: withSub
          ? [
              {
                key: "primary_attack",
                value: { kind: "sub_resource", id: "Resource_atk1" },
              },
            ]
          : [],
      },
      lineEnding: "\n",
    };
  }

  it("marks only the modified flattened sub-field dirty and clears it when reverted (including implicit defaults)", () => {
    const baseline = makeAttackDoc(true);
    const current = cloneTresDocument(baseline);

    // Edit only damage: 20 -> 35
    setPropertyInList(current.subResources[0].properties, "damage", {
      kind: "int",
      value: 35,
    });
    expect(
      isFlattenedSubFieldDirty(baseline, current, parentAttackField, subDamageField)
    ).toBe(true);
    expect(
      isFlattenedSubFieldDirty(baseline, current, parentAttackField, subCritField)
    ).toBe(false);
    expect(
      isFlattenedSubFieldDirty(baseline, current, parentAttackField, subLabelField)
    ).toBe(false);
    // Unflattened parent cell still reports dirty whenever any sub-field changes
    expect(computeRowDirtyState(baseline, current, false).dirtyFields).toEqual([
      "primary_attack",
    ]);

    // Edit implicit-default crit_rate: 0.1 -> 0.5 -> 0.1 (explicitly written)
    setPropertyInList(current.subResources[0].properties, "crit_rate", {
      kind: "float",
      value: 0.5,
    });
    expect(
      isFlattenedSubFieldDirty(baseline, current, parentAttackField, subCritField)
    ).toBe(true);

    setPropertyInList(current.subResources[0].properties, "crit_rate", {
      kind: "float",
      value: 0.1,
    });
    expect(
      isFlattenedSubFieldDirty(baseline, current, parentAttackField, subCritField)
    ).toBe(false);

    // Revert damage back to 20 -> all sub-fields clean and parent dirty clears
    setPropertyInList(current.subResources[0].properties, "damage", {
      kind: "int",
      value: 20,
    });
    expect(
      isFlattenedSubFieldDirty(baseline, current, parentAttackField, subDamageField)
    ).toBe(false);
  });

  it("compares only against script defaults when SubResource is created from null, and marks no sub-fields when cleared to null", () => {
    // 1. Created from null: damage = 20 (default 10 -> dirty), crit_rate omitted (default 0.1 -> clean), label omitted ("" -> clean)
    const nullBaseline = makeAttackDoc(false);
    const createdCurrent = makeAttackDoc(true);
    expect(
      isFlattenedSubFieldDirty(
        nullBaseline,
        createdCurrent,
        parentAttackField,
        subDamageField
      )
    ).toBe(true);
    expect(
      isFlattenedSubFieldDirty(
        nullBaseline,
        createdCurrent,
        parentAttackField,
        subCritField
      )
    ).toBe(false);
    expect(
      isFlattenedSubFieldDirty(
        nullBaseline,
        createdCurrent,
        parentAttackField,
        subLabelField
      )
    ).toBe(false);
    const createdDirty = computeRowDirtyState(
      nullBaseline,
      createdCurrent,
      false
    ).dirtyFields;
    expect(createdDirty).toEqual(["primary_attack"]);
    expect(
      isFlattenedSubResourceHeaderDirty(createdDirty, "primary_attack")
    ).toBe(true);

    // Changing damage back to script default 10 clears its sub-field dirty mark,
    // while header cell still indicates structural change (null -> inline)
    setPropertyInList(createdCurrent.subResources[0].properties, "damage", {
      kind: "int",
      value: 10,
    });
    expect(
      isFlattenedSubFieldDirty(
        nullBaseline,
        createdCurrent,
        parentAttackField,
        subDamageField
      )
    ).toBe(false);
    expect(
      isFlattenedSubResourceHeaderDirty(
        computeRowDirtyState(nullBaseline, createdCurrent, false).dirtyFields,
        "primary_attack"
      )
    ).toBe(true);

    // 2. Cleared to null: individual sub-fields are NOT marked yellow; header carries the structural change
    const existingBaseline = makeAttackDoc(true);
    const clearedCurrent = cloneTresDocument(existingBaseline);
    setPropertyInList(clearedCurrent.resource.properties, "primary_attack", {
      kind: "null",
    });
    expect(
      isFlattenedSubFieldDirty(
        existingBaseline,
        clearedCurrent,
        parentAttackField,
        subDamageField
      )
    ).toBe(false);
    expect(
      isFlattenedSubFieldDirty(
        existingBaseline,
        clearedCurrent,
        parentAttackField,
        subCritField
      )
    ).toBe(false);
    const clearedDirty = computeRowDirtyState(
      existingBaseline,
      clearedCurrent,
      false
    ).dirtyFields;
    expect(clearedDirty).toEqual(["primary_attack"]);
    expect(
      isFlattenedSubResourceHeaderDirty(clearedDirty, "primary_attack")
    ).toBe(true);

    // 3. Both null -> clean
    const stillNull = cloneTresDocument(nullBaseline);
    expect(
      isFlattenedSubFieldDirty(
        nullBaseline,
        stillNull,
        parentAttackField,
        subDamageField
      )
    ).toBe(false);
  });

  it("uses pre-conversion external .tres field values as baseline when ExtResource is converted to inline", () => {
    const extDoc: TresDocument = {
      header: { type: "Resource", scriptClass: "AttackConfig", format: 3, extraAttrs: {} },
      extResources: [
        { type: "Script", path: "res://attack_config.gd", id: "1_atk" },
      ],
      subResources: [],
      resource: {
        properties: [
          { key: "script", value: { kind: "ext_resource", id: "1_atk" } },
          { key: "damage", value: { kind: "int", value: 45 } },
          { key: "crit_rate", value: { kind: "float", value: 0.25 } },
        ],
      },
      lineEnding: "\n",
    };

    const extBaseline: TresDocument = {
      header: { type: "Resource", format: 3, extraAttrs: {} },
      extResources: [
        { type: "Script", path: "res://attack_config.gd", id: "1_atk" },
        { type: "Resource", path: "res://shared_attack.tres", id: "2_shared" },
      ],
      subResources: [],
      resource: {
        properties: [
          {
            key: "primary_attack",
            value: { kind: "ext_resource", id: "2_shared" },
          },
        ],
      },
      lineEnding: "\n",
    };

    // Converted to inline with exact same values as extDoc
    const converted = cloneTresDocument(extBaseline);
    converted.subResources.push({
      type: "Resource",
      id: "Resource_inlined",
      properties: [
        { key: "script", value: { kind: "ext_resource", id: "1_atk" } },
        { key: "damage", value: { kind: "int", value: 45 } },
        { key: "crit_rate", value: { kind: "float", value: 0.25 } },
      ],
    });
    setPropertyInList(converted.resource.properties, "primary_attack", {
      kind: "sub_resource",
      id: "Resource_inlined",
    });

    const resolveExt = (p: string) =>
      p === "res://shared_attack.tres" ? extDoc : undefined;

    // Immediately after converting: header is dirty (ExtResource -> inline), all sub-fields are clean!
    const convertedDirty = computeRowDirtyState(
      extBaseline,
      converted,
      false
    ).dirtyFields;
    expect(convertedDirty).toEqual(["primary_attack"]);
    expect(
      isFlattenedSubResourceHeaderDirty(convertedDirty, "primary_attack")
    ).toBe(true);
    expect(
      isFlattenedSubFieldDirty(
        extBaseline,
        converted,
        parentAttackField,
        subDamageField,
        null,
        { resolveExternalDoc: resolveExt, convertedFromExtDoc: extDoc }
      )
    ).toBe(false);
    expect(
      isFlattenedSubFieldDirty(
        extBaseline,
        converted,
        parentAttackField,
        subCritField,
        null,
        { resolveExternalDoc: resolveExt, convertedFromExtDoc: extDoc }
      )
    ).toBe(false);
    expect(
      isFlattenedSubFieldDirty(
        extBaseline,
        converted,
        parentAttackField,
        subLabelField,
        null,
        { resolveExternalDoc: resolveExt, convertedFromExtDoc: extDoc }
      )
    ).toBe(false);

    // Edit only damage: 45 -> 60 -> only damage marks dirty
    setPropertyInList(converted.subResources[0].properties, "damage", {
      kind: "int",
      value: 60,
    });
    expect(
      isFlattenedSubFieldDirty(
        extBaseline,
        converted,
        parentAttackField,
        subDamageField,
        null,
        { resolveExternalDoc: resolveExt, convertedFromExtDoc: extDoc }
      )
    ).toBe(true);
    expect(
      isFlattenedSubFieldDirty(
        extBaseline,
        converted,
        parentAttackField,
        subCritField,
        null,
        { resolveExternalDoc: resolveExt, convertedFromExtDoc: extDoc }
      )
    ).toBe(false);
  });

  it("uses script defaults as baseline when replacing an ExtResource with a freshly created blank inline SubResource", () => {
    const extDoc: TresDocument = {
      header: { type: "Resource", scriptClass: "AttackConfig", format: 3, extraAttrs: {} },
      extResources: [
        { type: "Script", path: "res://attack_config.gd", id: "1_atk" },
      ],
      subResources: [],
      resource: {
        properties: [
          { key: "script", value: { kind: "ext_resource", id: "1_atk" } },
          { key: "damage", value: { kind: "int", value: 99 } },
          { key: "crit_rate", value: { kind: "float", value: 0.75 } },
          { key: "label", value: { kind: "string", value: "Rune Staff" } },
        ],
      },
      lineEnding: "\n",
    };

    const extBaseline: TresDocument = {
      header: { type: "Resource", format: 3, extraAttrs: {} },
      extResources: [
        { type: "Script", path: "res://attack_config.gd", id: "1_atk" },
        { type: "Resource", path: "res://rune_staff.tres", id: "2_staff" },
      ],
      subResources: [],
      resource: {
        properties: [
          {
            key: "primary_attack",
            value: { kind: "ext_resource", id: "2_staff" },
          },
        ],
      },
      lineEnding: "\n",
    };

    // Replace ExtResource with a brand-new blank inline SubResource (all fields omitted = script defaults)
    const freshInline = cloneTresDocument(extBaseline);
    freshInline.subResources.push({
      type: "Resource",
      id: "Resource_fresh_blank",
      properties: [
        { key: "script", value: { kind: "ext_resource", id: "1_atk" } },
      ],
    });
    setPropertyInList(freshInline.resource.properties, "primary_attack", {
      kind: "sub_resource",
      id: "Resource_fresh_blank",
    });

    const resolveExt = (p: string) =>
      p === "res://rune_staff.tres" ? extDoc : undefined;

    // Group header is dirty (ExtResource -> inline SubResource)
    const dirtyFields = computeRowDirtyState(
      extBaseline,
      freshInline,
      false
    ).dirtyFields;
    expect(dirtyFields).toEqual(["primary_attack"]);
    expect(
      isFlattenedSubResourceHeaderDirty(dirtyFields, "primary_attack")
    ).toBe(true);

    // None of the default sub-fields are marked yellow (convertedFromExtDoc is omitted/null)
    expect(
      isFlattenedSubFieldDirty(
        extBaseline,
        freshInline,
        parentAttackField,
        subDamageField,
        null,
        { resolveExternalDoc: resolveExt, convertedFromExtDoc: null }
      )
    ).toBe(false);
    expect(
      isFlattenedSubFieldDirty(
        extBaseline,
        freshInline,
        parentAttackField,
        subCritField,
        null,
        { resolveExternalDoc: resolveExt, convertedFromExtDoc: null }
      )
    ).toBe(false);
    expect(
      isFlattenedSubFieldDirty(
        extBaseline,
        freshInline,
        parentAttackField,
        subLabelField,
        null,
        { resolveExternalDoc: resolveExt, convertedFromExtDoc: null }
      )
    ).toBe(false);

    // Editing only damage from default 10 -> 25 highlights ONLY damage
    setPropertyInList(freshInline.subResources[0].properties, "damage", {
      kind: "int",
      value: 25,
    });
    expect(
      isFlattenedSubFieldDirty(
        extBaseline,
        freshInline,
        parentAttackField,
        subDamageField,
        null,
        { resolveExternalDoc: resolveExt, convertedFromExtDoc: null }
      )
    ).toBe(true);
    expect(
      isFlattenedSubFieldDirty(
        extBaseline,
        freshInline,
        parentAttackField,
        subCritField,
        null,
        { resolveExternalDoc: resolveExt, convertedFromExtDoc: null }
      )
    ).toBe(false);
    expect(
      isFlattenedSubFieldDirty(
        extBaseline,
        freshInline,
        parentAttackField,
        subLabelField,
        null,
        { resolveExternalDoc: resolveExt, convertedFromExtDoc: null }
      )
    ).toBe(false);
  });

  it("detects collapsed group dirty state for both normal @export_group and flattened SubResource groups", () => {
    expect(
      isGroupDirtyForRow(["hp", "primary_attack"], {
        fieldNames: ["attack", "hp"],
      })
    ).toBe(true);
    expect(
      isGroupDirtyForRow(["hp", "primary_attack"], {
        fieldNames: ["armor", "speed"],
      })
    ).toBe(false);
    expect(
      isGroupDirtyForRow(["primary_attack"], {
        parentSubFieldName: "primary_attack",
        fieldNames: ["damage", "crit_rate"],
      })
    ).toBe(true);
    expect(
      isGroupDirtyForRow(["hp"], {
        parentSubFieldName: "primary_attack",
        fieldNames: ["damage", "crit_rate"],
      })
    ).toBe(false);
    expect(
      isGroupDirtyForRow([], {
        parentSubFieldName: "primary_attack",
        fieldNames: ["damage", "crit_rate"],
      })
    ).toBe(false);
  });
});

describe("isFieldValueEqualToDefault real-time default value comparison", () => {
  it("matches explicit values edited back to script defaults and distinguishes dirty vs default", () => {
    const baseline = makeDoc([
      // Saved old value is 5 (non-default; script default is 1)
      { key: "max_level", value: { kind: "int", value: 5 }, rawValue: "5" },
    ]);
    const current = cloneTresDocument(baseline);
    const maxLevelField = sampleClass.allFields[0]; // default = 1

    // Initially 5 != 1 -> not default, not dirty
    expect(
      isFieldValueEqualToDefault(
        maxLevelField,
        current.resource.properties[0].value,
        current
      )
    ).toBe(false);
    expect(computeRowDirtyState(baseline, current, false, null, sampleClass).isDirty).toBe(false);

    // Manually edit non-default old value 5 -> script default 1
    setPropertyInList(current.resource.properties, "max_level", {
      kind: "int",
      value: 1,
    });
    // Simultaneously equals default (gray text) AND dirty vs saved baseline (2px yellow bar)
    expect(
      isFieldValueEqualToDefault(
        maxLevelField,
        current.resource.properties[0].value,
        current
      )
    ).toBe(true);
    expect(computeRowDirtyState(baseline, current, false, null, sampleClass)).toEqual({
      dirtyFields: ["max_level"],
      isDirty: true,
    });
  });

  it("deeply compares vectors, colors, arrays, dicts, and strictly separates null vs empty string", () => {
    const doc = makeDoc([]);
    const vecField: GdFieldDef = {
      name: "offset",
      rawType: "Vector2",
      kind: "Vector2",
      defaultValue: { kind: "vector2", x: 1, y: 2 },
      definedIn: "Test",
    };
    const arrField: GdFieldDef = {
      name: "tags",
      rawType: "Array[String]",
      kind: "array",
      elementKind: "String",
      elementRawType: "String",
      defaultValue: {
        kind: "array",
        items: [{ kind: "string", value: "a" }],
      },
      definedIn: "Test",
    };
    const strField: GdFieldDef = {
      name: "title",
      rawType: "String",
      kind: "String",
      defaultValue: { kind: "string", value: "" },
      definedIn: "Test",
    };
    const extField: GdFieldDef = {
      name: "icon",
      rawType: "Texture2D",
      kind: "ext_resource",
      resourceType: "Texture2D",
      defaultValue: { kind: "null" },
      definedIn: "Test",
    };
    const boolDefaultTrue: GdFieldDef = {
      name: "active",
      rawType: "bool",
      kind: "bool",
      defaultValue: { kind: "bool", value: true },
      definedIn: "Test",
    };

    expect(
      isFieldValueEqualToDefault(vecField, { kind: "vector2", x: 1, y: 2 }, doc)
    ).toBe(true);
    expect(
      isFieldValueEqualToDefault(vecField, { kind: "vector2", x: 1, y: 3 }, doc)
    ).toBe(false);

    // Typed array vs plain array default
    expect(
      isFieldValueEqualToDefault(
        arrField,
        {
          kind: "typed_array",
          elementType: { kind: "builtin", name: "String" },
          items: [{ kind: "string", value: "a" }],
        },
        doc
      )
    ).toBe(true);
    expect(
      isFieldValueEqualToDefault(
        arrField,
        {
          kind: "typed_array",
          elementType: { kind: "builtin", name: "String" },
          items: [],
        },
        doc
      )
    ).toBe(false);

    // null vs "" must NOT match
    expect(
      isFieldValueEqualToDefault(strField, { kind: "string", value: "" }, doc)
    ).toBe(true);
    expect(isFieldValueEqualToDefault(strField, { kind: "null" }, doc)).toBe(false);
    expect(isFieldValueEqualToDefault(extField, { kind: "null" }, doc)).toBe(true);
    expect(isFieldValueEqualToDefault(extField, undefined, doc)).toBe(true);
    expect(
      isFieldValueEqualToDefault(extField, { kind: "string", value: "" }, doc)
    ).toBe(false);

    // bool default true -> true is muted default, false is non-default
    expect(
      isFieldValueEqualToDefault(boolDefaultTrue, { kind: "bool", value: true }, doc)
    ).toBe(true);
    expect(
      isFieldValueEqualToDefault(boolDefaultTrue, { kind: "bool", value: false }, doc)
    ).toBe(false);
  });
});
