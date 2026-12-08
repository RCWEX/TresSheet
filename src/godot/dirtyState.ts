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

function numsEqual(a: number, b: number): boolean {
  const na = Object.is(a, -0) ? 0 : a;
  const nb = Object.is(b, -0) ? 0 : b;
  if (Number.isNaN(na) && Number.isNaN(nb)) return true;
  return Math.abs(na - nb) <= 1e-9;
}

function isNullishValue(val: TresValue | undefined): boolean {
  return val === undefined || val.kind === "null";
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
      return { kind: "color", r: 1, g: 1, b: 1, a: 1 };
    case "ext_resource":
    case "sub_resource":
      return { kind: "null" };
    case "array":
      return { kind: "array", items: [] };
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
    case "dict": {
      if (b.kind !== "dict") return false;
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
    case "raw":
      return b.kind === "raw" && a.text.trim() === b.text.trim();
    default:
      return false;
  }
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
