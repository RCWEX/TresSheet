import { isFlattenableSimpleArrayField } from "../godot/flattenedArrayOps";
import { getTwoFieldSubResourceSpec } from "../godot/subResourceOps";
import { isFlattenableDictField } from "../godot/typedDictOps";
import { GdFieldDef, GdProjectIndex } from "../godot/types";

/**
 * Returns true if a top-level field supports inline column/row flattening in DataGrid:
 * - Single `SubResource` (non-2-field inline struct whose class defines at least 1 exported field)
 * - Simple strongly-typed `Array[T]` (`isFlattenableSimpleArrayField`)
 * - Strongly-typed `Dictionary[K, V]` (`isFlattenableDictField`)
 */
export function isFieldFlattenable(
  field: GdFieldDef,
  index: GdProjectIndex
): boolean {
  if (field.kind === "sub_resource") {
    return (
      Boolean(field.resourceType) &&
      getTwoFieldSubResourceSpec(field, index) === null &&
      (index.classes[field.resourceType!]?.allFields.length ?? 0) > 0
    );
  }
  return isFlattenableSimpleArrayField(field) || isFlattenableDictField(field);
}

/**
 * Filters a persisted per-sheet `flattenedFields` map against the latest parsed `.gd` fields.
 * Unknown/deleted fields, non-true entries, and fields whose type changed to a non-flattenable
 * kind are silently ignored without mutating or throwing.
 */
export function filterValidFlattenedFields(
  savedMap: Record<string, boolean> | undefined,
  availableFields: readonly GdFieldDef[],
  index: GdProjectIndex
): Record<string, boolean> {
  if (!savedMap || typeof savedMap !== "object") return {};

  const fieldByName = new Map<string, GdFieldDef>();
  for (const field of availableFields) {
    fieldByName.set(field.name, field);
  }

  const valid: Record<string, boolean> = {};
  for (const [fieldName, enabled] of Object.entries(savedMap)) {
    if (enabled !== true) continue;
    const field = fieldByName.get(fieldName);
    if (!field) continue;
    if (!isFieldFlattenable(field, index)) continue;
    valid[fieldName] = true;
  }
  return valid;
}

/**
 * Normalizes a persisted `flattenedFieldsBySheet` JSON object on startup load,
 * keeping only valid `{ [sheetId]: { [fieldName]: true } }` entries.
 */
export function sanitizeFlattenedFieldsBySheet(
  raw: unknown
): Record<string, Record<string, boolean>> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};

  const sanitized: Record<string, Record<string, boolean>> = {};
  for (const [sheetId, sheetVal] of Object.entries(
    raw as Record<string, unknown>
  )) {
    if (!sheetId || !sheetVal || typeof sheetVal !== "object" || Array.isArray(sheetVal)) {
      continue;
    }
    const cleanFields: Record<string, boolean> = {};
    for (const [fieldName, enabled] of Object.entries(
      sheetVal as Record<string, unknown>
    )) {
      if (fieldName && enabled === true) {
        cleanFields[fieldName] = true;
      }
    }
    if (Object.keys(cleanFields).length > 0) {
      sanitized[sheetId] = cleanFields;
    }
  }
  return sanitized;
}

/**
 * Immutably updates a single field's flattened switch for `sheetId`.
 * Collapsing (`flattened === false`) deletes the field key and prunes empty sheet objects.
 */
export function setSheetFlattenedField(
  prevBySheet: Record<string, Record<string, boolean>> | undefined,
  sheetId: string,
  fieldName: string,
  flattened: boolean
): Record<string, Record<string, boolean>> {
  const base = prevBySheet ?? {};
  const prevSheet = base[sheetId];

  if (flattened) {
    if (prevSheet?.[fieldName] === true) return base;
    return {
      ...base,
      [sheetId]: {
        ...(prevSheet ?? {}),
        [fieldName]: true,
      },
    };
  }

  if (!prevSheet || !(fieldName in prevSheet)) return base;
  const nextSheet = { ...prevSheet };
  delete nextSheet[fieldName];

  const nextBySheet = { ...base };
  if (Object.keys(nextSheet).length > 0) {
    nextBySheet[sheetId] = nextSheet;
  } else {
    delete nextBySheet[sheetId];
  }
  return nextBySheet;
}

/**
 * Removes all persisted flattened field states associated with a deleted `sheetId`.
 */
export function removeSheetFlattenedFields(
  prevBySheet: Record<string, Record<string, boolean>> | undefined,
  sheetId: string
): Record<string, Record<string, boolean>> {
  const base = prevBySheet ?? {};
  if (!(sheetId in base)) return base;
  const next = { ...base };
  delete next[sheetId];
  return next;
}
