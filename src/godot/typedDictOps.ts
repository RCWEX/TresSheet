import {
  GdEnumOption,
  GdFieldDef,
  GdFieldKind,
  GdProjectIndex,
  TresDocument,
  TresValue,
} from "./types";
import { FLATTENABLE_ARRAY_ELEMENT_KINDS } from "./flattenedArrayOps";
import { buildTypedDictValue, setPropertyInList } from "./subResourceOps";
import {
  collectSubResourceRefsInValue,
  gcAndTopoSortSubResources,
} from "./tresSerializer";

/**
 * Single-cell editable value kinds for strongly-typed `Dictionary[K, V]`:
 * - Uses compact anchored popover editor when `valueKind` is in this set.
 * - Uses right drawer (`SubResourceDrawer`) for complex value kinds (`sub_resource`, `array`, `dictionary`, `readonly`).
 * - Eligible for conditional enum-key flattening strictly when `keyKind === "enum"` AND `valueKind` is in this set.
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

export type DictFlattenMode = "enum" | "entry" | null;

/**
 * Routes a `Dictionary[K, V]` field to either:
 * - `"enum"`: Enum-key aligned flattening (`Dictionary[Enum, 12 Simple]`)
 * - `"entry"`: Entry-by-entry slot flattening (all other `Dictionary[K, V]`)
 * - `null`: Not a strongly-typed dictionary
 */
export function getDictFlattenMode(
  field: GdFieldDef,
  index?: GdProjectIndex | null
): DictFlattenMode {
  if (field.kind !== "dictionary") return null;
  if (isFlattenableEnumDictField(field, index)) return "enum";
  return "entry";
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
 * in Mode B (entry-by-entry) flattened dictionaries.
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
 * Strictly returns true ONLY when `field` is `Dictionary[Enum, Simple]` where:
 * - `field.kind === "dictionary"`
 * - `field.keyKind === "enum"` and its enum definition has at least 1 member
 * - `field.valueKind` is one of the 12 single-cell editable simple types
 */
export function isFlattenableEnumDictField(
  field: GdFieldDef,
  index?: GdProjectIndex | null
): boolean {
  if (field.kind !== "dictionary") return false;
  if (field.keyKind !== "enum") return false;
  if (!isSimpleDictValueKind(field.valueKind)) return false;
  return getDictKeyEnumOptions(field, index).length > 0;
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
 * (used both inside the dictionary editor and for flattened `Dictionary[Enum, Simple]` child rows).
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
      return { key: null, exhaustedReason: "已包含全部枚举项" };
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
      return { key: null, exhaustedReason: "已包含全部布尔键" };
    }
    case "int":
    case "flags": {
      for (let n = 0; n < 100000; n++) {
        const candidate: TresValue = { kind: "int", value: n };
        if (findDictEntryIndex(existingEntries, candidate, doc) === -1) {
          return { key: candidate };
        }
      }
      return { key: null, exhaustedReason: "无法生成唯一键" };
    }
    case "float": {
      for (let n = 0; n < 100000; n++) {
        const candidate: TresValue = { kind: "float", value: n };
        if (findDictEntryIndex(existingEntries, candidate, doc) === -1) {
          return { key: candidate };
        }
      }
      return { key: null, exhaustedReason: "无法生成唯一键" };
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
      return { key: null, exhaustedReason: "无法生成唯一键" };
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
      return { key: null, exhaustedReason: "无法生成唯一键" };
    }
    case "Vector2": {
      for (let n = 0; n < 100000; n++) {
        const candidate: TresValue = { kind: "vector2", x: n, y: 0 };
        if (findDictEntryIndex(existingEntries, candidate, doc) === -1) {
          return { key: candidate };
        }
      }
      return { key: null, exhaustedReason: "无法生成唯一键" };
    }
    case "Vector2i": {
      for (let n = 0; n < 100000; n++) {
        const candidate: TresValue = { kind: "vector2i", x: n, y: 0 };
        if (findDictEntryIndex(existingEntries, candidate, doc) === -1) {
          return { key: candidate };
        }
      }
      return { key: null, exhaustedReason: "无法生成唯一键" };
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
      return { key: null, exhaustedReason: "无法生成唯一键" };
    }
    case "ext_resource":
    case "sub_resource": {
      const nullKey: TresValue = { kind: "null" };
      if (findDictEntryIndex(existingEntries, nullKey, doc) === -1) {
        return { key: nullKey };
      }
      return { key: null, exhaustedReason: "请先为当前空资源键选择资源" };
    }
    default:
      return { key: null, exhaustedReason: "该键类型暂不支持自动生成" };
  }
}

/**
 * Returns true if `doc`'s effective dictionary for `parentDictField` contains `enumKeyInt`.
 */
export function hasFlattenedDictKey(
  doc: TresDocument,
  parentDictField: GdFieldDef,
  enumKeyInt: number
): boolean {
  const entries = getEffectiveDictEntries(doc, parentDictField);
  return entries.some(
    (e) =>
      (e.key.kind === "int" || e.key.kind === "float") &&
      Math.trunc(e.key.value) === enumKeyInt
  );
}

/**
 * Returns the value associated with `enumKeyInt` in `doc`'s effective dictionary,
 * or `undefined` when the key does not exist in the dictionary.
 */
export function getFlattenedDictEntryValue(
  doc: TresDocument,
  parentDictField: GdFieldDef,
  enumKeyInt: number
): TresValue | undefined {
  const entries = getEffectiveDictEntries(doc, parentDictField);
  const hit = entries.find(
    (e) =>
      (e.key.kind === "int" || e.key.kind === "float") &&
      Math.trunc(e.key.value) === enumKeyInt
  );
  return hit?.value;
}

/**
 * Returns the script-declared default value for `enumKeyInt` ONLY if the field's script
 * default dictionary explicitly contains `enumKeyInt`; otherwise returns `undefined`.
 */
export function getFlattenedDictScriptDefaultEntryValue(
  parentDictField: GdFieldDef,
  enumKeyInt: number
): TresValue | undefined {
  const def = parentDictField.defaultValue;
  if (!def || (def.kind !== "dict" && def.kind !== "typed_dict")) {
    return undefined;
  }
  const hit = def.entries.find(
    (e) =>
      (e.key.kind === "int" || e.key.kind === "float") &&
      Math.trunc(e.key.value) === enumKeyInt
  );
  return hit?.value;
}

/**
 * Inserts or updates `enumKeyInt -> nextVal` in `parentDictField` of a mutable `draft` document.
 * When inserting a new key, maintains key enum declaration order when possible.
 */
export function setFlattenedDictEntry(
  draft: TresDocument,
  parentDictField: GdFieldDef,
  enumKeyInt: number,
  nextVal: TresValue,
  index?: GdProjectIndex | null
): void {
  const curEntries = getEffectiveDictEntries(draft, parentDictField).map((e) => ({
    key: structuredClone(e.key),
    value: structuredClone(e.value),
  }));
  const existingIdx = curEntries.findIndex(
    (e) =>
      (e.key.kind === "int" || e.key.kind === "float") &&
      Math.trunc(e.key.value) === enumKeyInt
  );
  if (existingIdx !== -1) {
    curEntries[existingIdx].value = nextVal;
  } else {
    const newEntry = {
      key: { kind: "int" as const, value: enumKeyInt },
      value: nextVal,
    };
    const opts = getDictKeyEnumOptions(parentDictField, index);
    const orderByVal = new Map(opts.map((o, i) => [o.value, i]));
    const targetOrder = orderByVal.get(enumKeyInt);
    if (targetOrder !== undefined) {
      const insertAt = curEntries.findIndex((e) => {
        if (e.key.kind !== "int" && e.key.kind !== "float") return false;
        const ord = orderByVal.get(Math.trunc(e.key.value));
        return ord !== undefined && ord > targetOrder;
      });
      if (insertAt !== -1) {
        curEntries.splice(insertAt, 0, newEntry);
      } else {
        curEntries.push(newEntry);
      }
    } else {
      curEntries.push(newEntry);
    }
  }

  const typedVal = buildTypedDictValue(draft, parentDictField, curEntries, index);
  setPropertyInList(draft.resource.properties, parentDictField.name, typedVal);
}

/**
 * Deletes `enumKeyInt` from `parentDictField` in a mutable `draft` document.
 * Runs orphan `SubResource` GC if the removed entry referenced any sub-resource.
 * Returns `true` if the key existed and was removed, `false` otherwise.
 */
export function deleteFlattenedDictEntry(
  draft: TresDocument,
  parentDictField: GdFieldDef,
  enumKeyInt: number,
  index?: GdProjectIndex | null
): boolean {
  const curEntries = getEffectiveDictEntries(draft, parentDictField).map((e) => ({
    key: structuredClone(e.key),
    value: structuredClone(e.value),
  }));
  const existingIdx = curEntries.findIndex(
    (e) =>
      (e.key.kind === "int" || e.key.kind === "float") &&
      Math.trunc(e.key.value) === enumKeyInt
  );
  if (existingIdx === -1) return false;

  const [removed] = curEntries.splice(existingIdx, 1);
  const typedVal = buildTypedDictValue(draft, parentDictField, curEntries, index);
  setPropertyInList(draft.resource.properties, parentDictField.name, typedVal);

  const removedRefs = new Set<string>();
  collectSubResourceRefsInValue(removed.key, removedRefs);
  collectSubResourceRefsInValue(removed.value, removedRefs);
  if (removedRefs.size > 0) {
    draft.subResources = gcAndTopoSortSubResources(draft);
  }
  return true;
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

/**
 * Truncates long key/value preview strings for hover tooltips so extremely long
 * text cannot blow up floating preview width or height.
 */
export function truncateDictPreviewText(text: string, maxChars = 50): string {
  const normalized = text.replace(/\r?\n/g, " ");
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, Math.max(1, maxChars - 1))}…`;
}
