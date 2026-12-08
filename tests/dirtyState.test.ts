import { describe, expect, it } from "vitest";
import { computeRowDirtyState } from "../src/godot/dirtyState";
import { cloneTresDocument, setPropertyInList } from "../src/godot/subResourceOps";
import { GdClassDef, TresDocument } from "../src/godot/types";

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
