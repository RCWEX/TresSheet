import {
  GdClassDef,
  GdFieldDef,
  GdProjectIndex,
  TresDocument,
  TresValue,
} from "./types";
import {
  resolveRootResourceClass,
  resolveSubResourceClass,
} from "./subResourceOps";
import { getEffectiveArrayItems } from "./flattenedArrayOps";
import {
  areDictKeysEqual,
  getEffectiveDictEntries,
  getFlattenedDictEntryValue,
  getFlattenedDictScriptDefaultEntryValue,
  hasFlattenedDictKey,
} from "./typedDictOps";

function numsEqual(a: number, b: number): boolean {
  const na = Object.is(a, -0) ? 0 : a;
  const nb = Object.is(b, -0) ? 0 : b;
  if (Number.isNaN(na) && Number.isNaN(nb)) return true;
  return Math.abs(na - nb) <= 1e-9;
}

function isNullishValue(val: TresValue | undefined): boolean {
  return val === undefined || val.kind === "null";
}

function normalizeRawText(text: string): string {
  const t = text.trim();
  // Normalize Godot NodePath literal forms: ^"foo" <-> NodePath("foo")
  if (
    (t.startsWith('^"') && t.endsWith('"')) ||
    (t.startsWith("^'") && t.endsWith("'"))
  ) {
    return `NodePath("${t.slice(2, -1)}")`;
  }
  const npMatch = /^NodePath\s*\(\s*(['"])([\s\S]*)\1\s*\)$/.exec(t);
  if (npMatch) {
    return `NodePath("${npMatch[2]}")`;
  }
  return t;
}

/**
 * Returns the effective default value when a property is omitted in a `.tres` file.
 * Mirrors the defaults rendered by `CellEditor` so editing an implicit default
 * away and back again is accurately recognized as unchanged.
 */
export function getImplicitFieldFallback(
  field: GdFieldDef | undefined,
  index?: GdProjectIndex | null
): TresValue | undefined {
  if (!field) return undefined;
  if (field.defaultValue !== undefined) return field.defaultValue;

  switch (field.kind) {
    case "bool":
      return { kind: "bool", value: false };
    case "int":
    case "flags":
      return { kind: "int", value: 0 };
    case "float":
      return { kind: "float", value: 0 };
    case "enum": {
      const firstVal =
        field.inlineEnumOptions?.[0]?.value ??
        (field.enumRef ? index?.enums[field.enumRef]?.values[0]?.value : undefined) ??
        0;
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
    case "ext_resource":
    case "sub_resource":
      return { kind: "null" };
    case "array":
      return { kind: "array", items: [] };
    case "dictionary":
      return { kind: "dict", entries: [] };
    case "readonly": {
      const norm = field.rawType.replace(/\s+/g, "").trim();
      if (norm === "Dictionary" || norm.startsWith("Dictionary[")) {
        return { kind: "dict", entries: [] };
      }
      if (norm === "Array") {
        return { kind: "array", items: [] };
      }
      if (norm === "NodePath") {
        return { kind: "raw", text: 'NodePath("")' };
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

/**
 * Deeply compares two `TresValue` AST nodes by actual semantic value across two documents.
 * Handles primitives, vectors, colors, arrays, dicts, ext_resources (by path), and
 * inline sub_resources (recursively by property values rather than transient IDs).
 */
export function tresValuesDeepEqual(
  a: TresValue | undefined,
  docA: TresDocument,
  b: TresValue | undefined,
  docB: TresDocument,
  index?: GdProjectIndex | null,
  visitedSubPairs: Set<string> = new Set()
): boolean {
  if (isNullishValue(a) && isNullishValue(b)) return true;
  if (!a || !b) return false;

  if (
    (a.kind === "int" || a.kind === "float") &&
    (b.kind === "int" || b.kind === "float")
  ) {
    return numsEqual(a.value, b.value);
  }

  if (
    (a.kind === "array" || a.kind === "typed_array") &&
    (b.kind === "array" || b.kind === "typed_array")
  ) {
    if (a.items.length !== b.items.length) return false;
    for (let i = 0; i < a.items.length; i++) {
      if (
        !tresValuesDeepEqual(
          a.items[i],
          docA,
          b.items[i],
          docB,
          index,
          visitedSubPairs
        )
      ) {
        return false;
      }
    }
    return true;
  }

  if (
    (a.kind === "dict" || a.kind === "typed_dict") &&
    (b.kind === "dict" || b.kind === "typed_dict")
  ) {
    if (a.entries.length !== b.entries.length) return false;
    const matched = new Array<boolean>(b.entries.length).fill(false);
    for (const entryA of a.entries) {
      let found = false;
      for (let j = 0; j < b.entries.length; j++) {
        if (matched[j]) continue;
        const entryB = b.entries[j];
        if (
          tresValuesDeepEqual(
            entryA.key,
            docA,
            entryB.key,
            docB,
            index,
            new Set(visitedSubPairs)
          ) &&
          tresValuesDeepEqual(
            entryA.value,
            docA,
            entryB.value,
            docB,
            index,
            new Set(visitedSubPairs)
          )
        ) {
          matched[j] = true;
          found = true;
          break;
        }
      }
      if (!found) return false;
    }
    return true;
  }

  if (a.kind !== b.kind) return false;

  switch (a.kind) {
    case "bool":
      return b.kind === "bool" && a.value === b.value;
    case "string":
      return b.kind === "string" && a.value === b.value;
    case "string_name":
      return b.kind === "string_name" && a.value === b.value;
    case "vector2":
      return (
        b.kind === "vector2" &&
        numsEqual(a.x, b.x) &&
        numsEqual(a.y, b.y)
      );
    case "vector2i":
      return (
        b.kind === "vector2i" &&
        numsEqual(a.x, b.x) &&
        numsEqual(a.y, b.y)
      );
    case "color":
      return (
        b.kind === "color" &&
        numsEqual(a.r, b.r) &&
        numsEqual(a.g, b.g) &&
        numsEqual(a.b, b.b) &&
        numsEqual(a.a, b.a)
      );
    case "ext_resource": {
      if (b.kind !== "ext_resource") return false;
      const extA = docA.extResources.find((e) => e.id === a.id);
      const extB = docB.extResources.find((e) => e.id === b.id);
      if (extA && extB) {
        return extA.path === extB.path && extA.type === extB.type;
      }
      return a.id === b.id;
    }
    case "sub_resource": {
      if (b.kind !== "sub_resource") return false;
      const subA = docA.subResources.find((s) => s.id === a.id);
      const subB = docB.subResources.find((s) => s.id === b.id);
      if (!subA && !subB) return a.id === b.id;
      if (!subA || !subB) return false;
      if (subA.type !== subB.type) return false;

      const pairKey = `${subA.id}::${subB.id}`;
      if (visitedSubPairs.has(pairKey)) return true;
      visitedSubPairs.add(pairKey);

      const subCls = index
        ? resolveSubResourceClass(docA, subA, index) ??
          resolveSubResourceClass(docB, subB, index)
        : undefined;
      const subFieldMap = new Map<string, GdFieldDef>(
        subCls?.allFields.map((f) => [f.name, f]) ?? []
      );

      const keys = new Set<string>();
      for (const p of subA.properties) {
        if (!p.key.startsWith("metadata/")) keys.add(p.key);
      }
      for (const p of subB.properties) {
        if (!p.key.startsWith("metadata/")) keys.add(p.key);
      }

      for (const k of keys) {
        const pA = subA.properties.find((p) => p.key === k);
        const pB = subB.properties.find((p) => p.key === k);
        const fDef = subFieldMap.get(k);
        const vA = pA?.value ?? getImplicitFieldFallback(fDef, index);
        const vB = pB?.value ?? getImplicitFieldFallback(fDef, index);
        if (
          !tresValuesDeepEqual(vA, docA, vB, docB, index, visitedSubPairs)
        ) {
          return false;
        }
      }
      return true;
    }
    case "raw":
      return b.kind === "raw" && normalizeRawText(a.text) === normalizeRawText(b.text);
    default:
      return false;
  }
}

/**
 * Real-time semantic comparison checking whether a cell's current value equals
 * the script-declared default value (or Godot type default when omitted),
 * independent of whether the `.tres` file explicitly wrote the property or
 * whether the cell has unsaved modifications.
 */
export function isFieldValueEqualToDefault(
  field: GdFieldDef,
  value: TresValue | undefined,
  doc: TresDocument,
  index?: GdProjectIndex | null
): boolean {
  if (value === undefined) return true;
  const defaultVal = getImplicitFieldFallback(field, index);
  if (defaultVal === undefined) return false;
  return tresValuesDeepEqual(value, doc, defaultVal, doc, index);
}

export interface RowDirtyState {
  dirtyFields: string[];
  isDirty: boolean;
}

/**
 * Computes exact dirty fields and overall dirty state by comparing `currentDoc`
 * against the row's `baselineDoc` snapshot using deep semantic value equality.
 */
export function computeRowDirtyState(
  baselineDoc: TresDocument,
  currentDoc: TresDocument,
  isNew: boolean | undefined,
  index?: GdProjectIndex | null,
  fallbackClass?: GdClassDef | null
): RowDirtyState {
  const rootCls =
    (index
      ? resolveRootResourceClass(currentDoc, index) ??
        resolveRootResourceClass(baselineDoc, index)
      : undefined) ??
    fallbackClass ??
    undefined;

  const fieldMap = new Map<string, GdFieldDef>(
    rootCls?.allFields.map((f) => [f.name, f]) ?? []
  );

  const orderedKeys: string[] = [];
  const seen = new Set<string>();
  for (const p of baselineDoc.resource.properties) {
    if (!seen.has(p.key)) {
      seen.add(p.key);
      orderedKeys.push(p.key);
    }
  }
  for (const p of currentDoc.resource.properties) {
    if (!seen.has(p.key)) {
      seen.add(p.key);
      orderedKeys.push(p.key);
    }
  }

  const dirtyFields: string[] = [];
  for (const key of orderedKeys) {
    const pBase = baselineDoc.resource.properties.find((p) => p.key === key);
    const pCurr = currentDoc.resource.properties.find((p) => p.key === key);
    const fDef = fieldMap.get(key);
    const vBase = pBase?.value ?? getImplicitFieldFallback(fDef, index);
    const vCurr = pCurr?.value ?? getImplicitFieldFallback(fDef, index);

    if (!tresValuesDeepEqual(vBase, baselineDoc, vCurr, currentDoc, index)) {
      dirtyFields.push(key);
    }
  }

  return {
    dirtyFields,
    isDirty: Boolean(isNew) || dirtyFields.length > 0,
  };
}

export type ExternalDocResolver = (
  resPath: string
) => TresDocument | null | undefined;

export interface FlattenedSubFieldDirtyOptions {
  /** Resolves external `.tres` documents by `res://` path (used when comparing `ExtResource` values). */
  resolveExternalDoc?: ExternalDocResolver;
  /**
   * Pre-conversion external `.tres` snapshot ONLY when the current inline `SubResource`
   * was created via "转为内联" (converting an `ExtResource` into inline).
   * When omitted and `baseParentVal` is `ext_resource` while `currParentVal` is `sub_resource`,
   * the current inline `SubResource` is a freshly created blank inline resource whose
   * per-field baseline is the script-declared default value.
   */
  convertedFromExtDoc?: TresDocument | null;
}

function resolveFlattenedParentSubFieldValue(
  doc: TresDocument,
  parentVal: TresValue | undefined,
  subField: GdFieldDef,
  index?: GdProjectIndex | null,
  resolveExternalDoc?: ExternalDocResolver
): { value: TresValue | undefined; ownerDoc: TresDocument } | null {
  if (isNullishValue(parentVal)) {
    return {
      value: getImplicitFieldFallback(subField, index),
      ownerDoc: doc,
    };
  }

  if (parentVal?.kind === "sub_resource") {
    const sub = doc.subResources.find((s) => s.id === parentVal.id);
    if (!sub) return null;
    const prop = sub.properties.find((p) => p.key === subField.name);
    return {
      value: prop?.value ?? getImplicitFieldFallback(subField, index),
      ownerDoc: doc,
    };
  }

  if (parentVal?.kind === "ext_resource") {
    const ext = doc.extResources.find((e) => e.id === parentVal.id);
    if (!ext) return null;
    const extDoc = resolveExternalDoc?.(ext.path);
    if (!extDoc) return null;
    const prop = extDoc.resource.properties.find((p) => p.key === subField.name);
    return {
      value: prop?.value ?? getImplicitFieldFallback(subField, index),
      ownerDoc: extDoc,
    };
  }

  return null;
}

/**
 * Checks whether a single flattened SubResource child field cell is dirty
 * relative to `baselineDoc` by strict per-field value comparison:
 *
 * - Current parent cleared to `null` (or still `null`) -> `false` (no sub-field highlight;
 *   the group header cell carries the structural change indicator).
 * - Previously inline `SubResource` -> baseline is the saved snapshot's sub-field value.
 * - Previously `null` -> baseline is the script-declared default value (unchanged defaults stay clean).
 * - Previously `ExtResource` + freshly created blank inline `SubResource` (`convertedFromExtDoc` omitted) ->
 *   baseline is the script-declared default value (all default sub-fields stay clean; only header marks dirty).
 * - Previously `ExtResource` + converted via "转为内联" (`convertedFromExtDoc` provided) ->
 *   baseline is the pre-conversion external `.tres` field value (clean right after conversion;
 *   only subsequently edited sub-fields mark dirty).
 */
export function isFlattenedSubFieldDirty(
  baselineDoc: TresDocument,
  currentDoc: TresDocument,
  parentSubField: GdFieldDef,
  subField: GdFieldDef,
  index?: GdProjectIndex | null,
  optionsOrResolver?: FlattenedSubFieldDirtyOptions | ExternalDocResolver
): boolean {
  const options: FlattenedSubFieldDirtyOptions =
    typeof optionsOrResolver === "function"
      ? { resolveExternalDoc: optionsOrResolver }
      : optionsOrResolver ?? {};
  const { resolveExternalDoc, convertedFromExtDoc } = options;

  const baseParentProp = baselineDoc.resource.properties.find(
    (p) => p.key === parentSubField.name
  );
  const currParentProp = currentDoc.resource.properties.find(
    (p) => p.key === parentSubField.name
  );
  const baseParentVal =
    baseParentProp?.value ?? getImplicitFieldFallback(parentSubField, index);
  const currParentVal =
    currParentProp?.value ?? getImplicitFieldFallback(parentSubField, index);

  if (isNullishValue(currParentVal)) {
    return false;
  }

  if (
    baseParentVal?.kind === "ext_resource" &&
    currParentVal?.kind === "ext_resource" &&
    tresValuesDeepEqual(baseParentVal, baselineDoc, currParentVal, currentDoc, index)
  ) {
    return false;
  }

  const resolvedCurr = resolveFlattenedParentSubFieldValue(
    currentDoc,
    currParentVal,
    subField,
    index,
    resolveExternalDoc
  );
  if (!resolvedCurr) {
    return false;
  }

  // Distinguish "转为内联" (uses pre-conversion external .tres field values) from
  // "+ 新建内联 SubResource" replacing an ExtResource (uses script-declared defaults).
  if (
    baseParentVal?.kind === "ext_resource" &&
    currParentVal?.kind === "sub_resource"
  ) {
    const resolvedBase = convertedFromExtDoc
      ? {
          value:
            convertedFromExtDoc.resource.properties.find(
              (p) => p.key === subField.name
            )?.value ?? getImplicitFieldFallback(subField, index),
          ownerDoc: convertedFromExtDoc,
        }
      : {
          value: getImplicitFieldFallback(subField, index),
          ownerDoc: baselineDoc,
        };
    return !tresValuesDeepEqual(
      resolvedBase.value,
      resolvedBase.ownerDoc,
      resolvedCurr.value,
      resolvedCurr.ownerDoc,
      index
    );
  }

  const resolvedBase = resolveFlattenedParentSubFieldValue(
    baselineDoc,
    baseParentVal,
    subField,
    index,
    resolveExternalDoc
  );
  if (!resolvedBase) {
    return false;
  }

  return !tresValuesDeepEqual(
    resolvedBase.value,
    resolvedBase.ownerDoc,
    resolvedCurr.value,
    resolvedCurr.ownerDoc,
    index
  );
}

/**
 * Checks whether a flattened SubResource group header cell (for a specific file column/row)
 * should display the overall dirty indicator — true for ANY structural change
 * (`null` <-> inline, `ExtResource` -> inline, replacing `ExtResource`) OR any sub-field edit,
 * regardless of whether the group is expanded or collapsed.
 */
export function isFlattenedSubResourceHeaderDirty(
  dirtyFields: readonly string[],
  parentSubFieldName: string
): boolean {
  return dirtyFields.includes(parentSubFieldName);
}

/**
 * Checks whether a single flattened `Array[T]` index cell (`[arrayIndex]`) is dirty
 * relative to `baselineDoc`:
 * - Out-of-bounds blank slot (`arrayIndex >= currItems.length`) -> `false`
 *   (length shrinkage is indicated on the group header cell).
 * - Newly expanded slot (`arrayIndex >= baseItems.length`) -> `true`.
 * - Existing slot in both snapshots -> deep semantic inequality check.
 */
export function isFlattenedArrayElementDirty(
  baselineDoc: TresDocument,
  currentDoc: TresDocument,
  parentArrayField: GdFieldDef,
  arrayIndex: number,
  index?: GdProjectIndex | null
): boolean {
  if (arrayIndex < 0) return false;
  const currItems = getEffectiveArrayItems(currentDoc, parentArrayField);
  if (arrayIndex >= currItems.length) return false;

  const baseItems = getEffectiveArrayItems(baselineDoc, parentArrayField);
  if (arrayIndex >= baseItems.length) return true;

  return !tresValuesDeepEqual(
    baseItems[arrayIndex],
    baselineDoc,
    currItems[arrayIndex],
    currentDoc,
    index
  );
}

/**
 * Checks whether an existing flattened `Dictionary[Enum, Simple]` cell value should render
 * muted gray (ONLY when the script's default dictionary ALSO contains `enumKeyInt` with an equal value).
 * When the script default dictionary does not contain `enumKeyInt`, explicit values such as `0`,
 * `false`, or `""` render bright white so they are immediately distinguishable from absent keys.
 */
export function isFlattenedDictValueEqualToScriptDefault(
  doc: TresDocument,
  parentDictField: GdFieldDef,
  enumKeyInt: number,
  currentValue: TresValue | undefined,
  index?: GdProjectIndex | null
): boolean {
  if (currentValue === undefined) return true;
  const scriptDefVal = getFlattenedDictScriptDefaultEntryValue(
    parentDictField,
    enumKeyInt
  );
  if (scriptDefVal === undefined) return false;
  return tresValuesDeepEqual(currentValue, doc, scriptDefVal, doc, index);
}

/**
 * Checks whether a single flattened `Dictionary[Enum, Simple]` key cell (`enumKeyInt`) is dirty
 * relative to `baselineDoc`:
 * - Key added (absent in baseline, present in current) -> `true`.
 * - Key deleted (present in baseline, absent in current) -> `true`.
 * - Key absent in both -> `false`.
 * - Key present in both -> deep semantic inequality check on value.
 */
export function isFlattenedDictEntryDirty(
  baselineDoc: TresDocument,
  currentDoc: TresDocument,
  parentDictField: GdFieldDef,
  enumKeyInt: number,
  index?: GdProjectIndex | null
): boolean {
  const inBase = hasFlattenedDictKey(baselineDoc, parentDictField, enumKeyInt);
  const inCurr = hasFlattenedDictKey(currentDoc, parentDictField, enumKeyInt);
  if (!inBase && !inCurr) return false;
  if (inBase !== inCurr) return true;
  const baseVal = getFlattenedDictEntryValue(
    baselineDoc,
    parentDictField,
    enumKeyInt
  );
  const currVal = getFlattenedDictEntryValue(
    currentDoc,
    parentDictField,
    enumKeyInt
  );
  return !tresValuesDeepEqual(baseVal, baselineDoc, currVal, currentDoc, index);
}

/**
 * Checks whether a single Mode B (entry-by-entry) flattened `Dictionary[K, V]` slot (`slotIndex`)
 * is dirty relative to `baselineDoc`, comparing strictly by its current entry's semantic Key:
 * - Out-of-bounds blank slot (`slotIndex >= currEntries.length`) -> `false`.
 * - Key absent in `baselineDoc` (newly added or renamed key) -> `true`.
 * - Key present in `baselineDoc` -> deep semantic inequality check on value.
 * (Deleted keys and whole-dict changes are indicated on the group header cell & collapsed dirty bar.)
 */
export function isFlattenedDictSlotDirty(
  baselineDoc: TresDocument,
  currentDoc: TresDocument,
  parentDictField: GdFieldDef,
  slotIndex: number,
  index?: GdProjectIndex | null
): boolean {
  if (slotIndex < 0) return false;
  const currEntries = getEffectiveDictEntries(currentDoc, parentDictField);
  if (slotIndex >= currEntries.length) return false;

  const currEntry = currEntries[slotIndex];
  const baseEntries = getEffectiveDictEntries(baselineDoc, parentDictField);
  const baseMatch = baseEntries.find((be) =>
    areDictKeysEqual(be.key, baselineDoc, currEntry.key, currentDoc)
  );
  if (!baseMatch) return true;

  return !tresValuesDeepEqual(
    baseMatch.value,
    baselineDoc,
    currEntry.value,
    currentDoc,
    index
  );
}

export interface DirtyGroupRowCheckInput {
  parentSubFieldName?: string;
  parentArrayFieldName?: string;
  parentDictFieldName?: string;
  fieldNames: string[];
}

/**
 * Checks whether a collapsible field group (`@export_group`, flattened SubResource,
 * flattened Array[T], or flattened Dictionary[Enum, Simple] group) contains any unsaved dirty field for a given row.
 */
export function isGroupDirtyForRow(
  dirtyFields: readonly string[],
  group: DirtyGroupRowCheckInput
): boolean {
  if (dirtyFields.length === 0) return false;
  if (group.parentSubFieldName) {
    return dirtyFields.includes(group.parentSubFieldName);
  }
  if (group.parentArrayFieldName) {
    return dirtyFields.includes(group.parentArrayFieldName);
  }
  if (group.parentDictFieldName) {
    return dirtyFields.includes(group.parentDictFieldName);
  }
  return group.fieldNames.some((name) => dirtyFields.includes(name));
}
