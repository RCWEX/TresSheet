import {
  GdEnumOption,
  GdFieldDef,
  GdFieldKind,
  GdProjectIndex,
  TresDocument,
  TresValue,
} from "./types";
import { FLATTENABLE_ARRAY_ELEMENT_KINDS } from "./flattenedArrayOps";
import {
  buildTypedDictValue,
  cloneTresDocument,
  setPropertyInList,
} from "./subResourceOps";
import {
  collectSubResourceRefsInValue,
  gcAndTopoSortSubResources,
} from "./tresSerializer";
import { t } from "../i18n";

/**
 * Single-cell editable value kinds for strongly-typed `Dictionary[K, V]`:
 * - Uses compact anchored popover editor when `valueKind` is in this set.
 * - Uses right drawer (`SubResourceDrawer`) for complex value kinds (`sub_resource`, `array`, `dictionary`, `readonly`).
 */
export const SIMPLE_DICT_VALUE_KINDS: ReadonlySet<GdFieldKind> =
  FLATTENABLE_ARRAY_ELEMENT_KINDS;

export function isSimpleDictValueKind(kind: GdFieldKind | undefined): boolean {
  return kind !== undefined && SIMPLE_DICT_VALUE_KINDS.has(kind);
}

/**
 * Returns true if a `Dictionary[K, V]` field has a complex value type that should
 * open in the right-side `SubResourceDrawer` rather than a compact popover.
 */
export function isDrawerDictField(field: GdFieldDef): boolean {
  return field.kind === "dictionary" && !isSimpleDictValueKind(field.valueKind);
}

/**
 * Returns enum options for the key type of a `Dictionary[Enum, V]` field.
 */
export function getDictKeyEnumOptions(
  field: GdFieldDef,
  index?: GdProjectIndex | null
): GdEnumOption[] {
  if (field.keyKind !== "enum" || !field.keyEnumRef || !index) return [];
  return index.enums[field.keyEnumRef]?.values ?? [];
}

/**
 * Returns enum options for the value type of a `Dictionary[K, Enum]` field.
 */
export function getDictValueEnumOptions(
  field: GdFieldDef,
  index?: GdProjectIndex | null
): GdEnumOption[] {
  if (field.valueKind !== "enum" || !field.valueEnumRef || !index) return [];
  return index.enums[field.valueEnumRef]?.values ?? [];
}

/**
 * Returns true for ANY strongly-typed `Dictionary[K, V]` field.
 * Untyped `Dictionary` remains `kind === "readonly"` and is excluded.
 */
export function isFlattenableDictField(field: GdFieldDef): boolean {
  return field.kind === "dictionary";
}

/**
 * Returns the finite maximum entry count for dictionaries with a bounded key space
 * (`enum` -> enum member count, `bool` -> 2), or `null` for unbounded key types.
 */
export function getDictKeyMaxCount(
  field: GdFieldDef,
  index?: GdProjectIndex | null
): number | null {
  if (field.kind !== "dictionary") return null;
  if (field.keyKind === "bool") return 2;
  if (field.keyKind === "enum") {
    if (!field.keyEnumRef || !index?.enums[field.keyEnumRef]) return null;
    return index.enums[field.keyEnumRef].values.length;
  }
  return null;
}

export type DictColumnWeightTier = "bool" | 1 | 2 | 3;

/**
 * Classifies a dictionary key or value field kind into its natural dual-column width tier:
 * - `"bool"`: ultra-narrow fixed checkbox width (`auto` / `shrink-0`)
 * - `1` (narrow): `int`, `float`
 * - `2` (medium): `String`, `StringName`, `enum`, `flags`, `Color` (and default fallback)
 * - `3` (wide): `ext_resource`, `sub_resource`, `file`, `Vector2`, `Vector2i`, `array`, `dictionary`
 */
export function getDictColumnWeightTier(
  kind: GdFieldKind | undefined
): DictColumnWeightTier {
  switch (kind) {
    case "bool":
      return "bool";
    case "int":
    case "float":
      return 1;
    case "ext_resource":
    case "sub_resource":
    case "file":
    case "Vector2":
    case "Vector2i":
    case "array":
    case "dictionary":
      return 3;
    case "String":
    case "StringName":
    case "enum":
    case "flags":
    case "Color":
    default:
      return 2;
  }
}

/**
 * Computes responsive CSS Grid `[keyTrack, valueTrack]` definitions for an entry-flattened
 * `[Key Control] : [Value Control]` cell based on each side's natural field type weight.
 */
export function computeDictEntryColumnTracks(
  keyKind: GdFieldKind | undefined,
  valueKind: GdFieldKind | undefined
): [string, string] {
  const kTier = getDictColumnWeightTier(keyKind);
  const vTier = getDictColumnWeightTier(valueKind);

  if (kTier === "bool" && vTier === "bool") {
    return ["auto", "auto"];
  }
  if (kTier === "bool") {
    return ["auto", "minmax(0, 1fr)"];
  }
  if (vTier === "bool") {
    return ["minmax(0, 1fr)", "auto"];
  }

  if (kTier === vTier) {
    return ["minmax(0, 1fr)", "minmax(0, 1fr)"];
  }

  if (kTier === 1 && vTier === 3) {
    return ["clamp(34px, 24%, 56px)", "minmax(0, 1fr)"];
  }
  if (kTier === 3 && vTier === 1) {
    return ["minmax(0, 1fr)", "clamp(34px, 26%, 58px)"];
  }
  if (kTier === 1 && vTier === 2) {
    return ["clamp(36px, 30%, 64px)", "minmax(0, 1fr)"];
  }
  if (kTier === 2 && vTier === 1) {
    return ["minmax(0, 1fr)", "clamp(36px, 30%, 64px)"];
  }
  if (kTier === 2 && vTier === 3) {
    return ["minmax(0, 2fr)", "minmax(0, 3fr)"];
  }
  // kTier === 3 && vTier === 2
  return ["minmax(0, 3fr)", "minmax(0, 2fr)"];
}

/**
 * Computes the maximum number of entries across all loaded documents for a flattened `Dictionary[K, V]` field.
 */
export function computeFlattenedDictMaxLength(
  docs: readonly TresDocument[],
  parentDictField: GdFieldDef
): number {
  let maxLen = 0;
  for (const doc of docs) {
    const len = getEffectiveDictEntries(doc, parentDictField).length;
    if (len > maxLen) maxLen = len;
  }
  return maxLen;
}

/**
 * Synthesizes a `GdFieldDef` representing a 0-based entry slot (`#1`, `#2`, ...)
 * in flattened `Dictionary[K, V]` rows/columns.
 */
export function createDictEntryFieldDef(
  dictField: GdFieldDef,
  slotIndex: number
): GdFieldDef {
  return {
    name: `#${slotIndex + 1}`,
    rawType: `${dictField.keyRawType ?? "?"} : ${dictField.valueRawType ?? "?"}`,
    kind: "dictionary",
    keyKind: dictField.keyKind,
    keyRawType: dictField.keyRawType,
    keyEnumRef: dictField.keyEnumRef,
    keyResourceType: dictField.keyResourceType,
    valueKind: dictField.valueKind,
    valueRawType: dictField.valueRawType,
    valueEnumRef: dictField.valueEnumRef,
    valueResourceType: dictField.valueResourceType,
    valueElementKind: dictField.valueElementKind,
    valueElementRawType: dictField.valueElementRawType,
    definedIn: dictField.definedIn,
  };
}

/**
 * Returns the effective entries of a `Dictionary[K, V]` field in `doc`
 * (falling back to the script-declared default dictionary when omitted).
 */
export function getEffectiveDictEntries(
  doc: TresDocument,
  dictField: GdFieldDef
): { key: TresValue; value: TresValue }[] {
  const prop = doc.resource.properties.find((p) => p.key === dictField.name);
  const val = prop?.value ?? dictField.defaultValue;
  if (val && (val.kind === "typed_dict" || val.kind === "dict")) {
    return val.entries;
  }
  return [];
}

/**
 * Synthesizes a `GdFieldDef` representing the Key control of `dictField`.
 */
export function createDictKeyFieldDef(dictField: GdFieldDef): GdFieldDef {
  const keyKind = dictField.keyKind ?? "readonly";
  return {
    name: `${dictField.name}.key`,
    rawType: dictField.keyRawType ?? keyKind,
    kind: keyKind,
    enumRef: dictField.keyEnumRef,
    resourceType: dictField.keyResourceType,
    definedIn: dictField.definedIn,
  };
}

/**
 * Synthesizes a `GdFieldDef` representing the Value control of `dictField`
 * (used inside the dictionary editor, flattened entry cells, and single-entry drawer).
 */
export function createDictValueFieldDef(
  dictField: GdFieldDef,
  labelName?: string
): GdFieldDef {
  const valueKind = dictField.valueKind ?? "readonly";
  return {
    name: labelName ?? `${dictField.name}.value`,
    rawType: dictField.valueRawType ?? valueKind,
    kind: valueKind,
    elementKind: dictField.valueElementKind,
    elementRawType: dictField.valueElementRawType,
    enumRef: dictField.valueEnumRef,
    resourceType: dictField.valueResourceType,
    definedIn: dictField.definedIn,
  };
}

/**
 * Returns the initial default value for a newly inserted entry's Value in `dictField`.
 */
export function getDictEntryDefaultValue(
  dictField: GdFieldDef,
  index?: GdProjectIndex | null
): TresValue {
  switch (dictField.valueKind) {
    case "bool":
      return { kind: "bool", value: false };
    case "int":
    case "flags":
      return { kind: "int", value: 0 };
    case "float":
      return { kind: "float", value: 0 };
    case "enum": {
      const firstVal =
        (dictField.valueEnumRef
          ? index?.enums[dictField.valueEnumRef]?.values[0]?.value
          : undefined) ?? 0;
      return { kind: "int", value: firstVal };
    }
    case "String":
    case "file":
      return { kind: "string", value: "" };
    case "StringName":
      return { kind: "string_name", value: "" };
    case "Vector2":
      return { kind: "vector2", x: 0, y: 0 };
    case "Vector2i":
      return { kind: "vector2i", x: 0, y: 0 };
    case "Color":
      return { kind: "color", r: 0, g: 0, b: 0, a: 1 };
    case "array":
      return { kind: "array", items: [] };
    case "dictionary":
      return { kind: "dict", entries: [] };
    case "ext_resource":
    case "sub_resource":
    default:
      return { kind: "null" };
  }
}

function dictNumsEqual(a: number, b: number): boolean {
  const na = Object.is(a, -0) ? 0 : a;
  const nb = Object.is(b, -0) ? 0 : b;
  if (Number.isNaN(na) && Number.isNaN(nb)) return true;
  return Math.abs(na - nb) <= 1e-9;
}

/**
 * Semantic equality comparison for two dictionary keys.
 * External resource keys (`ext_resource`) are compared strictly by resolved `res://` path
 * rather than document-local IDs.
 */
export function areDictKeysEqual(
  keyA: TresValue,
  docA: TresDocument,
  keyB: TresValue,
  docB: TresDocument
): boolean {
  if (keyA.kind === "null" && keyB.kind === "null") return true;
  if (
    (keyA.kind === "int" || keyA.kind === "float") &&
    (keyB.kind === "int" || keyB.kind === "float")
  ) {
    return dictNumsEqual(keyA.value, keyB.value);
  }
  if (keyA.kind !== keyB.kind) return false;

  switch (keyA.kind) {
    case "bool":
      return keyB.kind === "bool" && keyA.value === keyB.value;
    case "string":
      return keyB.kind === "string" && keyA.value === keyB.value;
    case "string_name":
      return keyB.kind === "string_name" && keyA.value === keyB.value;
    case "vector2":
      return (
        keyB.kind === "vector2" &&
        dictNumsEqual(keyA.x, keyB.x) &&
        dictNumsEqual(keyA.y, keyB.y)
      );
    case "vector2i":
      return (
        keyB.kind === "vector2i" &&
        dictNumsEqual(keyA.x, keyB.x) &&
        dictNumsEqual(keyA.y, keyB.y)
      );
    case "color":
      return (
        keyB.kind === "color" &&
        dictNumsEqual(keyA.r, keyB.r) &&
        dictNumsEqual(keyA.g, keyB.g) &&
        dictNumsEqual(keyA.b, keyB.b) &&
        dictNumsEqual(keyA.a, keyB.a)
      );
    case "ext_resource": {
      if (keyB.kind !== "ext_resource") return false;
      const pathA = docA.extResources.find((e) => e.id === keyA.id)?.path;
      const pathB = docB.extResources.find((e) => e.id === keyB.id)?.path;
      if (pathA !== undefined && pathB !== undefined) {
        return pathA === pathB;
      }
      return keyA.id === keyB.id;
    }
    case "sub_resource":
      return keyB.kind === "sub_resource" && keyA.id === keyB.id;
    case "raw":
      return keyB.kind === "raw" && keyA.text.trim() === keyB.text.trim();
    default:
      return false;
  }
}

export function findDictEntryIndex(
  entries: readonly { key: TresValue; value: TresValue }[],
  targetKey: TresValue,
  doc: TresDocument
): number {
  for (let i = 0; i < entries.length; i++) {
    if (areDictKeysEqual(entries[i].key, doc, targetKey, doc)) {
      return i;
    }
  }
  return -1;
}

/**
 * Checks whether `candidateKey` duplicates any entry in `entries` other than `ignoreIdx`.
 */
export function hasDuplicateDictKey(
  entries: readonly { key: TresValue; value: TresValue }[],
  ignoreIdx: number,
  candidateKey: TresValue,
  doc: TresDocument
): boolean {
  for (let i = 0; i < entries.length; i++) {
    if (i === ignoreIdx) continue;
    if (areDictKeysEqual(entries[i].key, doc, candidateKey, doc)) {
      return true;
    }
  }
  return false;
}

/**
 * Checks whether an external resource path (`res://...`) is already used as a key in `entries`
 * (excluding `ignoreIdx`) BEFORE registering any `[ext_resource]` header in `doc`.
 */
export function hasDuplicateExtResourceDictKey(
  entries: readonly { key: TresValue; value: TresValue }[],
  ignoreIdx: number,
  candidateResPath: string,
  doc: TresDocument
): boolean {
  for (let i = 0; i < entries.length; i++) {
    if (i === ignoreIdx) continue;
    const k = entries[i].key;
    if (k.kind === "ext_resource") {
      const existingPath = doc.extResources.find((e) => e.id === k.id)?.path;
      if (existingPath === candidateResPath) {
        return true;
      }
    }
  }
  return false;
}

export interface GeneratedDictKeyResult {
  key: TresValue | null;
  exhaustedReason?: string;
}

/**
 * Generates a non-conflicting initial key when clicking `+ 添加键值对` in the Dictionary editor.
 */
export function generateNextUniqueDictKey(
  dictField: GdFieldDef,
  existingEntries: readonly { key: TresValue; value: TresValue }[],
  doc: TresDocument,
  index?: GdProjectIndex | null
): GeneratedDictKeyResult {
  switch (dictField.keyKind) {
    case "enum": {
      const opts = getDictKeyEnumOptions(dictField, index);
      for (const opt of opts) {
        const candidate: TresValue = { kind: "int", value: opt.value };
        if (findDictEntryIndex(existingEntries, candidate, doc) === -1) {
          return { key: candidate };
        }
      }
      return { key: null, exhaustedReason: t("dict.exhausted.enum") };
    }
    case "bool": {
      const fVal: TresValue = { kind: "bool", value: false };
      if (findDictEntryIndex(existingEntries, fVal, doc) === -1) {
        return { key: fVal };
      }
      const tVal: TresValue = { kind: "bool", value: true };
      if (findDictEntryIndex(existingEntries, tVal, doc) === -1) {
        return { key: tVal };
      }
      return { key: null, exhaustedReason: t("dict.exhausted.bool") };
    }
    case "int":
    case "flags": {
      for (let n = 0; n < 100000; n++) {
        const candidate: TresValue = { kind: "int", value: n };
        if (findDictEntryIndex(existingEntries, candidate, doc) === -1) {
          return { key: candidate };
        }
      }
      return { key: null, exhaustedReason: t("dict.exhausted.unique") };
    }
    case "float": {
      for (let n = 0; n < 100000; n++) {
        const candidate: TresValue = { kind: "float", value: n };
        if (findDictEntryIndex(existingEntries, candidate, doc) === -1) {
          return { key: candidate };
        }
      }
      return { key: null, exhaustedReason: t("dict.exhausted.unique") };
    }
    case "String":
    case "file": {
      const empty: TresValue = { kind: "string", value: "" };
      if (findDictEntryIndex(existingEntries, empty, doc) === -1) {
        return { key: empty };
      }
      for (let n = 1; n < 100000; n++) {
        const candidate: TresValue = { kind: "string", value: `key_${n}` };
        if (findDictEntryIndex(existingEntries, candidate, doc) === -1) {
          return { key: candidate };
        }
      }
      return { key: null, exhaustedReason: t("dict.exhausted.unique") };
    }
    case "StringName": {
      const empty: TresValue = { kind: "string_name", value: "" };
      if (findDictEntryIndex(existingEntries, empty, doc) === -1) {
        return { key: empty };
      }
      for (let n = 1; n < 100000; n++) {
        const candidate: TresValue = { kind: "string_name", value: `key_${n}` };
        if (findDictEntryIndex(existingEntries, candidate, doc) === -1) {
          return { key: candidate };
        }
      }
      return { key: null, exhaustedReason: t("dict.exhausted.unique") };
    }
    case "Vector2": {
      for (let n = 0; n < 100000; n++) {
        const candidate: TresValue = { kind: "vector2", x: n, y: 0 };
        if (findDictEntryIndex(existingEntries, candidate, doc) === -1) {
          return { key: candidate };
        }
      }
      return { key: null, exhaustedReason: t("dict.exhausted.unique") };
    }
    case "Vector2i": {
      for (let n = 0; n < 100000; n++) {
        const candidate: TresValue = { kind: "vector2i", x: n, y: 0 };
        if (findDictEntryIndex(existingEntries, candidate, doc) === -1) {
          return { key: candidate };
        }
      }
      return { key: null, exhaustedReason: t("dict.exhausted.unique") };
    }
    case "Color": {
      const presets: [number, number, number, number][] = [
        [1, 1, 1, 1],
        [0, 0, 0, 1],
        [1, 0, 0, 1],
        [0, 1, 0, 1],
        [0, 0, 1, 1],
        [1, 1, 0, 1],
        [0, 1, 1, 1],
        [1, 0, 1, 1],
      ];
      for (const [r, g, b, a] of presets) {
        const candidate: TresValue = { kind: "color", r, g, b, a };
        if (findDictEntryIndex(existingEntries, candidate, doc) === -1) {
          return { key: candidate };
        }
      }
      for (let n = 1; n <= 255; n++) {
        const candidate: TresValue = {
          kind: "color",
          r: Number((n / 255).toFixed(4)),
          g: 0,
          b: 0,
          a: 1,
        };
        if (findDictEntryIndex(existingEntries, candidate, doc) === -1) {
          return { key: candidate };
        }
      }
      return { key: null, exhaustedReason: t("dict.exhausted.unique") };
    }
    case "ext_resource":
    case "sub_resource": {
      const nullKey: TresValue = { kind: "null" };
      if (findDictEntryIndex(existingEntries, nullKey, doc) === -1) {
        return { key: nullKey };
      }
      return { key: null, exhaustedReason: t("dict.exhausted.emptyResource") };
    }
    default:
      return { key: null, exhaustedReason: t("dict.exhausted.unsupported") };
  }
}

function gcDictRemovedValuesIfNeeded(
  draft: TresDocument,
  removedValues: readonly TresValue[]
): void {
  const removedRefs = new Set<string>();
  for (const v of removedValues) {
    collectSubResourceRefsInValue(v, removedRefs);
  }
  if (removedRefs.size > 0) {
    draft.subResources = gcAndTopoSortSubResources(draft);
  }
}

export interface AppendFlattenedDictEntryResult {
  appended: boolean;
  newIndex: number;
  exhaustedReason?: string;
}

/**
 * Appends a new non-conflicting default key-value entry to `parentDictField` inside a mutable `draft`.
 */
export function appendFlattenedDictEntry(
  draft: TresDocument,
  parentDictField: GdFieldDef,
  index?: GdProjectIndex | null
): AppendFlattenedDictEntryResult {
  const curEntries = getEffectiveDictEntries(draft, parentDictField).map((e) => ({
    key: structuredClone(e.key),
    value: structuredClone(e.value),
  }));
  const generated = generateNextUniqueDictKey(
    parentDictField,
    curEntries,
    draft,
    index
  );
  if (!generated.key) {
    return {
      appended: false,
      newIndex: -1,
      exhaustedReason: generated.exhaustedReason,
    };
  }

  curEntries.push({
    key: structuredClone(generated.key),
    value: getDictEntryDefaultValue(parentDictField, index),
  });
  const typedVal = buildTypedDictValue(draft, parentDictField, curEntries, index);
  setPropertyInList(draft.resource.properties, parentDictField.name, typedVal);
  return {
    appended: true,
    newIndex: curEntries.length - 1,
  };
}

/**
 * Updates the Key of entry `entryIndex` in `parentDictField` inside a mutable `draft`.
 * Rejects duplicate keys (returning `false` without mutating) and GCs orphaned SubResources if replaced.
 */
export function updateFlattenedDictEntryKey(
  draft: TresDocument,
  parentDictField: GdFieldDef,
  entryIndex: number,
  nextKey: TresValue,
  index?: GdProjectIndex | null
): boolean {
  const curEntries = getEffectiveDictEntries(draft, parentDictField).map((e) => ({
    key: structuredClone(e.key),
    value: structuredClone(e.value),
  }));
  if (entryIndex < 0 || entryIndex >= curEntries.length) return false;
  if (hasDuplicateDictKey(curEntries, entryIndex, nextKey, draft)) return false;

  const prevKey = curEntries[entryIndex].key;
  if (areDictKeysEqual(prevKey, draft, nextKey, draft)) return false;
  curEntries[entryIndex].key = nextKey;
  const typedVal = buildTypedDictValue(draft, parentDictField, curEntries, index);
  setPropertyInList(draft.resource.properties, parentDictField.name, typedVal);
  gcDictRemovedValuesIfNeeded(draft, [prevKey]);
  return true;
}

/**
 * Updates the Value of entry `entryIndex` in `parentDictField` inside a mutable `draft`,
 * running orphan SubResource GC when replacing a value that referenced any SubResource.
 */
export function updateFlattenedDictEntryValue(
  draft: TresDocument,
  parentDictField: GdFieldDef,
  entryIndex: number,
  nextVal: TresValue,
  index?: GdProjectIndex | null
): boolean {
  const curEntries = getEffectiveDictEntries(draft, parentDictField).map((e) => ({
    key: structuredClone(e.key),
    value: structuredClone(e.value),
  }));
  if (entryIndex < 0 || entryIndex >= curEntries.length) return false;

  const prevVal = curEntries[entryIndex].value;
  curEntries[entryIndex].value = nextVal;
  const typedVal = buildTypedDictValue(draft, parentDictField, curEntries, index);
  setPropertyInList(draft.resource.properties, parentDictField.name, typedVal);
  gcDictRemovedValuesIfNeeded(draft, [prevVal]);
  return true;
}

/**
 * Deletes the dictionary entry at 0-based `entryIndex` from `parentDictField` in a mutable `draft`.
 * Runs orphan `SubResource` GC if the removed entry referenced any sub-resource.
 */
export function deleteFlattenedDictEntryAtIndex(
  draft: TresDocument,
  parentDictField: GdFieldDef,
  entryIndex: number,
  index?: GdProjectIndex | null
): boolean {
  const curEntries = getEffectiveDictEntries(draft, parentDictField).map((e) => ({
    key: structuredClone(e.key),
    value: structuredClone(e.value),
  }));
  if (entryIndex < 0 || entryIndex >= curEntries.length) return false;

  const [removed] = curEntries.splice(entryIndex, 1);
  const typedVal = buildTypedDictValue(draft, parentDictField, curEntries, index);
  setPropertyInList(draft.resource.properties, parentDictField.name, typedVal);
  gcDictRemovedValuesIfNeeded(draft, [removed.key, removed.value]);
  return true;
}

/**
 * Upserts `{ key, value }` into `parentDictField` inside a mutable `draft`:
 * - If `key` already exists (by `areDictKeysEqual`), updates its value in place and GCs any orphaned SubResources.
 * - If `key` does not exist, appends `{ key, value }` as a new entry.
 */
export function upsertFlattenedDictEntry(
  draft: TresDocument,
  parentDictField: GdFieldDef,
  key: TresValue,
  value: TresValue,
  index?: GdProjectIndex | null
): "updated" | "inserted" {
  const curEntries = getEffectiveDictEntries(draft, parentDictField).map((e) => ({
    key: structuredClone(e.key),
    value: structuredClone(e.value),
  }));
  const existingIdx = findDictEntryIndex(curEntries, key, draft);
  if (existingIdx !== -1) {
    const prevVal = curEntries[existingIdx].value;
    curEntries[existingIdx].value = value;
    const typedVal = buildTypedDictValue(
      draft,
      parentDictField,
      curEntries,
      index
    );
    setPropertyInList(
      draft.resource.properties,
      parentDictField.name,
      typedVal
    );
    gcDictRemovedValuesIfNeeded(draft, [prevVal]);
    return "updated";
  }

  curEntries.push({ key, value });
  const typedVal = buildTypedDictValue(draft, parentDictField, curEntries, index);
  setPropertyInList(draft.resource.properties, parentDictField.name, typedVal);
  return "inserted";
}

export const getDictValueDefaultForKind = getDictEntryDefaultValue;

function extractNonEmptyStringKey(key: TresValue): string | null {
  if ((key.kind === "string" || key.kind === "string_name") && key.value.length > 0) {
    return key.value;
  }
  return null;
}

/**
 * Collects all non-empty `String` / `StringName` keys observed for `dictField`
 * across all loaded documents in the current sheet (plus script default dict keys).
 * Deduplicated and sorted by frequency descending, then lexicographically ascending.
 */
export function collectSheetStringDictKeys(
  docs: readonly TresDocument[],
  dictField: GdFieldDef
): string[] {
  if (
    dictField.kind !== "dictionary" ||
    (dictField.keyKind !== "String" && dictField.keyKind !== "StringName")
  ) {
    return [];
  }

  const freq = new Map<string, number>();

  for (const doc of docs) {
    const entries = getEffectiveDictEntries(doc, dictField);
    const seenInDoc = new Set<string>();
    for (const entry of entries) {
      const k = extractNonEmptyStringKey(entry.key);
      if (k !== null && !seenInDoc.has(k)) {
        seenInDoc.add(k);
        freq.set(k, (freq.get(k) ?? 0) + 1);
      }
    }
  }

  // Include script-declared default dictionary keys as fallback candidates even if
  // every loaded file explicitly overrides the field.
  if (
    dictField.defaultValue &&
    (dictField.defaultValue.kind === "typed_dict" ||
      dictField.defaultValue.kind === "dict")
  ) {
    for (const entry of dictField.defaultValue.entries) {
      const k = extractNonEmptyStringKey(entry.key);
      if (k !== null && !freq.has(k)) {
        freq.set(k, 0);
      }
    }
  }

  return Array.from(freq.entries())
    .sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      return a[0].localeCompare(b[0]);
    })
    .map(([k]) => k);
}

export interface FilterDictKeySuggestionsOptions {
  /**
   * When `false` (e.g. just focused before typing any filter character),
   * skips query filtering and also excludes the current entry's own existing non-empty key
   * so clicking an already-filled key does not show a redundant self-only popup.
   */
  filterByQuery?: boolean;
}

/**
 * Filters sheet-collected `String` / `StringName` dictionary key candidates for a
 * specific entry being edited:
 * - Unconditionally excludes all non-empty keys already used in the same document
 *   (including the current entry's own existing key).
 * - Also excludes any candidate strictly equal to the current input text (`cand === query`).
 * - When `filterByQuery === false` or `query` is empty, returns all remaining candidates
 *   in original frequency order.
 * - When `filterByQuery !== false` and `query` is non-empty, filters by case-insensitive
 *   substring match with case-insensitive exact matches prioritized first.
 */
export function filterDictKeySuggestions(
  candidates: readonly string[],
  entries: readonly { key: TresValue; value: TresValue }[],
  _ignoreRowIdx: number,
  query: string,
  options?: FilterDictKeySuggestionsOptions
): string[] {
  if (candidates.length === 0) return [];

  const filterByQuery = options?.filterByQuery ?? true;
  const excludedKeys = new Set<string>();
  for (let i = 0; i < entries.length; i++) {
    const existingKey = extractNonEmptyStringKey(entries[i].key);
    if (existingKey !== null) {
      excludedKeys.add(existingKey);
    }
  }

  const available = candidates.filter(
    (c) => !excludedKeys.has(c) && !(query.length > 0 && c === query)
  );
  if (!filterByQuery || query.length === 0) {
    return available;
  }

  const lowerQuery = query.toLowerCase();
  const exactInsensitiveMatches: string[] = [];
  const substringMatches: string[] = [];

  for (const cand of available) {
    const lowerCand = cand.toLowerCase();
    if (!lowerCand.includes(lowerQuery)) continue;
    if (lowerCand === lowerQuery) {
      exactInsensitiveMatches.push(cand);
    } else {
      substringMatches.push(cand);
    }
  }

  return [...exactInsensitiveMatches, ...substringMatches];
}

/**
 * Returns enum options missing from `entries` for a `Dictionary[Enum, V]` field,
 * preserving the enum declaration order.
 */
export function getMissingEnumDictKeysInEntries(
  entries: readonly { key: TresValue; value: TresValue }[],
  dictField: GdFieldDef,
  doc: TresDocument,
  index?: GdProjectIndex | null
): GdEnumOption[] {
  if (dictField.kind !== "dictionary" || dictField.keyKind !== "enum") {
    return [];
  }
  const opts = getDictKeyEnumOptions(dictField, index);
  if (opts.length === 0) return [];
  return opts.filter(
    (opt) =>
      findDictEntryIndex(entries, { kind: "int", value: opt.value }, doc) === -1
  );
}

/**
 * Returns enum options missing from `doc`'s effective entries for a `Dictionary[Enum, V]` field,
 * preserving the enum declaration order.
 */
export function getMissingEnumDictKeys(
  doc: TresDocument,
  dictField: GdFieldDef,
  index?: GdProjectIndex | null
): GdEnumOption[] {
  const entries = getEffectiveDictEntries(doc, dictField);
  return getMissingEnumDictKeysInEntries(entries, dictField, doc, index);
}

/**
 * Appends all missing enum keys (in enum declaration order) to a `Dictionary[Enum, V]`
 * field inside mutable `draft`, preserving all existing entries and values untouched.
 * Each appended entry receives an independent default value instance.
 * Does NOT mutate `draft` when no enum keys are missing.
 */
export function fillMissingEnumDictKeys(
  draft: TresDocument,
  dictField: GdFieldDef,
  index?: GdProjectIndex | null
): { addedCount: number } {
  if (dictField.kind !== "dictionary" || dictField.keyKind !== "enum") {
    return { addedCount: 0 };
  }
  const curEntries = getEffectiveDictEntries(draft, dictField);
  const missingOpts = getMissingEnumDictKeysInEntries(
    curEntries,
    dictField,
    draft,
    index
  );
  if (missingOpts.length === 0) {
    return { addedCount: 0 };
  }

  const nextEntries = curEntries.map((e) => ({
    key: structuredClone(e.key),
    value: structuredClone(e.value),
  }));

  for (const opt of missingOpts) {
    nextEntries.push({
      key: { kind: "int", value: opt.value },
      value: structuredClone(getDictValueDefaultForKind(dictField, index)),
    });
  }

  const typedVal = buildTypedDictValue(draft, dictField, nextEntries, index);
  setPropertyInList(draft.resource.properties, dictField.name, typedVal);
  return { addedCount: missingOpts.length };
}

export interface BatchFillEnumDictTarget {
  rowResPath: string;
  dictField: GdFieldDef;
}

export interface BatchFillEnumDictUpdate {
  rowResPath: string;
  nextDoc: TresDocument;
  dirtyFieldNames: string[];
}

export interface BatchFillEnumDictResult {
  updates: BatchFillEnumDictUpdate[];
  updatedFileCount: number;
  totalAddedKeys: number;
  alreadyCompleteCount: number;
}

/**
 * Atomically fills missing enum keys across one or more files/fields, returning
 * per-file cloned document updates suitable for a single Undo/Redo batch commit.
 */
export function executeBatchFillMissingEnumDictKeys(
  docsByResPath: ReadonlyMap<string, TresDocument>,
  targets: readonly BatchFillEnumDictTarget[],
  index?: GdProjectIndex | null
): BatchFillEnumDictResult {
  const fieldsByRow = new Map<string, GdFieldDef[]>();
  const seenRowField = new Set<string>();

  for (const t of targets) {
    if (t.dictField.kind !== "dictionary" || t.dictField.keyKind !== "enum") {
      continue;
    }
    const dedupeKey = `${t.rowResPath}\0${t.dictField.name}`;
    if (seenRowField.has(dedupeKey)) continue;
    seenRowField.add(dedupeKey);
    const list = fieldsByRow.get(t.rowResPath);
    if (list) {
      list.push(t.dictField);
    } else {
      fieldsByRow.set(t.rowResPath, [t.dictField]);
    }
  }

  const updates: BatchFillEnumDictUpdate[] = [];
  let totalAddedKeys = 0;
  let alreadyCompleteCount = 0;

  for (const [rowResPath, dictFields] of fieldsByRow.entries()) {
    const origDoc = docsByResPath.get(rowResPath);
    if (!origDoc) continue;

    let draft: TresDocument | null = null;
    const dirtyFieldNames: string[] = [];

    for (const dictField of dictFields) {
      const targetDoc = draft ?? origDoc;
      if (getMissingEnumDictKeys(targetDoc, dictField, index).length === 0) {
        alreadyCompleteCount++;
        continue;
      }
      if (!draft) {
        draft = cloneTresDocument(origDoc);
      }
      const { addedCount } = fillMissingEnumDictKeys(draft, dictField, index);
      if (addedCount > 0) {
        totalAddedKeys += addedCount;
        dirtyFieldNames.push(dictField.name);
      } else {
        alreadyCompleteCount++;
      }
    }

    if (draft && dirtyFieldNames.length > 0) {
      updates.push({
        rowResPath,
        nextDoc: draft,
        dirtyFieldNames,
      });
    }
  }

  return {
    updates,
    updatedFileCount: updates.length,
    totalAddedKeys,
    alreadyCompleteCount,
  };
}

/**
 * Truncates long key/value preview strings for hover tooltips so extremely long
 * text cannot blow up floating preview width or height.
 */
export function truncateDictPreviewText(text: string, maxChars = 50): string {
  const normalized = text.replace(/\r?\n/g, " ");
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, Math.max(1, maxChars - 1))}…`;
}
