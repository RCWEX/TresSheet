import {
  GdClassDef,
  GdFieldDef,
  GdFieldKind,
  GdProjectIndex,
  TresDocument,
  TresExtResource,
  TresProperty,
  TresSubResource,
  TresTypedElement,
  TresValue,
} from "./types";
import {
  generateUniqueExtResourceId,
  generateUniqueSubResourceId,
} from "./uidHelper";

export function cloneTresDocument(doc: TresDocument): TresDocument {
  return structuredClone(doc);
}

/**
 * Ensures an `[ext_resource]` entry exists for `resPath` and returns its `id`.
 */
export function ensureExtResource(
  doc: TresDocument,
  resPath: string,
  resourceType: string,
  index?: GdProjectIndex
): string {
  const existing = doc.extResources.find((e) => e.path === resPath);
  if (existing) {
    // Fill missing uid if now available in index
    if (!existing.uid && index?.uidsByPath[resPath]) {
      existing.uid = index.uidsByPath[resPath];
    }
    return existing.id;
  }

  const existingIds = new Set(doc.extResources.map((e) => e.id));
  const id = generateUniqueExtResourceId(existingIds);
  const uid = index?.uidsByPath[resPath];
  const entry: TresExtResource = {
    type: resourceType,
    uid,
    path: resPath,
    id,
  };
  doc.extResources.push(entry);
  return id;
}

/**
 * Infers the Godot `ext_resource` type string from a `res://` file path and optional hint.
 */
export function inferExtResourceType(
  resPath: string,
  hintType?: string
): string {
  const lower = resPath.toLowerCase();
  if (lower.endsWith(".gd")) return "Script";
  if (lower.endsWith(".tscn") || lower.endsWith(".scn")) return "PackedScene";
  if (
    lower.endsWith(".png") ||
    lower.endsWith(".svg") ||
    lower.endsWith(".webp") ||
    lower.endsWith(".jpg") ||
    lower.endsWith(".jpeg")
  ) {
    return "Texture2D";
  }
  if (lower.endsWith(".wav") || lower.endsWith(".ogg") || lower.endsWith(".mp3")) {
    return "AudioStream";
  }
  if (lower.endsWith(".gdshader") || lower.endsWith(".shader")) return "Shader";
  if (lower.endsWith(".ttf") || lower.endsWith(".otf")) return "FontFile";
  return hintType || "Resource";
}

/**
 * Resolves the GDScript class name for a `[sub_resource]` block via its `script` property
 * or `metadata/_custom_type_script`.
 */
export function resolveSubResourceClass(
  doc: TresDocument,
  sub: TresSubResource,
  index: GdProjectIndex
): GdClassDef | undefined {
  const scriptProp = sub.properties.find((p) => p.key === "script");
  if (scriptProp && scriptProp.value.kind === "ext_resource") {
    const extId = scriptProp.value.id;
    const ext = doc.extResources.find((e) => e.id === extId);
    if (ext) {
      if (index.classesByPath[ext.path]) return index.classesByPath[ext.path];
      if (ext.uid && index.classesByUid[ext.uid]) return index.classesByUid[ext.uid];
    }
  }
  const metaProp = sub.properties.find(
    (p) => p.key === "metadata/_custom_type_script"
  );
  if (metaProp && metaProp.value.kind === "string") {
    if (index.classesByUid[metaProp.value.value]) {
      return index.classesByUid[metaProp.value.value];
    }
  }
  return undefined;
}

/**
 * Resolves the root `[resource]` GDScript class definition.
 */
export function resolveRootResourceClass(
  doc: TresDocument,
  index: GdProjectIndex
): GdClassDef | undefined {
  if (doc.header.scriptClass && index.classes[doc.header.scriptClass]) {
    return index.classes[doc.header.scriptClass];
  }
  const scriptProp = doc.resource.properties.find((p) => p.key === "script");
  if (scriptProp && scriptProp.value.kind === "ext_resource") {
    const extId = scriptProp.value.id;
    const ext = doc.extResources.find((e) => e.id === extId);
    if (ext) {
      if (index.classesByPath[ext.path]) return index.classesByPath[ext.path];
      if (ext.uid && index.classesByUid[ext.uid]) return index.classesByUid[ext.uid];
    }
  }
  return undefined;
}

/**
 * Sets or updates a property in a property list, inserting before `metadata/*` keys
 * to maintain clean Godot 4 property ordering.
 */
export function setPropertyInList(
  props: TresProperty[],
  key: string,
  value: TresValue
): void {
  const existing = props.find((p) => p.key === key);
  if (existing) {
    existing.value = value;
    existing.modified = true;
    delete existing.rawValue;
    return;
  }
  const newProp: TresProperty = { key, value, modified: true };
  const metaIdx = props.findIndex((p) => p.key.startsWith("metadata/"));
  if (metaIdx !== -1) {
    props.splice(metaIdx, 0, newProp);
  } else {
    props.push(newProp);
  }
}

export function deletePropertyInList(props: TresProperty[], key: string): void {
  const idx = props.findIndex((p) => p.key === key);
  if (idx !== -1) props.splice(idx, 1);
}

/**
 * Creates a new inline `[sub_resource]` for the given GDScript class,
 * ensures its script `[ext_resource]` exists, attaches `metadata/_custom_type_script`,
 * and appends it to `doc.subResources`.
 */
export function createSubResourceForClass(
  doc: TresDocument,
  className: string,
  index: GdProjectIndex
): TresSubResource {
  const cls = index.classes[className];
  const existingIds = new Set(doc.subResources.map((s) => s.id));
  const id = generateUniqueSubResourceId("Resource", existingIds);

  const props: TresProperty[] = [];
  if (cls) {
    const extId = ensureExtResource(doc, cls.resPath, "Script", index);
    props.push({
      key: "script",
      value: { kind: "ext_resource", id: extId },
      modified: true,
    });
    const uid = cls.uid ?? index.uidsByPath[cls.resPath];
    if (uid) {
      props.push({
        key: "metadata/_custom_type_script",
        value: { kind: "string", value: uid },
        modified: true,
      });
    }
  }

  const sub: TresSubResource = {
    type: "Resource",
    id,
    properties: props,
  };
  doc.subResources.push(sub);
  return sub;
}

/**
 * Resolves a Godot 4 typed collection element (`Array[T]` or `Dictionary[K, V]`)
 * into a `TresTypedElement`, ensuring custom Resource script `[ext_resource]` registration.
 */
export function resolveTypedElement(
  doc: TresDocument,
  kind: GdFieldKind | undefined,
  rawType: string | undefined,
  resourceType: string | undefined,
  index?: GdProjectIndex | null
): TresTypedElement {
  if (kind === "sub_resource" && resourceType) {
    const baseCls = index?.classes[resourceType];
    if (baseCls && index) {
      const baseExtId = ensureExtResource(doc, baseCls.resPath, "Script", index);
      return { kind: "ext_resource", id: baseExtId };
    }
    return { kind: "builtin", name: resourceType };
  }

  if (kind === "ext_resource" && resourceType) {
    return { kind: "builtin", name: resourceType };
  }

  if (kind === "enum" || kind === "flags" || kind === "int") {
    return { kind: "builtin", name: "int" };
  }

  if (kind === "file") {
    return { kind: "builtin", name: "String" };
  }

  if (rawType && rawType.trim()) {
    return { kind: "builtin", name: rawType.trim() };
  }

  return { kind: "builtin", name: "Variant" };
}

/**
 * Wraps an array of `TresValue` items into the proper Godot 4 typed array
 * (`Array[ExtResource("baseId")]([...])`, `Array[int]([...])`, etc.) based on `GdFieldDef`.
 */
export function buildTypedArrayValue(
  doc: TresDocument,
  field: GdFieldDef,
  items: TresValue[],
  index: GdProjectIndex
): TresValue {
  if (!field.elementKind && !field.elementRawType) {
    return { kind: "array", items };
  }
  const elementType = resolveTypedElement(
    doc,
    field.elementKind,
    field.elementRawType,
    field.resourceType,
    index
  );
  return {
    kind: "typed_array",
    elementType,
    items,
  };
}

/**
 * Wraps dictionary entries into a Godot 4.4+ strongly-typed dictionary
 * (`Dictionary[KType, VType]({...})`), registering custom Resource scripts as `ext_resource`s.
 */
export function buildTypedDictValue(
  doc: TresDocument,
  field: GdFieldDef,
  entries: { key: TresValue; value: TresValue }[],
  index?: GdProjectIndex | null
): TresValue {
  if (!field.keyKind && !field.keyRawType && !field.valueKind && !field.valueRawType) {
    return { kind: "dict", entries };
  }
  const keyType = resolveTypedElement(
    doc,
    field.keyKind,
    field.keyRawType,
    field.keyResourceType,
    index
  );
  const valueType = resolveTypedElement(
    doc,
    field.valueKind,
    field.valueRawType,
    field.valueResourceType,
    index
  );
  return {
    kind: "typed_dict",
    keyType,
    valueType,
    entries,
  };
}

/**
 * Portable clipboard payload for deep-cloning a `SubResource` or `Array[SubResource]`
 * across rows (even across different `.tres` documents with different `ext_resource` IDs).
 */
export interface PortableSubResourceBundle {
  kind: "single" | "array";
  /** Root value(s) from the source document */
  value: TresValue;
  /** Map of source ext_resource id -> full ext_resource metadata */
  extResources: Record<string, TresExtResource>;
  /** All transitively referenced sub_resources from the source document */
  subResources: TresSubResource[];
}

/**
 * Extracts a self-contained bundle for copying a `SubResource` or `Array[SubResource]` cell.
 */
export function exportSubResourceBundle(
  doc: TresDocument,
  value: TresValue,
  isArray: boolean
): PortableSubResourceBundle {
  const extMap: Record<string, TresExtResource> = {};
  const subById = new Map(doc.subResources.map((s) => [s.id, s]));
  const collectedSubs: TresSubResource[] = [];
  const visitedSubs = new Set<string>();

  function collectVal(v: TresValue): void {
    switch (v.kind) {
      case "ext_resource": {
        const ext = doc.extResources.find((e) => e.id === v.id);
        if (ext) extMap[ext.id] = structuredClone(ext);
        break;
      }
      case "sub_resource": {
        if (!visitedSubs.has(v.id)) {
          visitedSubs.add(v.id);
          const sub = subById.get(v.id);
          if (sub) {
            for (const p of sub.properties) collectVal(p.value);
            collectedSubs.push(structuredClone(sub));
          }
        }
        break;
      }
      case "typed_array": {
        if (v.elementType.kind === "ext_resource") {
          const elemExtId = v.elementType.id;
          const ext = doc.extResources.find((e) => e.id === elemExtId);
          if (ext) extMap[ext.id] = structuredClone(ext);
        }
        for (const item of v.items) collectVal(item);
        break;
      }
      case "array":
        for (const item of v.items) collectVal(item);
        break;
      case "dict":
        for (const entry of v.entries) {
          collectVal(entry.key);
          collectVal(entry.value);
        }
        break;
      case "typed_dict":
        if (v.keyType.kind === "ext_resource") {
          const keyExtId = v.keyType.id;
          const ext = doc.extResources.find((e) => e.id === keyExtId);
          if (ext) extMap[ext.id] = structuredClone(ext);
        }
        if (v.valueType.kind === "ext_resource") {
          const valExtId = v.valueType.id;
          const ext = doc.extResources.find((e) => e.id === valExtId);
          if (ext) extMap[ext.id] = structuredClone(ext);
        }
        for (const entry of v.entries) {
          collectVal(entry.key);
          collectVal(entry.value);
        }
        break;
      default:
        break;
    }
  }

  collectVal(value);

  return {
    kind: isArray ? "array" : "single",
    value: structuredClone(value),
    extResources: extMap,
    subResources: collectedSubs,
  };
}

/**
 * Imports a `PortableSubResourceBundle` into `targetDoc`, remapping ALL `ext_resource` IDs
 * (reusing existing ones or creating new ones) and generating brand-new unique `sub_resource` IDs!
 */
export function importSubResourceBundle(
  targetDoc: TresDocument,
  bundle: PortableSubResourceBundle,
  index?: GdProjectIndex
): TresValue {
  // 1. Remap ext_resources
  const extIdMap = new Map<string, string>();
  for (const [oldId, ext] of Object.entries(bundle.extResources)) {
    const newId = ensureExtResource(targetDoc, ext.path, ext.type, index);
    // Preserve uid from bundle if index didn't have it
    if (ext.uid) {
      const targetExt = targetDoc.extResources.find((e) => e.id === newId);
      if (targetExt && !targetExt.uid) targetExt.uid = ext.uid;
    }
    extIdMap.set(oldId, newId);
  }

  // 2. Allocate brand-new unique IDs for every sub_resource (distinct from both targetDoc and source bundle IDs)
  const existingSubIds = new Set(targetDoc.subResources.map((s) => s.id));
  for (const sub of bundle.subResources) {
    existingSubIds.add(sub.id);
  }
  const subIdMap = new Map<string, string>();
  for (const sub of bundle.subResources) {
    const newId = generateUniqueSubResourceId(sub.type, existingSubIds);
    existingSubIds.add(newId);
    subIdMap.set(sub.id, newId);
  }

  function remapValue(v: TresValue): TresValue {
    switch (v.kind) {
      case "ext_resource":
        return { kind: "ext_resource", id: extIdMap.get(v.id) ?? v.id };
      case "sub_resource":
        return { kind: "sub_resource", id: subIdMap.get(v.id) ?? v.id };
      case "array":
        return { kind: "array", items: v.items.map(remapValue) };
      case "typed_array":
        return {
          kind: "typed_array",
          elementType:
            v.elementType.kind === "ext_resource"
              ? {
                  kind: "ext_resource",
                  id: extIdMap.get(v.elementType.id) ?? v.elementType.id,
                }
              : v.elementType,
          items: v.items.map(remapValue),
        };
      case "dict":
        return {
          kind: "dict",
          entries: v.entries.map((e) => ({
            key: remapValue(e.key),
            value: remapValue(e.value),
          })),
        };
      case "typed_dict":
        return {
          kind: "typed_dict",
          keyType:
            v.keyType.kind === "ext_resource"
              ? {
                  kind: "ext_resource",
                  id: extIdMap.get(v.keyType.id) ?? v.keyType.id,
                }
              : v.keyType,
          valueType:
            v.valueType.kind === "ext_resource"
              ? {
                  kind: "ext_resource",
                  id: extIdMap.get(v.valueType.id) ?? v.valueType.id,
                }
              : v.valueType,
          entries: v.entries.map((e) => ({
            key: remapValue(e.key),
            value: remapValue(e.value),
          })),
        };
      default:
        return structuredClone(v);
    }
  }

  // 3. Insert cloned + remapped sub_resources into targetDoc
  for (const sub of bundle.subResources) {
    const newSub: TresSubResource = {
      type: sub.type,
      id: subIdMap.get(sub.id)!,
      extraAttrs: sub.extraAttrs ? { ...sub.extraAttrs } : undefined,
      properties: sub.properties.map((p) => ({
        key: p.key,
        value: remapValue(p.value),
        modified: true,
      })),
    };
    targetDoc.subResources.push(newSub);
  }

  return remapValue(bundle.value);
}

const INLINE_SCALAR_KINDS = new Set([
  "int",
  "float",
  "bool",
  "String",
  "StringName",
  "enum",
  "flags",
  "Color",
  "file",
  "ext_resource",
]);

export interface TwoFieldSubResourceSpec {
  cls: GdClassDef;
  fieldA: GdFieldDef;
  fieldB: GdFieldDef;
}

/**
 * Returns the 2-field spec if `field` references a concrete (non-polymorphic)
 * Resource class with exactly 2 scalar/enum fields and zero nested SubResources/Arrays.
 * Used to render lightweight SubResources (e.g. ResourceAmount, FaithCost) inline side-by-side.
 */
export function getTwoFieldSubResourceSpec(
  field: GdFieldDef,
  index: GdProjectIndex
): TwoFieldSubResourceSpec | null {
  const isSingleSub = field.kind === "sub_resource";
  const isArrSub = field.kind === "array" && field.elementKind === "sub_resource";
  if (!isSingleSub && !isArrSub) return null;
  if (!field.resourceType) return null;

  const cls = index.classes[field.resourceType];
  if (!cls) return null;
  if (cls.subclasses.length > 0) return null;
  if (cls.allFields.length !== 2) return null;

  const [fieldA, fieldB] = cls.allFields;
  if (
    !INLINE_SCALAR_KINDS.has(fieldA.kind) ||
    !INLINE_SCALAR_KINDS.has(fieldB.kind)
  ) {
    return null;
  }
  return { cls, fieldA, fieldB };
}

/**
 * Returns true if `resourceType` is a concrete (non-abstract) custom Resource class
 * that can be directly instantiated as a default inline `SubResource`.
 */
export function isSubResourceClassDirectlyInstantiable(
  resourceType: string | undefined,
  index: GdProjectIndex
): boolean {
  if (!resourceType || resourceType === "Resource") return false;
  const cls = index.classes[resourceType];
  if (!cls || !cls.isResource) return false;
  return !cls.isAbstract;
}

/**
 * Returns all concrete (non-abstract) Resource class names that can be instantiated
 * as an inline `SubResource` for a field typed as `baseClassName`.
 */
export function getSubResourceClassChoices(
  baseClassName: string | undefined,
  index: GdProjectIndex
): string[] {
  if (!baseClassName) return [];
  if (baseClassName === "Resource") {
    return Object.values(index.classes)
      .filter((c) => c.isResource && !c.isAbstract)
      .map((c) => c.className)
      .sort((a, b) => a.localeCompare(b));
  }
  const base = index.classes[baseClassName];
  if (!base) return [];
  const candidates = [base.className, ...base.subclasses];
  return candidates.filter((name) => !index.classes[name]?.isAbstract);
}

export type SingleSubResourceCellMode =
  | "inline_ext_picker"
  | "inline_two_field"
  | "sub_resource_drawer";

/**
 * Determines how a single `field.kind === "sub_resource"` cell interacts in the main grid:
 * - Current value is an inline `sub_resource`: keep existing inline 2-field editor or right-drawer summary button.
 * - Current value is an `ext_resource` or empty (`null` / `undefined`): open `ExtResourcePicker` inline
 *   (aligning with `Texture2D`), without opening the right drawer.
 */
export function resolveSingleSubResourceCellMode(
  field: GdFieldDef,
  value: TresValue | undefined,
  index: GdProjectIndex,
  allowTwoFieldInline = true
): SingleSubResourceCellMode {
  const effective = value ?? field.defaultValue;
  if (effective?.kind === "sub_resource") {
    if (allowTwoFieldInline && getTwoFieldSubResourceSpec(field, index) !== null) {
      return "inline_two_field";
    }
    return "sub_resource_drawer";
  }
  return "inline_ext_picker";
}

/**
 * Deep-clones a single `SubResource` inside the same document (for duplicate card action).
 */
export function duplicateSubResourceInDoc(
  doc: TresDocument,
  subId: string,
  index?: GdProjectIndex
): string | undefined {
  const bundle = exportSubResourceBundle(
    doc,
    { kind: "sub_resource", id: subId },
    false
  );
  const imported = importSubResourceBundle(doc, bundle, index);
  return imported.kind === "sub_resource" ? imported.id : undefined;
}

/**
 * Deep-clones an external `.tres` document's root resource into a brand-new inline
 * `[sub_resource]` inside `targetDoc`, remapping all transitive `ext_resource` and
 * nested `sub_resource` IDs so the resulting document is self-contained and Godot-4-valid.
 */
export function inlineExternalTresAsSubResource(
  targetDoc: TresDocument,
  extDoc: TresDocument,
  fallbackClassName: string | undefined,
  index: GdProjectIndex
): TresSubResource | null {
  const cls =
    resolveRootResourceClass(extDoc, index) ??
    (fallbackClassName ? index.classes[fallbackClassName] : undefined);

  const syntheticExtResources = extDoc.extResources.map((e) => ({ ...e }));
  const syntheticProps: TresProperty[] = extDoc.resource.properties.map((p) =>
    structuredClone(p)
  );

  if (cls) {
    const hasScript = syntheticProps.some((p) => p.key === "script");
    if (!hasScript) {
      const existingExt = syntheticExtResources.find(
        (e) => e.path === cls.resPath
      );
      let scriptExtId: string;
      if (existingExt) {
        scriptExtId = existingExt.id;
      } else {
        const existingIds = new Set(syntheticExtResources.map((e) => e.id));
        scriptExtId = generateUniqueExtResourceId(existingIds);
        syntheticExtResources.push({
          type: "Script",
          uid: cls.uid ?? index.uidsByPath[cls.resPath],
          path: cls.resPath,
          id: scriptExtId,
        });
      }
      syntheticProps.unshift({
        key: "script",
        value: { kind: "ext_resource", id: scriptExtId },
        modified: true,
      });
    }

    const hasMetaScript = syntheticProps.some(
      (p) => p.key === "metadata/_custom_type_script"
    );
    const uid = cls.uid ?? index.uidsByPath[cls.resPath];
    if (!hasMetaScript && uid) {
      syntheticProps.push({
        key: "metadata/_custom_type_script",
        value: { kind: "string", value: uid },
        modified: true,
      });
    }
  }

  const syntheticId = "__inline_ext_root__";
  const syntheticSub: TresSubResource = {
    type: extDoc.header.type || "Resource",
    id: syntheticId,
    properties: syntheticProps,
  };
  const wrapperDoc: TresDocument = {
    ...extDoc,
    extResources: syntheticExtResources,
    subResources: [...extDoc.subResources, syntheticSub],
  };

  const bundle = exportSubResourceBundle(
    wrapperDoc,
    { kind: "sub_resource", id: syntheticId },
    false
  );
  const imported = importSubResourceBundle(targetDoc, bundle, index);
  if (imported.kind !== "sub_resource") return null;
  return targetDoc.subResources.find((s) => s.id === imported.id) ?? null;
}
