import {
  GdFieldDef,
  GdFieldKind,
  GdProjectIndex,
  TresDocument,
  TresValue,
} from "./types";
import type { BatchPasteRowUpdate } from "./cellClipboard";
import {
  buildTypedArrayValue,
  cloneTresDocument,
  setPropertyInList,
} from "./subResourceOps";

/**
 * Single-cell editable element kinds eligible for simple `Array[T]` flattening.
 * Complex types (`sub_resource`, nested `array`, `readonly` such as Dictionary/Curve/Vector3)
 * are intentionally excluded and never display a flatten toggle.
 */
export const FLATTENABLE_ARRAY_ELEMENT_KINDS: ReadonlySet<GdFieldKind> =
  new Set<GdFieldKind>([
    "int",
    "float",
    "bool",
    "String",
    "StringName",
    "enum",
    "flags",
    "file",
    "Vector2",
    "Vector2i",
    "Color",
    "ext_resource",
  ]);

/**
 * Returns true if `field` is a typed simple `Array[T]` eligible for flattened index rows.
 */
export function isFlattenableSimpleArrayField(field: GdFieldDef): boolean {
  return (
    field.kind === "array" &&
    field.elementKind !== undefined &&
    FLATTENABLE_ARRAY_ELEMENT_KINDS.has(field.elementKind)
  );
}

/**
 * Returns the effective items of an array field in `doc`
 * (falling back to the script-declared default array when the property is omitted).
 */
export function getEffectiveArrayItems(
  doc: TresDocument,
  parentArrayField: GdFieldDef
): TresValue[] {
  const prop = doc.resource.properties.find(
    (p) => p.key === parentArrayField.name
  );
  const val = prop?.value ?? parentArrayField.defaultValue;
  if (val && (val.kind === "typed_array" || val.kind === "array")) {
    return val.items;
  }
  return [];
}

/**
 * Returns the standard Godot default value for element type `T` of a simple `Array[T]`.
 * Used for filling skipped indices during auto-expansion and for non-shifting slot clear (`Delete` / `Ctrl+X`).
 */
export function getArrayElementDefaultValue(
  parentArrayField: GdFieldDef,
  index?: GdProjectIndex | null
): TresValue {
  switch (parentArrayField.elementKind) {
    case "bool":
      return { kind: "bool", value: false };
    case "int":
    case "flags":
      return { kind: "int", value: 0 };
    case "float":
      return { kind: "float", value: 0 };
    case "enum": {
      const firstVal =
        parentArrayField.inlineEnumOptions?.[0]?.value ??
        (parentArrayField.enumRef
          ? index?.enums[parentArrayField.enumRef]?.values[0]?.value
          : undefined) ??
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
      return { kind: "null" };
    default:
      return { kind: "null" };
  }
}

/**
 * Returns the script-declared default item at `indexPos` if the parent array declares one,
 * otherwise falls back to element type `T`'s standard default value.
 */
export function getArrayElementScriptDefaultAt(
  parentArrayField: GdFieldDef,
  indexPos: number,
  index?: GdProjectIndex | null
): TresValue {
  const def = parentArrayField.defaultValue;
  if (
    def &&
    (def.kind === "array" || def.kind === "typed_array") &&
    indexPos >= 0 &&
    indexPos < def.items.length
  ) {
    return structuredClone(def.items[indexPos]);
  }
  return getArrayElementDefaultValue(parentArrayField, index);
}

/**
 * Synthesizes a `GdFieldDef` for flattened array element slot `[indexPos]`
 * so `CellEditor`, clipboard compatibility, and default-value styling work identically to scalar fields.
 */
export function createArrayElementFieldDef(
  parentArrayField: GdFieldDef,
  indexPos: number
): GdFieldDef {
  const elemKind = parentArrayField.elementKind ?? "readonly";
  const elemRawType = parentArrayField.elementRawType ?? elemKind;
  const defArr = parentArrayField.defaultValue;
  const scriptItemDefault =
    defArr &&
    (defArr.kind === "array" || defArr.kind === "typed_array") &&
    indexPos >= 0 &&
    indexPos < defArr.items.length
      ? defArr.items[indexPos]
      : undefined;

  return {
    name: `[${indexPos}]`,
    rawType: elemRawType,
    kind: elemKind,
    resourceType: parentArrayField.resourceType,
    enumRef: parentArrayField.enumRef,
    inlineEnumOptions: parentArrayField.inlineEnumOptions,
    range: parentArrayField.range,
    fileFilters: parentArrayField.fileFilters,
    defaultValue: scriptItemDefault,
    definedIn: parentArrayField.definedIn,
  };
}

/**
 * Writes `nextVal` at `indexPos` of `parentArrayField` inside a mutable `draft` document.
 * If `indexPos >= currentLength`, automatically expands the array to `indexPos + 1`
 * and fills skipped intermediate indices with type `T`'s standard default value.
 */
export function setFlattenedArrayElement(
  draft: TresDocument,
  parentArrayField: GdFieldDef,
  indexPos: number,
  nextVal: TresValue,
  index: GdProjectIndex
): void {
  if (indexPos < 0) return;
  const curItems = getEffectiveArrayItems(draft, parentArrayField).map((it) =>
    structuredClone(it)
  );
  while (curItems.length < indexPos) {
    curItems.push(getArrayElementDefaultValue(parentArrayField, index));
  }
  if (indexPos === curItems.length) {
    curItems.push(nextVal);
  } else {
    curItems[indexPos] = nextVal;
  }
  const typedVal = buildTypedArrayValue(draft, parentArrayField, curItems, index);
  setPropertyInList(draft.resource.properties, parentArrayField.name, typedVal);
}

/**
 * Removes the element at `indexPos` of `parentArrayField` inside a mutable `draft` document,
 * shifting subsequent items forward. Returns `true` if an element existed and was removed.
 */
export function removeFlattenedArrayElement(
  draft: TresDocument,
  parentArrayField: GdFieldDef,
  indexPos: number,
  index: GdProjectIndex
): boolean {
  const curItems = getEffectiveArrayItems(draft, parentArrayField).map((it) =>
    structuredClone(it)
  );
  if (indexPos < 0 || indexPos >= curItems.length) return false;
  curItems.splice(indexPos, 1);
  const typedVal = buildTypedArrayValue(draft, parentArrayField, curItems, index);
  setPropertyInList(draft.resource.properties, parentArrayField.name, typedVal);
  return true;
}

/**
 * Removes element at `indexPos` of `parentArrayField` across every loaded document that has
 * an element at `indexPos`, returning atomic per-file document updates for single Undo/Redo.
 */
export function removeFlattenedArrayIndexAcrossDocs(
  docsByResPath: Map<string, TresDocument>,
  parentArrayField: GdFieldDef,
  indexPos: number,
  index: GdProjectIndex
): { rowResPath: string; nextDoc: TresDocument; dirtyFieldNames: string[] }[] {
  if (indexPos < 0) return [];
  const updates: {
    rowResPath: string;
    nextDoc: TresDocument;
    dirtyFieldNames: string[];
  }[] = [];

  for (const [rowResPath, doc] of docsByResPath.entries()) {
    const curItems = getEffectiveArrayItems(doc, parentArrayField);
    if (indexPos >= curItems.length) continue;
    const draft = cloneTresDocument(doc);
    if (removeFlattenedArrayElement(draft, parentArrayField, indexPos, index)) {
      updates.push({
        rowResPath,
        nextDoc: draft,
        dirtyFieldNames: [parentArrayField.name],
      });
    }
  }
  return updates;
}

/**
 * Computes the maximum array length across all loaded documents for a flattened `Array[T]` field.
 */
export function computeFlattenedArrayMaxLength(
  docs: readonly TresDocument[],
  parentArrayField: GdFieldDef
): number {
  let maxLen = 0;
  for (const doc of docs) {
    const len = getEffectiveArrayItems(doc, parentArrayField).length;
    if (len > maxLen) maxLen = len;
  }
  return maxLen;
}

export interface BatchRemoveArrayItemTarget {
  rowResPath: string;
  parentArrayField: GdFieldDef;
  arrayIndex: number;
}

export interface BatchRemoveArrayItemsResult {
  updates: BatchPasteRowUpdate[];
  removedCount: number;
  skippedBlankCount: number;
}

/**
 * Removes one or more flattened `Array[T]` element slots (supporting single cell,
 * same-column multi-selection, and cross-file multi-selection).
 * Indices within each `(rowResPath, parentArrayField)` group are deduplicated and
 * spliced strictly from highest index to lowest so index shifts never corrupt targets.
 * Multiple removals within the same `.tres` file merge into a single cloned document
 * for atomic Undo/Redo. Out-of-bounds blank slots are safely ignored with zero side effects.
 */
export function executeBatchRemoveFlattenedArrayElements(
  docsByResPath: Map<string, TresDocument>,
  targets: readonly BatchRemoveArrayItemTarget[],
  index: GdProjectIndex
): BatchRemoveArrayItemsResult {
  const workingDrafts = new Map<string, TresDocument>();
  const dirtyFieldsByRow = new Map<string, Set<string>>();
  const grouped = new Map<
    string,
    { rowResPath: string; parentArrayField: GdFieldDef; indices: Set<number> }
  >();
  const groupOrder: string[] = [];

  for (const t of targets) {
    const key = `${t.rowResPath}::${t.parentArrayField.name}`;
    let grp = grouped.get(key);
    if (!grp) {
      grp = {
        rowResPath: t.rowResPath,
        parentArrayField: t.parentArrayField,
        indices: new Set<number>(),
      };
      grouped.set(key, grp);
      groupOrder.push(key);
    }
    grp.indices.add(t.arrayIndex);
  }

  let removedCount = 0;
  let skippedBlankCount = 0;

  for (const key of groupOrder) {
    const grp = grouped.get(key)!;
    const baseDoc = docsByResPath.get(grp.rowResPath);
    if (!baseDoc) continue;

    const sortedDesc = Array.from(grp.indices).sort((a, b) => b - a);
    for (const idxPos of sortedDesc) {
      const existingDraft = workingDrafts.get(grp.rowResPath);
      const probeDoc = existingDraft ?? baseDoc;
      const curItems = getEffectiveArrayItems(probeDoc, grp.parentArrayField);
      if (idxPos < 0 || idxPos >= curItems.length) {
        skippedBlankCount++;
        continue;
      }

      const draft = existingDraft ?? cloneTresDocument(baseDoc);
      if (!existingDraft) {
        workingDrafts.set(grp.rowResPath, draft);
      }

      if (
        removeFlattenedArrayElement(draft, grp.parentArrayField, idxPos, index)
      ) {
        removedCount++;
        let dirtySet = dirtyFieldsByRow.get(grp.rowResPath);
        if (!dirtySet) {
          dirtySet = new Set<string>();
          dirtyFieldsByRow.set(grp.rowResPath, dirtySet);
        }
        dirtySet.add(grp.parentArrayField.name);
      }
    }
  }

  const updates: BatchPasteRowUpdate[] = [];
  for (const [rowResPath, nextDoc] of workingDrafts.entries()) {
    const dirtySet = dirtyFieldsByRow.get(rowResPath);
    if (dirtySet && dirtySet.size > 0) {
      updates.push({
        rowResPath,
        nextDoc,
        dirtyFieldNames: Array.from(dirtySet),
      });
    }
  }

  return {
    updates,
    removedCount,
    skippedBlankCount,
  };
}
