import { describe, expect, it } from "vitest";
import { formatDictAtomChip } from "../src/components/TypedDictEditor";
import { tresValuesDeepEqual } from "../src/godot/dirtyState";
import { setFlattenedArrayElement } from "../src/godot/flattenedArrayOps";
import { buildGdProjectIndex } from "../src/godot/gdParser";
import { parseTres, parseTresValue } from "../src/godot/tresParser";
import { formatTresValue, serializeTres } from "../src/godot/tresSerializer";
import {
  findDictEntryIndex,
  getEffectiveDictEntries,
  updateFlattenedDictEntryValue,
} from "../src/godot/typedDictOps";

const index = buildGdProjectIndex([
  {
    resPath: "res://catalog.gd",
    content: `class_name Catalog
extends Resource
@export var labels: Dictionary[int, String] = {}
@export var ids: Array[int] = []
@export var seed: int = 9223372036854775807`,
  },
]);
const field = (name: string) =>
  index.classes.Catalog.allFields.find((f) => f.name === name)!;
const source = `[gd_resource type="Resource" script_class="Catalog" format=3]

[resource]
labels = Dictionary[int, String]({42: "plain", 9007199254740992: "first", 9007199254740993: "second"})
ids = Array[int]([9007199254740993, -9007199254740993, 77])
`;

describe("Godot 64-bit integer preservation", () => {
  it("keeps neighboring keys distinct when editing another dictionary entry", () => {
    const doc = parseTres(source);
    const labels = field("labels");
    const change = { kind: "string" as const, value: "changed" };
    expect(updateFlattenedDictEntryValue(doc, labels, 0, change, index)).toBe(true);
    const saved = parseTres(serializeTres(doc));
    const entries = getEffectiveDictEntries(saved, labels);
    expect(entries.map((e) => formatTresValue(e.key))).toEqual([
      "42",
      "9007199254740992",
      "9007199254740993",
    ]);
    expect(entries[0].value).toEqual({ kind: "string", value: "changed" });
    expect(findDictEntryIndex(entries, entries[2].key, saved)).toBe(2);
  });

  it("preserves untouched IDs when an array is rebuilt", () => {
    const doc = parseTres(source);
    setFlattenedArrayElement(doc, field("ids"), 2, { kind: "int", value: 78 }, index);
    expect(serializeTres(doc)).toContain(
      "ids = Array[int]([9007199254740993, -9007199254740993, 78])"
    );
  });

  it("distinguishes adjacent integers even when their JS numbers are equal", () => {
    const doc = parseTres(source);
    const a = parseTresValue("9007199254740992");
    const b = parseTresValue("9007199254740993");
    expect(tresValuesDeepEqual(a, doc, b, doc)).toBe(false);
    expect(tresValuesDeepEqual(b, doc, structuredClone(b), doc)).toBe(true);
    const exactFloat = parseTresValue("9007199254740992.0");
    expect(tresValuesDeepEqual(a, doc, exactFloat, doc)).toBe(true);
    expect(tresValuesDeepEqual(b, doc, exactFloat, doc)).toBe(false);
  });

  it("keeps the int64 limits exact in defaults, JSON and display text", () => {
    expect(formatTresValue(field("seed").defaultValue!)).toBe("9223372036854775807");
    for (const literal of ["-9223372036854775808", "9223372036854775807"]) {
      const copy = JSON.parse(JSON.stringify(parseTresValue(literal)));
      expect(formatTresValue(copy)).toBe(literal);
      expect(formatDictAtomChip(copy, "int", [], parseTres(source), index)).toBe(literal);
    }
    expect(parseTresValue("42")).toEqual({ kind: "int", value: 42 });
  });
});
