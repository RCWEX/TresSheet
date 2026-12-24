import { BatchPasteRowUpdate } from "./cellClipboard";
import { getImplicitFieldFallback, tresValuesDeepEqual } from "./dirtyState";
import {
  buildTypedArrayValue,
  buildTypedDictValue,
  cloneTresDocument,
  deletePropertyInList,
  setPropertyInList,
} from "./subResourceOps";
import {
  getArrayElementDefaultValue,
  getArrayElementScriptDefaultAt,
  getEffectiveArrayItems,
} from "./flattenedArrayOps";
import {
  deleteFlattenedDictEntry,
  deleteFlattenedDictEntryAtIndex,
  getEffectiveDictEntries,
  getFlattenedDictEntryValue,
  getFlattenedDictScriptDefaultEntryValue,
  hasFlattenedDictKey,
  setFlattenedDictEntry,
} from "./typedDictOps";
import {
  collectSubResourceRefsInValue,
  gcAndTopoSortSubResources,
} from "./tresSerializer";
import {
  GdFieldDef,
  GdProjectIndex,
  TresDocument,
  TresProperty,
  TresValue,
} from "./types";

function normalizeRawType(rawType: string): string {
  return rawType.replace(/\s+/g, "").trim();
}

const CLEARABLE_READONLY_VALUE_TYPES = new Set([
  "NodePath",
  "Vector3",
  "Vector3i",
  "Vector4",
  "Vector4i",
  "Rect2",
  "Rect2i",
  "Transform2D",
  "Transform3D",
  "Basis",
  "Quaternion",
  "AABB",
  "PackedByteArray",
  "PackedInt32Array",
  "PackedInt64Array",
  "PackedFloat32Array",
  "PackedFloat64Array",
  "PackedStringArray",
  "PackedVector2Array",
  "PackedVector3Array",
  "PackedColorArray",
]);

/**
 * Returns whether a field supports resetting (removing its `.tres` override key
 * so it falls back to the `.gd` script's `@export` default value).
 */
export function isResettableField(field: GdFieldDef): boolean {
  if (field.name === "script" || field.name.startsWith("metadata/")) {
    return false;
  }
  switch (field.kind) {
    case "ext_resource":
    case "sub_resource":
    case "String":
    case "file":
    case "StringName":
    case "int":
    case "flags":
    case "float":
    case "bool":
    case "enum":
    case "Vector2":
    case "Vector2i":
    case "Color":
    case "array":
    case "dictionary":
      return true;
    case "readonly": {
      const norm = normalizeRawType(field.rawType);
      return (
        norm === "Dictionary" ||
        norm.startsWith("Dictionary[") ||
        norm === "Array"
      );
    }
    default:
      return false;
  }
}

export interface BatchResetTargetCell {
  rowResPath: string;
  field: GdFieldDef;
  parentSubField?: GdFieldDef;
  parentArrayField?: GdFieldDef;
  arrayIndex?: number;
  parentDictField?: GdFieldDef;
  dictEnumKey?: number;
  dictEntryIndex?: number;
}

function collectTopLevelTargetKeys(
  targets: readonly BatchResetTargetCell[]
): Set<string> {
  const keys = new Set<string>();
  for (const t of targets) {
    if (!t.parentSubField && !t.parentArrayField && !t.parentDictField) {
      keys.add(`${t.rowResPath}::${t.field.name}`);
    }
  }
  return keys;
}

function isSubsumedByParentTarget(
  target: BatchResetTargetCell,
  topLevelKeys: ReadonlySet<string>
): boolean {
  const parentName =
    target.parentSubField?.name ??
    target.parentArrayField?.name ??
    target.parentDictField?.name;
  if (!parentName) return false;
  return topLevelKeys.has(`${target.rowResPath}::${parentName}`);
}

export interface BatchResetResult {
  updates: BatchPasteRowUpdate[];
  resetCount: number;
  skippedCount: number;
  alreadyDefaultCount: number;
}

/**
 * Resets target cells by removing their explicit override keys from `.tres`
 * (`doc.resource.properties` or flattened `sub.properties`) so they fall back
 * to the `.gd` script's `@export` default value (matching Godot's native reset).
 *
 * - Cells that already omit the key (`value === undefined`) are skipped without
 *   producing unnecessary updates or undo entries.
 * - Removing a property that referenced any `SubResource(...)` runs
 *   `gcAndTopoSortSubResources` to drop orphaned `[sub_resource]` blocks.
 * - Groups multiple removals within the same `.tres` file into a single cloned
 *   `TresDocument` for atomic `Ctrl+Z` / `Ctrl+Y` undo/redo.
 */
export function executeBatchReset(
  docsByResPath: Map<string, TresDocument>,
  targets: BatchResetTargetCell[],
  index?: GdProjectIndex | null
): BatchResetResult {
  const workingDrafts = new Map<string, TresDocument>();
  const dirtyFieldsByRow = new Map<string, Set<string>>();
  const rowsNeedingSubGc = new Set<string>();
  const topLevelKeys = collectTopLevelTargetKeys(targets);
  let resetCount = 0;
  let skippedCount = 0;
  let alreadyDefaultCount = 0;

  for (const target of targets) {
    if (isSubsumedByParentTarget(target, topLevelKeys)) {
      continue;
    }

    const baseDoc = docsByResPath.get(target.rowResPath);
    if (!baseDoc) continue;

    if (!isResettableField(target.field)) {
      skippedCount++;
      continue;
    }

    const existingDraft = workingDrafts.get(target.rowResPath);
    const probeDoc = existingDraft ?? baseDoc;

    // Flattened Array[T] element slot: non-shifting reset to script/type default (never removes index)
    if (target.parentArrayField && target.arrayIndex !== undefined) {
      const idxPos = target.arrayIndex;
      const curItems = getEffectiveArrayItems(probeDoc, target.parentArrayField);
      if (idxPos < 0 || idxPos >= curItems.length) {
        alreadyDefaultCount++;
        continue;
      }
      const targetDefault = getArrayElementScriptDefaultAt(
        target.parentArrayField,
        idxPos,
        index
      );
      if (
        tresValuesDeepEqual(
          curItems[idxPos],
          probeDoc,
          targetDefault,
          probeDoc,
          index
        )
      ) {
        alreadyDefaultCount++;
        continue;
      }

      const draft = existingDraft ?? cloneTresDocument(baseDoc);
      if (!existingDraft) {
        workingDrafts.set(target.rowResPath, draft);
      }
      const nextItems = getEffectiveArrayItems(draft, target.parentArrayField).map(
        (it) => structuredClone(it)
      );
      nextItems[idxPos] = targetDefault;
      const typedVal = index
        ? buildTypedArrayValue(draft, target.parentArrayField, nextItems, index)
        : ({
            kind: "typed_array",
            elementType: {
              kind: "builtin",
              name:
                target.parentArrayField.elementKind === "enum"
                  ? "int"
                  : target.parentArrayField.elementRawType || "Variant",
            },
            items: nextItems,
          } as TresValue);
      setPropertyInList(
        draft.resource.properties,
        target.parentArrayField.name,
        typedVal
      );

      resetCount++;
      let dirtySet = dirtyFieldsByRow.get(target.rowResPath);
      if (!dirtySet) {
        dirtySet = new Set<string>();
        dirtyFieldsByRow.set(target.rowResPath, dirtySet);
      }
      dirtySet.add(target.parentArrayField.name);
      continue;
    }

    // Flattened Dictionary[Enum, Simple] key cell: restore script-declared key default or delete key
    if (target.parentDictField && target.dictEnumKey !== undefined) {
      const enumKey = target.dictEnumKey;
      const scriptDefVal = getFlattenedDictScriptDefaultEntryValue(
        target.parentDictField,
        enumKey
      );
      const hasCur = hasFlattenedDictKey(
        probeDoc,
        target.parentDictField,
        enumKey
      );
      const curVal = getFlattenedDictEntryValue(
        probeDoc,
        target.parentDictField,
        enumKey
      );

      if (scriptDefVal === undefined) {
        if (!hasCur) {
          alreadyDefaultCount++;
          continue;
        }
        const draft = existingDraft ?? cloneTresDocument(baseDoc);
        if (!existingDraft) workingDrafts.set(target.rowResPath, draft);
        deleteFlattenedDictEntry(draft, target.parentDictField, enumKey, index);
      } else {
        if (
          hasCur &&
          tresValuesDeepEqual(curVal, probeDoc, scriptDefVal, probeDoc, index)
        ) {
          alreadyDefaultCount++;
          continue;
        }
        const draft = existingDraft ?? cloneTresDocument(baseDoc);
        if (!existingDraft) workingDrafts.set(target.rowResPath, draft);
        setFlattenedDictEntry(
          draft,
          target.parentDictField,
          enumKey,
          structuredClone(scriptDefVal),
          index
        );
      }

      resetCount++;
      let dirtySet = dirtyFieldsByRow.get(target.rowResPath);
      if (!dirtySet) {
        dirtySet = new Set<string>();
        dirtyFieldsByRow.set(target.rowResPath, dirtySet);
      }
      dirtySet.add(target.parentDictField.name);
      continue;
    }

    // Flattened Mode B (entry-by-entry) Dictionary slot has no fixed positional script default
    if (target.parentDictField && target.dictEntryIndex !== undefined) {
      skippedCount++;
      continue;
    }

    // Check key existence before cloning so untouched docs produce no updates/undo.
    let existingProp: TresProperty | undefined;
    if (target.parentSubField) {
      const parentProp = probeDoc.resource.properties.find(
        (p) => p.key === target.parentSubField!.name
      );
      const subId =
        parentProp?.value.kind === "sub_resource"
          ? parentProp.value.id
          : undefined;
      const sub = subId
        ? probeDoc.subResources.find((s) => s.id === subId)
        : undefined;
      existingProp = sub?.properties.find((p) => p.key === target.field.name);
    } else {
      existingProp = probeDoc.resource.properties.find(
        (p) => p.key === target.field.name
      );
    }

    if (!existingProp) {
      alreadyDefaultCount++;
      continue;
    }

    const draft = existingDraft ?? cloneTresDocument(baseDoc);
    if (!existingDraft) {
      workingDrafts.set(target.rowResPath, draft);
    }

    let removedProp: TresProperty | undefined;
    let dirtyFieldName: string;

    if (target.parentSubField) {
      const parentName = target.parentSubField.name;
      const parentProp = draft.resource.properties.find(
        (p) => p.key === parentName
      );
      const subId =
        parentProp?.value.kind === "sub_resource"
          ? parentProp.value.id
          : undefined;
      const sub = subId
        ? draft.subResources.find((s) => s.id === subId)
        : undefined;
      if (!sub) {
        alreadyDefaultCount++;
        continue;
      }
      removedProp = sub.properties.find((p) => p.key === target.field.name);
      if (!removedProp) {
        alreadyDefaultCount++;
        continue;
      }
      deletePropertyInList(sub.properties, target.field.name);
      dirtyFieldName = parentName;
    } else {
      removedProp = draft.resource.properties.find(
        (p) => p.key === target.field.name
      );
      if (!removedProp) {
        alreadyDefaultCount++;
        continue;
      }
      deletePropertyInList(draft.resource.properties, target.field.name);
      dirtyFieldName = target.field.name;
    }

    const removedRefs = new Set<string>();
    collectSubResourceRefsInValue(removedProp.value, removedRefs);
    if (removedRefs.size > 0) {
      rowsNeedingSubGc.add(target.rowResPath);
    }

    resetCount++;

    let dirtySet = dirtyFieldsByRow.get(target.rowResPath);
    if (!dirtySet) {
      dirtySet = new Set<string>();
      dirtyFieldsByRow.set(target.rowResPath, dirtySet);
    }
    dirtySet.add(dirtyFieldName);
  }

  for (const rowResPath of rowsNeedingSubGc) {
    const draft = workingDrafts.get(rowResPath);
    if (draft) {
      draft.subResources = gcAndTopoSortSubResources(draft);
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
    resetCount,
    skippedCount,
    alreadyDefaultCount,
  };
}

/**
 * Returns whether a field supports safe `Delete` / `Ctrl+X` clearing or resetting
 * without risking invalid `.tres` output.
 */
export function isClearableField(field: GdFieldDef): boolean {
  if (isResettableField(field)) return true;
  if (field.name === "script" || field.name.startsWith("metadata/")) {
    return false;
  }
  if (field.kind === "readonly") {
    const norm = normalizeRawType(field.rawType);
    return CLEARABLE_READONLY_VALUE_TYPES.has(norm);
  }
  return false;
}

type FieldClearRule =
  | { mode: "empty_string"; targetValue: TresValue }
  | { mode: "null"; targetValue: TresValue }
  | { mode: "empty_dict"; targetValue: TresValue }
  | { mode: "reset_default" };

function resolveFieldClearRule(field: GdFieldDef): FieldClearRule {
  if (field.kind === "String" || field.kind === "file") {
    return { mode: "empty_string", targetValue: { kind: "string", value: "" } };
  }
  if (field.kind === "StringName") {
    return {
      mode: "empty_string",
      targetValue: { kind: "string_name", value: "" },
    };
  }
  if (field.kind === "readonly" && normalizeRawType(field.rawType) === "NodePath") {
    return {
      mode: "empty_string",
      targetValue: { kind: "raw", text: 'NodePath("")' },
    };
  }
  if (field.kind === "ext_resource" || field.kind === "sub_resource") {
    return { mode: "null", targetValue: { kind: "null" } };
  }
  if (field.kind === "dictionary") {
    return { mode: "empty_dict", targetValue: { kind: "dict", entries: [] } };
  }
  return { mode: "reset_default" };
}

export interface BatchClearResult {
  updates: BatchPasteRowUpdate[];
  clearedCount: number;
  skippedCount: number;
  alreadyClearedCount: number;
}

/**
 * Executes type-safe `Delete` / `Ctrl+X` clearing across one or more target cells:
 * - `String` / `StringName` / `@export_file` / `NodePath`: clears to `""` / `&""` / `NodePath("")`
 *   (writes the empty value explicitly if the script declares a non-empty default; removes key if default is already empty).
 * - `ext_resource` & nullable `sub_resource`: clears to `null` (removing key when default is null,
 *   or writing explicit `null` when default is non-null) and GCs orphaned `[sub_resource]` blocks.
 * - All other primitives & composite types (`int`, `float`, `bool`, `enum`, `flags`, `Vector2/3`,
 *   `Color`, `Array`, `Dictionary`, etc.): resets to script-declared default (or safe type zero value)
 *   by removing the override key.
 * - Groups multiple edits to the same `.tres` into one cloned `TresDocument` for atomic Undo/Redo.
 */
export function executeBatchClear(
  docsByResPath: Map<string, TresDocument>,
  targets: BatchResetTargetCell[],
  index?: GdProjectIndex | null
): BatchClearResult {
  const workingDrafts = new Map<string, TresDocument>();
  const dirtyFieldsByRow = new Map<string, Set<string>>();
  const rowsNeedingSubGc = new Set<string>();
  const topLevelKeys = collectTopLevelTargetKeys(targets);
  let clearedCount = 0;
  let skippedCount = 0;
  let alreadyClearedCount = 0;

  // Process flattened Array[T] and Mode B Dictionary entry child targets per (rowResPath, field)
  // from highest index to lowest index so multi-slot pops/deletions never shift lower target indices.
  const orderedTargets: BatchResetTargetCell[] = [];
  const arrayTargetsByGroup = new Map<string, BatchResetTargetCell[]>();
  const arrayGroupOrder: string[] = [];
  const dictEntryTargetsByGroup = new Map<string, BatchResetTargetCell[]>();
  const dictEntryGroupOrder: string[] = [];
  for (const t of targets) {
    if (t.parentArrayField && t.arrayIndex !== undefined) {
      const gk = `${t.rowResPath}::${t.parentArrayField.name}`;
      let list = arrayTargetsByGroup.get(gk);
      if (!list) {
        list = [];
        arrayTargetsByGroup.set(gk, list);
        arrayGroupOrder.push(gk);
      }
      list.push(t);
    } else if (t.parentDictField && t.dictEntryIndex !== undefined) {
      const gk = `${t.rowResPath}::${t.parentDictField.name}`;
      let list = dictEntryTargetsByGroup.get(gk);
      if (!list) {
        list = [];
        dictEntryTargetsByGroup.set(gk, list);
        dictEntryGroupOrder.push(gk);
      }
      list.push(t);
    } else {
      orderedTargets.push(t);
    }
  }
  for (const gk of arrayGroupOrder) {
    const list = arrayTargetsByGroup.get(gk)!;
    list.sort((a, b) => (b.arrayIndex ?? 0) - (a.arrayIndex ?? 0));
    for (const t of list) orderedTargets.push(t);
  }
  for (const gk of dictEntryGroupOrder) {
    const list = dictEntryTargetsByGroup.get(gk)!;
    // Deduplicate same slot index within the same (row, dict)
    const seenIdx = new Set<number>();
    const uniqueList = list.filter((t) => {
      const idx = t.dictEntryIndex!;
      if (seenIdx.has(idx)) return false;
      seenIdx.add(idx);
      return true;
    });
    uniqueList.sort((a, b) => (b.dictEntryIndex ?? 0) - (a.dictEntryIndex ?? 0));
    for (const t of uniqueList) orderedTargets.push(t);
  }

  for (const target of orderedTargets) {
    if (isSubsumedByParentTarget(target, topLevelKeys)) {
      continue;
    }

    const baseDoc = docsByResPath.get(target.rowResPath);
    if (!baseDoc) continue;

    if (!isClearableField(target.field)) {
      skippedCount++;
      continue;
    }

    const existingDraft = workingDrafts.get(target.rowResPath);
    const probeDoc = existingDraft ?? baseDoc;

    // Flattened Array[T] element slot:
    // - Trailing slot (idxPos === curItems.length - 1): pop from tail (shortens array -> blankVirtual)
    // - Middle slot (idxPos < curItems.length - 1): non-shifting reset to type T default
    if (target.parentArrayField && target.arrayIndex !== undefined) {
      const idxPos = target.arrayIndex;
      const curItems = getEffectiveArrayItems(probeDoc, target.parentArrayField);
      if (idxPos < 0 || idxPos >= curItems.length) {
        alreadyClearedCount++;
        continue;
      }

      const isTailSlot = idxPos === curItems.length - 1;
      if (isTailSlot) {
        const draft = existingDraft ?? cloneTresDocument(baseDoc);
        if (!existingDraft) {
          workingDrafts.set(target.rowResPath, draft);
        }
        const nextItems = getEffectiveArrayItems(draft, target.parentArrayField).map(
          (it) => structuredClone(it)
        );
        nextItems.pop();
        const typedVal = index
          ? buildTypedArrayValue(draft, target.parentArrayField, nextItems, index)
          : ({
              kind: "typed_array",
              elementType: {
                kind: "builtin",
                name:
                  target.parentArrayField.elementKind === "enum"
                    ? "int"
                    : target.parentArrayField.elementRawType || "Variant",
              },
              items: nextItems,
            } as TresValue);
        setPropertyInList(
          draft.resource.properties,
          target.parentArrayField.name,
          typedVal
        );

        clearedCount++;
        let dirtySet = dirtyFieldsByRow.get(target.rowResPath);
        if (!dirtySet) {
          dirtySet = new Set<string>();
          dirtyFieldsByRow.set(target.rowResPath, dirtySet);
        }
        dirtySet.add(target.parentArrayField.name);
        continue;
      }

      const typeDefault = getArrayElementDefaultValue(
        target.parentArrayField,
        index
      );
      if (
        tresValuesDeepEqual(
          curItems[idxPos],
          probeDoc,
          typeDefault,
          probeDoc,
          index
        )
      ) {
        alreadyClearedCount++;
        continue;
      }

      const draft = existingDraft ?? cloneTresDocument(baseDoc);
      if (!existingDraft) {
        workingDrafts.set(target.rowResPath, draft);
      }
      const nextItems = getEffectiveArrayItems(draft, target.parentArrayField).map(
        (it) => structuredClone(it)
      );
      nextItems[idxPos] = typeDefault;
      const typedVal = index
        ? buildTypedArrayValue(draft, target.parentArrayField, nextItems, index)
        : ({
            kind: "typed_array",
            elementType: {
              kind: "builtin",
              name:
                target.parentArrayField.elementKind === "enum"
                  ? "int"
                  : target.parentArrayField.elementRawType || "Variant",
            },
            items: nextItems,
          } as TresValue);
      setPropertyInList(
        draft.resource.properties,
        target.parentArrayField.name,
        typedVal
      );

      clearedCount++;
      let dirtySet = dirtyFieldsByRow.get(target.rowResPath);
      if (!dirtySet) {
        dirtySet = new Set<string>();
        dirtyFieldsByRow.set(target.rowResPath, dirtySet);
      }
      dirtySet.add(target.parentArrayField.name);
      continue;
    }

    // Flattened Dictionary[Enum, Simple] key slot: Delete / Ctrl+X directly REMOVES the key
    if (target.parentDictField && target.dictEnumKey !== undefined) {
      const enumKey = target.dictEnumKey;
      if (!hasFlattenedDictKey(probeDoc, target.parentDictField, enumKey)) {
        alreadyClearedCount++;
        continue;
      }

      const draft = existingDraft ?? cloneTresDocument(baseDoc);
      if (!existingDraft) {
        workingDrafts.set(target.rowResPath, draft);
      }
      const removed = deleteFlattenedDictEntry(
        draft,
        target.parentDictField,
        enumKey,
        index
      );
      if (!removed) {
        alreadyClearedCount++;
        continue;
      }

      clearedCount++;
      let dirtySet = dirtyFieldsByRow.get(target.rowResPath);
      if (!dirtySet) {
        dirtySet = new Set<string>();
        dirtyFieldsByRow.set(target.rowResPath, dirtySet);
      }
      dirtySet.add(target.parentDictField.name);
      continue;
    }

    // Flattened Mode B (entry-by-entry) Dictionary slot: Delete / Ctrl+X directly deletes the entry + GCs SubResources
    if (target.parentDictField && target.dictEntryIndex !== undefined) {
      const entryIdx = target.dictEntryIndex;
      const curEntries = getEffectiveDictEntries(
        probeDoc,
        target.parentDictField
      );
      if (entryIdx < 0 || entryIdx >= curEntries.length) {
        alreadyClearedCount++;
        continue;
      }

      const draft = existingDraft ?? cloneTresDocument(baseDoc);
      if (!existingDraft) {
        workingDrafts.set(target.rowResPath, draft);
      }
      const removed = deleteFlattenedDictEntryAtIndex(
        draft,
        target.parentDictField,
        entryIdx,
        index
      );
      if (!removed) {
        alreadyClearedCount++;
        continue;
      }

      clearedCount++;
      let dirtySet = dirtyFieldsByRow.get(target.rowResPath);
      if (!dirtySet) {
        dirtySet = new Set<string>();
        dirtyFieldsByRow.set(target.rowResPath, dirtySet);
      }
      dirtySet.add(target.parentDictField.name);
      continue;
    }

    // Locate target property container (root [resource] or flattened [sub_resource])
    let existingProp: TresProperty | undefined;
    let probeSubFound = true;
    if (target.parentSubField) {
      const parentProp = probeDoc.resource.properties.find(
        (p) => p.key === target.parentSubField!.name
      );
      const subId =
        parentProp?.value.kind === "sub_resource"
          ? parentProp.value.id
          : undefined;
      const sub = subId
        ? probeDoc.subResources.find((s) => s.id === subId)
        : undefined;
      if (!sub) {
        probeSubFound = false;
      } else {
        existingProp = sub.properties.find((p) => p.key === target.field.name);
      }
    } else {
      existingProp = probeDoc.resource.properties.find(
        (p) => p.key === target.field.name
      );
    }

    if (!probeSubFound) {
      alreadyClearedCount++;
      continue;
    }

    const rule = resolveFieldClearRule(target.field);
    const scriptDefault = getImplicitFieldFallback(target.field, index);

    // Determine whether an actual mutation is needed before cloning
    let action: "skip" | "delete" | "set" = "skip";
    let valueToSet: TresValue | undefined;

    if (
      rule.mode === "empty_string" ||
      rule.mode === "null" ||
      rule.mode === "empty_dict"
    ) {
      const currentEffective = existingProp?.value ?? scriptDefault;
      if (
        tresValuesDeepEqual(
          currentEffective,
          probeDoc,
          rule.targetValue,
          probeDoc,
          index
        )
      ) {
        action = "skip";
      } else {
        const defaultEqualsTarget =
          rule.mode === "null"
            ? !scriptDefault || scriptDefault.kind === "null"
            : scriptDefault !== undefined &&
              tresValuesDeepEqual(
                scriptDefault,
                probeDoc,
                rule.targetValue,
                probeDoc,
                index
              );
        if (defaultEqualsTarget) {
          action = existingProp ? "delete" : "skip";
        } else {
          action = "set";
          valueToSet = rule.targetValue;
        }
      }
    } else {
      // reset_default
      if (!existingProp) {
        action = "skip";
      } else if (
        scriptDefault !== undefined &&
        tresValuesDeepEqual(
          existingProp.value,
          probeDoc,
          scriptDefault,
          probeDoc,
          index
        )
      ) {
        action = "skip";
      } else {
        action = "delete";
      }
    }

    if (action === "skip") {
      alreadyClearedCount++;
      continue;
    }

    const draft = existingDraft ?? cloneTresDocument(baseDoc);
    if (!existingDraft) {
      workingDrafts.set(target.rowResPath, draft);
    }

    let targetProps: TresProperty[];
    let dirtyFieldName: string;

    if (target.parentSubField) {
      const parentName = target.parentSubField.name;
      const parentProp = draft.resource.properties.find(
        (p) => p.key === parentName
      );
      const subId =
        parentProp?.value.kind === "sub_resource"
          ? parentProp.value.id
          : undefined;
      const sub = subId
        ? draft.subResources.find((s) => s.id === subId)
        : undefined;
      if (!sub) {
        alreadyClearedCount++;
        continue;
      }
      targetProps = sub.properties;
      dirtyFieldName = parentName;
    } else {
      targetProps = draft.resource.properties;
      dirtyFieldName = target.field.name;
    }

    const prevProp = targetProps.find((p) => p.key === target.field.name);
    if (prevProp) {
      const removedRefs = new Set<string>();
      collectSubResourceRefsInValue(prevProp.value, removedRefs);
      if (removedRefs.size > 0) {
        rowsNeedingSubGc.add(target.rowResPath);
      }
    }

    if (action === "delete") {
      deletePropertyInList(targetProps, target.field.name);
    } else if (action === "set" && valueToSet) {
      const finalVal =
        rule.mode === "empty_dict"
          ? buildTypedDictValue(draft, target.field, [], index)
          : valueToSet;
      setPropertyInList(targetProps, target.field.name, finalVal);
    }

    clearedCount++;

    let dirtySet = dirtyFieldsByRow.get(target.rowResPath);
    if (!dirtySet) {
      dirtySet = new Set<string>();
      dirtyFieldsByRow.set(target.rowResPath, dirtySet);
    }
    dirtySet.add(dirtyFieldName);
  }

  for (const rowResPath of rowsNeedingSubGc) {
    const draft = workingDrafts.get(rowResPath);
    if (draft) {
      draft.subResources = gcAndTopoSortSubResources(draft);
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
    clearedCount,
    skippedCount,
    alreadyClearedCount,
  };
}
