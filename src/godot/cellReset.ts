import { BatchPasteRowUpdate } from "./cellClipboard";
import { cloneTresDocument, deletePropertyInList } from "./subResourceOps";
import {
  collectSubResourceRefsInValue,
  gcAndTopoSortSubResources,
} from "./tresSerializer";
import {
  GdFieldDef,
  GdProjectIndex,
  TresDocument,
  TresProperty,
} from "./types";

function normalizeRawType(rawType: string): string {
  return rawType.replace(/\s+/g, "").trim();
}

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
  _index?: GdProjectIndex
): BatchResetResult {
  const workingDrafts = new Map<string, TresDocument>();
  const dirtyFieldsByRow = new Map<string, Set<string>>();
  const rowsNeedingSubGc = new Set<string>();
  let resetCount = 0;
  let skippedCount = 0;
  let alreadyDefaultCount = 0;

  for (const target of targets) {
    const baseDoc = docsByResPath.get(target.rowResPath);
    if (!baseDoc) continue;

    if (!isResettableField(target.field)) {
      skippedCount++;
      continue;
    }

    const existingDraft = workingDrafts.get(target.rowResPath);
    const probeDoc = existingDraft ?? baseDoc;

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
