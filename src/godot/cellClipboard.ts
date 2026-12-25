import { isSubclassOrSame } from "./gdParser";
import { getImplicitFieldFallback } from "./dirtyState";
import {
  buildTypedArrayValue,
  buildTypedDictValue,
  cloneTresDocument,
  createSubResourceForClass,
  exportSubResourceBundle,
  importSubResourceBundle,
  isSubResourceClassDirectlyInstantiable,
  PortableSubResourceBundle,
  resolveSubResourceClass,
  setPropertyInList,
} from "./subResourceOps";
import { setFlattenedArrayElement } from "./flattenedArrayOps";
import {
  getEffectiveDictEntries,
  upsertFlattenedDictEntry,
} from "./typedDictOps";
import {
  collectSubResourceRefsInValue,
  gcAndTopoSortSubResources,
} from "./tresSerializer";
import { t } from "../i18n";
import {
  GdEnumOption,
  GdFieldDef,
  GdFieldKind,
  GdProjectIndex,
  TresDocument,
  TresValue,
} from "./types";

const BUILTIN_RESOURCE_PARENTS: Record<string, string> = {
  Texture2D: "Texture",
  CompressedTexture2D: "Texture2D",
  PortableCompressedTexture2D: "Texture2D",
  AtlasTexture: "Texture2D",
  ImageTexture: "Texture2D",
  AnimatedTexture: "Texture2D",
  NoiseTexture2D: "Texture2D",
  ViewportTexture: "Texture2D",
  PlaceholderTexture2D: "Texture2D",
  CameraTexture: "Texture2D",
  CurveTexture: "Texture2D",
  CurveXYZTexture: "Texture2D",
  MeshTexture: "Texture2D",
  Texture: "Resource",
  PackedScene: "Resource",
  AudioStreamWAV: "AudioStream",
  AudioStreamOggVorbis: "AudioStream",
  AudioStreamMP3: "AudioStream",
  AudioStreamRandomizer: "AudioStream",
  AudioStreamPlaylist: "AudioStream",
  AudioStreamInteractive: "AudioStream",
  AudioStreamSynchronized: "AudioStream",
  AudioStreamPolyphonic: "AudioStream",
  AudioStreamGenerator: "AudioStream",
  AudioStreamMicrophone: "AudioStream",
  AudioStream: "Resource",
  FontFile: "Font",
  SystemFont: "Font",
  FontVariation: "Font",
  BitmapFont: "Font",
  Font: "Resource",
  Theme: "Resource",
  TileSet: "Resource",
  VisualShader: "Shader",
  Shader: "Resource",
  ShaderMaterial: "Material",
  CanvasItemMaterial: "Material",
  BaseMaterial3D: "Material",
  StandardMaterial3D: "BaseMaterial3D",
  ORMMaterial3D: "BaseMaterial3D",
  ParticleProcessMaterial: "Material",
  ProceduralSkyMaterial: "Material",
  PhysicalSkyMaterial: "Material",
  PanoramaSkyMaterial: "Material",
  FogMaterial: "Material",
  Material: "Resource",
  GDScript: "Script",
  CSharpScript: "Script",
  Script: "Resource",
  StyleBoxFlat: "StyleBox",
  StyleBoxTexture: "StyleBox",
  StyleBoxEmpty: "StyleBox",
  StyleBoxLine: "StyleBox",
  StyleBox: "Resource",
  Curve: "Resource",
  Curve2D: "Resource",
  Curve3D: "Resource",
  Gradient: "Resource",
  GradientTexture1D: "Texture2D",
  GradientTexture2D: "Texture2D",
  Shape2D: "Resource",
  Shape3D: "Resource",
};

function normalizeRawType(rawType: string): string {
  return rawType.replace(/\s+/g, "").trim();
}

function getInlineEnumSignature(options?: GdEnumOption[]): string | undefined {
  if (!options || options.length === 0) return undefined;
  return options.map((o) => `${o.name}=${o.value}`).join("|");
}

function isDictionaryRawType(rawType: string): boolean {
  const norm = normalizeRawType(rawType);
  return norm === "Dictionary" || norm.startsWith("Dictionary[");
}

function isUntypedArrayRawType(rawType: string): boolean {
  return normalizeRawType(rawType) === "Array";
}

/**
 * Returns true if `candidateType` is identical to or inherits from `targetType`
 * across both Godot built-in Resource types and custom GDScript classes.
 */
export function isResourceTypeCompatible(
  candidateType: string | undefined,
  targetType: string | undefined,
  index: GdProjectIndex
): boolean {
  if (!targetType) return true;
  if (targetType === "Resource") return true;
  if (!candidateType) return false;
  if (candidateType === targetType) return true;

  // Check project custom GDScript inheritance
  if (isSubclassOrSame(index, candidateType, targetType)) {
    return true;
  }

  // Walk Godot built-in resource inheritance chain
  let cur: string | undefined = candidateType;
  const visited = new Set<string>();
  while (cur && !visited.has(cur)) {
    visited.add(cur);
    if (cur === targetType) return true;
    const parent: string | undefined = BUILTIN_RESOURCE_PARENTS[cur];
    if (parent) {
      cur = parent;
    } else if (index.classes[cur]?.extendsName) {
      cur = index.classes[cur].extendsName;
    } else {
      break;
    }
  }

  return false;
}

function resolveValueResourceClasses(
  doc: TresDocument,
  val: TresValue,
  index: GdProjectIndex
): string[] {
  const classes: string[] = [];
  if (val.kind === "sub_resource") {
    const sub = doc.subResources.find((s) => s.id === val.id);
    if (sub) {
      const cls = resolveSubResourceClass(doc, sub, index);
      classes.push(cls?.className ?? sub.type);
    }
  } else if (val.kind === "ext_resource") {
    const ext = doc.extResources.find((e) => e.id === val.id);
    if (ext) {
      const sc = index.tresScriptClasses[ext.path];
      const rt =
        ext.type === "Resource"
          ? index.tresResourceTypes?.[ext.path]
          : undefined;
      classes.push(sc ?? rt ?? ext.type);
    }
  } else if (val.kind === "array" || val.kind === "typed_array") {
    for (const item of val.items) {
      classes.push(...resolveValueResourceClasses(doc, item, index));
    }
  } else if (val.kind === "dict" || val.kind === "typed_dict") {
    for (const entry of val.entries) {
      classes.push(...resolveValueResourceClasses(doc, entry.value, index));
    }
  }
  return classes;
}

function resolveDictKeyResourceClasses(
  doc: TresDocument,
  val: TresValue,
  index: GdProjectIndex
): string[] {
  const classes: string[] = [];
  if (val.kind === "dict" || val.kind === "typed_dict") {
    for (const entry of val.entries) {
      classes.push(...resolveValueResourceClasses(doc, entry.key, index));
    }
  }
  return classes;
}

export interface CellClipboardMetadata {
  fieldKind: GdFieldKind;
  rawType: string;
  elementKind?: GdFieldKind;
  elementRawType?: string;
  keyKind?: GdFieldKind;
  keyRawType?: string;
  keyEnumRef?: string;
  keyResourceType?: string;
  valueKind?: GdFieldKind;
  valueRawType?: string;
  valueEnumRef?: string;
  valueResourceType?: string;
  resourceType?: string;
  enumRef?: string;
  inlineEnumSignature?: string;
  valueKindTag: TresValue["kind"];
  /** Resolved concrete class(es) for sub_resource / ext_resource / array[resource] / dict values */
  actualResourceClasses: string[];
  /** Resolved concrete class(es) for dict resource keys */
  actualKeyResourceClasses?: string[];
  hasNullValue: boolean;
  /** True when this entry represents a single `{key, value}` pair copied from a Mode B flattened dictionary slot */
  isDictEntry?: boolean;
}

export interface CellClipboardEntry {
  meta: CellClipboardMetadata;
  /** Self-contained portable deep-cloned value + transitive extResources & subResources */
  bundle: PortableSubResourceBundle;
  sourceFileName?: string;
  sourceFieldName: string;
}

/**
 * Extracts a completely self-contained, deeply-cloned clipboard entry for a cell,
 * including its field type metadata and all transitively referenced ExtResources & SubResources.
 */
export function copyCellToClipboard(
  doc: TresDocument,
  field: GdFieldDef,
  value: TresValue | undefined,
  index: GdProjectIndex,
  sourceFileName?: string
): CellClipboardEntry | null {
  const effectiveVal =
    value ?? field.defaultValue ?? getImplicitFieldFallback(field, index);

  if (!effectiveVal) {
    // Allow empty dict for readonly Dictionary fields when omitted
    if (isDictionaryRawType(field.rawType)) {
      const emptyDict: TresValue = { kind: "dict", entries: [] };
      return {
        meta: {
          fieldKind: field.kind,
          rawType: field.rawType,
          valueKindTag: "dict",
          actualResourceClasses: [],
          hasNullValue: false,
        },
        bundle: exportSubResourceBundle(doc, emptyDict, false),
        sourceFileName,
        sourceFieldName: field.name,
      };
    }
    if (isUntypedArrayRawType(field.rawType)) {
      const emptyArr: TresValue = { kind: "array", items: [] };
      return {
        meta: {
          fieldKind: field.kind,
          rawType: field.rawType,
          valueKindTag: "array",
          actualResourceClasses: [],
          hasNullValue: false,
        },
        bundle: exportSubResourceBundle(doc, emptyArr, true),
        sourceFileName,
        sourceFieldName: field.name,
      };
    }
    return null;
  }

  const isArray =
    field.kind === "array" ||
    effectiveVal.kind === "array" ||
    effectiveVal.kind === "typed_array";

  const bundle = exportSubResourceBundle(doc, effectiveVal, isArray);
  const actualResourceClasses = resolveValueResourceClasses(
    doc,
    effectiveVal,
    index
  );
  const actualKeyResourceClasses =
    field.kind === "dictionary"
      ? resolveDictKeyResourceClasses(doc, effectiveVal, index)
      : undefined;

  return {
    meta: {
      fieldKind: field.kind,
      rawType: field.rawType,
      elementKind: field.elementKind,
      elementRawType: field.elementRawType,
      keyKind: field.keyKind,
      keyRawType: field.keyRawType,
      keyEnumRef: field.keyEnumRef,
      keyResourceType: field.keyResourceType,
      valueKind: field.valueKind,
      valueRawType: field.valueRawType,
      valueEnumRef: field.valueEnumRef,
      valueResourceType: field.valueResourceType,
      resourceType: field.resourceType,
      enumRef: field.enumRef,
      inlineEnumSignature: getInlineEnumSignature(field.inlineEnumOptions),
      valueKindTag: effectiveVal.kind,
      actualResourceClasses,
      actualKeyResourceClasses,
      hasNullValue: effectiveVal.kind === "null",
    },
    bundle,
    sourceFileName,
    sourceFieldName: field.name,
  };
}

/**
 * Extracts a self-contained portable clipboard entry for a single `{ key, value }` pair
 * at `entryIndex` of a strongly-typed `Dictionary[K, V]` field (Mode B flattened entry slot),
 * deep-cloning all transitively referenced ExtResources & SubResources for both key and value.
 */
export function copyDictEntryToClipboard(
  doc: TresDocument,
  parentDictField: GdFieldDef,
  entryIndex: number,
  index: GdProjectIndex,
  sourceFileName?: string
): CellClipboardEntry | null {
  const entries = getEffectiveDictEntries(doc, parentDictField);
  if (entryIndex < 0 || entryIndex >= entries.length) return null;
  const entry = entries[entryIndex];
  const singleDictVal: TresValue = {
    kind: "dict",
    entries: [
      {
        key: structuredClone(entry.key),
        value: structuredClone(entry.value),
      },
    ],
  };

  const bundle = exportSubResourceBundle(doc, singleDictVal, false);
  const actualResourceClasses = resolveValueResourceClasses(
    doc,
    entry.value,
    index
  );
  const actualKeyResourceClasses = resolveValueResourceClasses(
    doc,
    entry.key,
    index
  );

  return {
    meta: {
      fieldKind: "dictionary",
      rawType: parentDictField.rawType,
      keyKind: parentDictField.keyKind,
      keyRawType: parentDictField.keyRawType,
      keyEnumRef: parentDictField.keyEnumRef,
      keyResourceType: parentDictField.keyResourceType,
      valueKind: parentDictField.valueKind,
      valueRawType: parentDictField.valueRawType,
      valueEnumRef: parentDictField.valueEnumRef,
      valueResourceType: parentDictField.valueResourceType,
      valueKindTag: "dict",
      actualResourceClasses,
      actualKeyResourceClasses,
      hasNullValue: entry.value.kind === "null",
      isDictEntry: true,
    },
    bundle,
    sourceFileName,
    sourceFieldName: `${parentDictField.name}#${entryIndex + 1}`,
  };
}

export interface PasteCompatibilityResult {
  compatible: boolean;
  reason?: string;
  promoteIntToFloat?: boolean;
  promoteArrayIntToFloat?: boolean;
  promoteDictValueIntToFloat?: boolean;
}

function isSameEnumType(
  srcMeta: CellClipboardMetadata,
  targetField: GdFieldDef
): boolean {
  if (srcMeta.enumRef || targetField.enumRef) {
    return Boolean(srcMeta.enumRef && srcMeta.enumRef === targetField.enumRef);
  }
  const targetSig = getInlineEnumSignature(targetField.inlineEnumOptions);
  if (srcMeta.inlineEnumSignature && targetSig) {
    return srcMeta.inlineEnumSignature === targetSig;
  }
  return false;
}

/**
 * Validates whether a copied cell entry can be safely pasted into `targetField`.
 */
export function checkCellPasteCompatibility(
  entry: CellClipboardEntry,
  targetField: GdFieldDef,
  index: GdProjectIndex,
  options?: { targetIsDictEntry?: boolean }
): PasteCompatibilityResult {
  const src = entry.meta;
  const targetKind = targetField.kind;
  const targetIsDictEntry = Boolean(options?.targetIsDictEntry);

  if (src.isDictEntry && !targetIsDictEntry) {
    return {
      compatible: false,
      reason: t("clipboard.dictEntryOnlyToSlot"),
    };
  }
  if (!src.isDictEntry && targetIsDictEntry) {
    return {
      compatible: false,
      reason: t("clipboard.cannotPasteToDictSlot"),
    };
  }

  // 1. Dictionary & readonly built-in types
  if (src.fieldKind === "readonly" || targetKind === "readonly") {
    if (isDictionaryRawType(src.rawType) && isDictionaryRawType(targetField.rawType)) {
      if (normalizeRawType(src.rawType) === normalizeRawType(targetField.rawType)) {
        return { compatible: true };
      }
      return {
        compatible: false,
        reason: t("clipboard.dictTypeMismatch", {
          src: src.rawType,
          target: targetField.rawType,
        }),
      };
    }

    if (
      isUntypedArrayRawType(src.rawType) &&
      isUntypedArrayRawType(targetField.rawType)
    ) {
      return { compatible: true };
    }

    if (
      src.fieldKind === "readonly" &&
      targetKind === "readonly" &&
      normalizeRawType(src.rawType) === normalizeRawType(targetField.rawType)
    ) {
      return { compatible: true };
    }

    return {
      compatible: false,
      reason: t("clipboard.typeMismatch", {
        src: src.rawType,
        target: targetField.rawType,
      }),
    };
  }

  // 2. Numeric promotion: int -> float is safely allowed
  if (src.fieldKind === "int" && targetKind === "float") {
    return { compatible: true, promoteIntToFloat: true };
  }

  // 3. Enums & Flags: must be the exact same enum/flags definition
  if (src.fieldKind === "enum" || targetKind === "enum") {
    if (src.fieldKind !== "enum" || targetKind !== "enum") {
      return {
        compatible: false,
        reason: t("clipboard.typeMismatch", {
          src: src.rawType,
          target: targetField.rawType,
        }),
      };
    }
    if (!isSameEnumType(src, targetField)) {
      return {
        compatible: false,
        reason: t("clipboard.enumMismatch", {
          src: src.rawType,
          target: targetField.rawType,
        }),
      };
    }
    return { compatible: true };
  }

  if (src.fieldKind === "flags" || targetKind === "flags") {
    if (src.fieldKind !== "flags" || targetKind !== "flags") {
      return {
        compatible: false,
        reason: t("clipboard.typeMismatch", {
          src: src.rawType,
          target: targetField.rawType,
        }),
      };
    }
    if (!isSameEnumType(src, targetField)) {
      return {
        compatible: false,
        reason: t("clipboard.flagsMismatch"),
      };
    }
    return { compatible: true };
  }

  // 4. Typed Arrays
  if (src.fieldKind === "array" || targetKind === "array") {
    if (src.fieldKind !== "array" || targetKind !== "array") {
      return {
        compatible: false,
        reason: t("clipboard.typeMismatch", {
          src: src.rawType,
          target: targetField.rawType,
        }),
      };
    }

    // int[] -> float[] safe promotion
    if (src.elementKind === "int" && targetField.elementKind === "float") {
      return { compatible: true, promoteArrayIntToFloat: true };
    }

    const srcIsResElem =
      src.elementKind === "sub_resource" || src.elementKind === "ext_resource";
    const targetIsResElem =
      targetField.elementKind === "sub_resource" ||
      targetField.elementKind === "ext_resource";

    if (srcIsResElem && targetIsResElem) {
      // Built-in ExtResource-only arrays (e.g. Array[Texture2D]) cannot hold inline SubResources
      if (
        targetField.elementKind === "ext_resource" &&
        entry.bundle.subResources.length > 0
      ) {
        return {
          compatible: false,
          reason: t("clipboard.arrayResourceIncompatible", {
            src: src.rawType,
            target: targetField.rawType,
          }),
        };
      }

      if (src.actualResourceClasses.length > 0) {
        const allOk = src.actualResourceClasses.every((clsName) =>
          isResourceTypeCompatible(clsName, targetField.resourceType, index)
        );
        if (!allOk) {
          return {
            compatible: false,
            reason: t("clipboard.arrayResourceIncompatible", {
              src: src.rawType,
              target: targetField.rawType,
            }),
          };
        }
        return { compatible: true };
      }

      if (
        !isResourceTypeCompatible(
          src.resourceType,
          targetField.resourceType,
          index
        )
      ) {
        return {
          compatible: false,
          reason: t("clipboard.arrayResourceIncompatible", {
            src: src.rawType,
            target: targetField.rawType,
          }),
        };
      }
      return { compatible: true };
    }

    if (src.elementKind !== targetField.elementKind) {
      return {
        compatible: false,
        reason: t("clipboard.arrayElemMismatch", {
          src: src.rawType,
          target: targetField.rawType,
        }),
      };
    }

    if (src.elementKind === "enum") {
      if (!isSameEnumType(src, targetField)) {
        return {
          compatible: false,
          reason: t("clipboard.arrayEnumMismatch", {
            src: src.rawType,
            target: targetField.rawType,
          }),
        };
      }
      return { compatible: true };
    }

    if (src.elementKind === "flags") {
      if (!isSameEnumType(src, targetField)) {
        return {
          compatible: false,
          reason: t("clipboard.flagsMismatch"),
        };
      }
      return { compatible: true };
    }

    return { compatible: true };
  }

  // 4b. Typed Dictionaries (Godot 4.4+: Dictionary[K, V])
  if (src.fieldKind === "dictionary" || targetKind === "dictionary") {
    if (src.fieldKind !== "dictionary" || targetKind !== "dictionary") {
      return {
        compatible: false,
        reason: t("clipboard.typeMismatch", {
          src: src.rawType,
          target: targetField.rawType,
        }),
      };
    }

    // Validate key compatibility (exact key kind / enum / compatible resource)
    if (src.keyKind !== targetField.keyKind) {
      return {
        compatible: false,
        reason: t("clipboard.dictKeyMismatch", {
          src: src.rawType,
          target: targetField.rawType,
        }),
      };
    }
    if (src.keyKind === "enum") {
      if (!src.keyEnumRef || src.keyEnumRef !== targetField.keyEnumRef) {
        return {
          compatible: false,
          reason: t("clipboard.dictKeyEnumMismatch", {
            src: src.rawType,
            target: targetField.rawType,
          }),
        };
      }
    } else if (src.keyKind === "sub_resource" || src.keyKind === "ext_resource") {
      const keyClasses = src.actualKeyResourceClasses ?? [];
      if (keyClasses.length > 0) {
        const allOk = keyClasses.every((c) =>
          isResourceTypeCompatible(c, targetField.keyResourceType, index)
        );
        if (!allOk) {
          return {
            compatible: false,
            reason: t("clipboard.dictKeyResourceIncompatible", {
              src: src.rawType,
              target: targetField.rawType,
            }),
          };
        }
      } else if (
        !isResourceTypeCompatible(
          src.keyResourceType,
          targetField.keyResourceType,
          index
        )
      ) {
        return {
          compatible: false,
          reason: t("clipboard.dictKeyResourceIncompatible", {
            src: src.rawType,
            target: targetField.rawType,
          }),
        };
      }
    }

    // Validate value compatibility (supports int -> float safe promotion)
    const promoteDictValueIntToFloat =
      src.valueKind === "int" && targetField.valueKind === "float";
    if (!promoteDictValueIntToFloat && src.valueKind !== targetField.valueKind) {
      return {
        compatible: false,
        reason: t("clipboard.dictValMismatch", {
          src: src.rawType,
          target: targetField.rawType,
        }),
      };
    }
    if (src.valueKind === "enum") {
      if (!src.valueEnumRef || src.valueEnumRef !== targetField.valueEnumRef) {
        return {
          compatible: false,
          reason: t("clipboard.dictValEnumMismatch", {
            src: src.rawType,
            target: targetField.rawType,
          }),
        };
      }
    } else if (
      src.valueKind === "sub_resource" ||
      src.valueKind === "ext_resource"
    ) {
      if (src.actualResourceClasses.length > 0) {
        const allOk = src.actualResourceClasses.every((c) =>
          isResourceTypeCompatible(c, targetField.valueResourceType, index)
        );
        if (!allOk) {
          return {
            compatible: false,
            reason: t("clipboard.dictValResourceIncompatible", {
              src: src.rawType,
              target: targetField.rawType,
            }),
          };
        }
      } else if (
        !isResourceTypeCompatible(
          src.valueResourceType,
          targetField.valueResourceType,
          index
        )
      ) {
        return {
          compatible: false,
          reason: t("clipboard.dictValResourceIncompatible", {
            src: src.rawType,
            target: targetField.rawType,
          }),
        };
      }
    } else if (
      src.valueKind === "readonly" &&
      normalizeRawType(src.valueRawType ?? "") !==
        normalizeRawType(targetField.valueRawType ?? "")
    ) {
      return {
        compatible: false,
        reason: t("clipboard.dictValMismatch", {
          src: src.rawType,
          target: targetField.rawType,
        }),
      };
    }

    return { compatible: true, promoteDictValueIntToFloat };
  }

  // 5. Resources: sub_resource & ext_resource
  if (src.fieldKind === "sub_resource" && targetKind === "sub_resource") {
    const candidateClasses =
      src.actualResourceClasses.length > 0
        ? src.actualResourceClasses
        : src.resourceType
        ? [src.resourceType]
        : [];

    if (
      candidateClasses.length > 0 &&
      !candidateClasses.every((c) =>
        isResourceTypeCompatible(c, targetField.resourceType, index)
      )
    ) {
      return {
        compatible: false,
        reason: t("clipboard.resourceIncompatible", {
          src: candidateClasses[0],
          target: targetField.resourceType ?? targetField.rawType,
        }),
      };
    }
    return { compatible: true };
  }

  if (src.fieldKind === "ext_resource" && targetKind === "ext_resource") {
    const candidate = src.actualResourceClasses[0] ?? src.resourceType;
    if (!isResourceTypeCompatible(candidate, targetField.resourceType, index)) {
      return {
        compatible: false,
        reason: t("clipboard.extResourceIncompatible", {
          src: src.rawType,
          target: targetField.rawType,
        }),
      };
    }
    return { compatible: true };
  }

  // External .tres resource pasted into a compatible Resource (sub_resource) slot
  if (src.fieldKind === "ext_resource" && targetKind === "sub_resource") {
    const candidate = src.actualResourceClasses[0] ?? src.resourceType;
    if (
      candidate &&
      isResourceTypeCompatible(candidate, targetField.resourceType, index)
    ) {
      return { compatible: true };
    }
    return {
      compatible: false,
      reason: t("clipboard.resourceIncompatible", {
        src: src.rawType,
        target: targetField.rawType,
      }),
    };
  }

  // 6. All other basic/value types require exact kind match (int, float, bool, String, StringName, file, Vector2, Vector2i, Color)
  if (src.fieldKind === targetKind) {
    return { compatible: true };
  }

  return {
    compatible: false,
    reason: t("clipboard.typeMismatch", {
      src: src.rawType,
      target: targetField.rawType,
    }),
  };
}

export interface PasteCellResult {
  ok: boolean;
  reason?: string;
  nextDoc?: TresDocument;
  dirtyFieldName?: string;
  clonedSubResourceCount?: number;
}

export interface GridClipboardPayload {
  /** Number of visual rows in the copied block (1 for single cell) */
  rowCount: number;
  /** Number of visual columns in the copied block (1 for single cell) */
  colCount: number;
  /** cells[dr][dc] holds the deep-cloned entry at offset (dr, dc) */
  cells: (CellClipboardEntry | null)[][];
  /** Direct convenience reference when rowCount === 1 && colCount === 1 */
  singleEntry?: CellClipboardEntry;
}

export interface BatchPasteTargetCell {
  rowResPath: string;
  field: GdFieldDef;
  parentSubField?: GdFieldDef;
  parentArrayField?: GdFieldDef;
  arrayIndex?: number;
  parentDictField?: GdFieldDef;
  dictEntryIndex?: number;
  entry: CellClipboardEntry;
}

export interface BatchPasteRowUpdate {
  rowResPath: string;
  nextDoc: TresDocument;
  dirtyFieldNames: string[];
}

export interface BatchPasteResult {
  updates: BatchPasteRowUpdate[];
  pastedCount: number;
  skippedCount: number;
  clonedSubResourceCount: number;
  firstErrorReason?: string;
}

export type BlockPasteTilingMode =
  | "single"
  | "tile_horizontal"
  | "tile_vertical"
  | "tile_both"
  | "fallback";

export interface BlockPastePlan {
  pasteRows: number;
  pasteCols: number;
  mode: BlockPasteTilingMode;
}

export interface PlannedBlockPasteCell {
  visRow: number;
  visCol: number;
  srcRow: number;
  srcCol: number;
}

/**
 * Resolves Excel-compatible block-to-block paste tiling dimensions for a clipboard matrix
 * of `srcRows × srcCols` pasted onto a target selection of `dstRows × dstCols`:
 * - Single target cell (1×1): paste `srcRows × srcCols` starting at the target cell.
 * - Contiguous rectangular target selection:
 *   - `dstRows === 1 && dstCols % srcCols === 0`: expand downward to `srcRows × dstCols` (horizontal tiling).
 *   - `dstCols === 1 && dstRows % srcRows === 0`: expand rightward to `dstRows × srcCols` (vertical tiling).
 *   - `dstRows % srcRows === 0 && dstCols % srcCols === 0`: tile in both directions to fill `dstRows × dstCols`.
 *   - Non-multiple rectangle: fallback to `srcRows × srcCols` from target top-left.
 * - Non-rectangular target selection: fallback to `srcRows × srcCols` from bounding top-left.
 */
export function resolveBlockPastePlan(
  srcRows: number,
  srcCols: number,
  dstRows: number,
  dstCols: number,
  dstIsRectangular: boolean
): BlockPastePlan {
  if (srcRows <= 0 || srcCols <= 0) {
    return { pasteRows: 0, pasteCols: 0, mode: "fallback" };
  }

  if (dstIsRectangular && dstRows === 1 && dstCols === 1) {
    return { pasteRows: srcRows, pasteCols: srcCols, mode: "single" };
  }

  if (dstIsRectangular && dstRows > 0 && dstCols > 0) {
    if (dstRows === 1 && dstCols % srcCols === 0) {
      return {
        pasteRows: srcRows,
        pasteCols: dstCols,
        mode: "tile_horizontal",
      };
    }
    if (dstCols === 1 && dstRows % srcRows === 0) {
      return {
        pasteRows: dstRows,
        pasteCols: srcCols,
        mode: "tile_vertical",
      };
    }
    if (dstRows % srcRows === 0 && dstCols % srcCols === 0) {
      return {
        pasteRows: dstRows,
        pasteCols: dstCols,
        mode: "tile_both",
      };
    }
  }

  return { pasteRows: srcRows, pasteCols: srcCols, mode: "fallback" };
}

/**
 * Computes the clipped visual-grid target coordinates and modulo-mapped clipboard source
 * coordinates `(srcRow, srcCol)` for a block-to-block paste operation.
 */
export function planBlockPasteCells(
  srcRows: number,
  srcCols: number,
  startVisRow: number,
  startVisCol: number,
  dstRows: number,
  dstCols: number,
  dstIsRectangular: boolean,
  visRowCount: number,
  visColCount: number
): { plan: BlockPastePlan; cells: PlannedBlockPasteCell[] } {
  const plan = resolveBlockPastePlan(
    srcRows,
    srcCols,
    dstRows,
    dstCols,
    dstIsRectangular
  );
  const cells: PlannedBlockPasteCell[] = [];

  for (let dr = 0; dr < plan.pasteRows; dr++) {
    const visRow = startVisRow + dr;
    if (visRow < 0 || visRow >= visRowCount) continue;
    for (let dc = 0; dc < plan.pasteCols; dc++) {
      const visCol = startVisCol + dc;
      if (visCol < 0 || visCol >= visColCount) continue;
      cells.push({
        visRow,
        visCol,
        srcRow: dr % srcRows,
        srcCol: dc % srcCols,
      });
    }
  }

  return { plan, cells };
}

/**
 * Applies a validated clipboard entry directly into an existing mutable `draft` document
 * with full deep cloning, ExtResource remapping, and independent SubResource ID allocation.
 */
function applyEntryIntoDraftDoc(
  draft: TresDocument,
  targetField: GdFieldDef,
  entry: CellClipboardEntry,
  compat: PasteCompatibilityResult,
  index: GdProjectIndex,
  parentSubField?: GdFieldDef,
  parentArrayField?: GdFieldDef,
  arrayIndex?: number,
  parentDictField?: GdFieldDef,
  dictEntryIndex?: number
): { ok: boolean; reason?: string; dirtyFieldName?: string; needsSubGc?: boolean } {
  // Validate parent SubResource target BEFORE importing any ext/sub resources into `draft`
  let resolvedParentSubId: string | undefined;
  let needCreateParentSub = false;
  if (parentSubField) {
    const parentProp = draft.resource.properties.find(
      (p) => p.key === parentSubField.name
    );
    resolvedParentSubId =
      parentProp?.value.kind === "sub_resource"
        ? parentProp.value.id
        : undefined;
    if (
      resolvedParentSubId &&
      !draft.subResources.some((s) => s.id === resolvedParentSubId)
    ) {
      resolvedParentSubId = undefined;
    }
    if (!resolvedParentSubId) {
      if (
        !isSubResourceClassDirectlyInstantiable(
          parentSubField.resourceType,
          index
        )
      ) {
        return {
          ok: false,
          reason: t("grid.toast.abstractSub"),
        };
      }
      needCreateParentSub = true;
    }
  }

  let importedVal = importSubResourceBundle(draft, entry.bundle, index);

  if (compat.promoteIntToFloat && importedVal.kind === "int") {
    importedVal = { kind: "float", value: importedVal.value };
  }

  if (
    targetField.kind === "array" &&
    (importedVal.kind === "array" || importedVal.kind === "typed_array")
  ) {
    const items = compat.promoteArrayIntToFloat
      ? importedVal.items.map((it) =>
          it.kind === "int"
            ? ({ kind: "float", value: it.value } as TresValue)
            : it
        )
      : importedVal.items;
    importedVal = buildTypedArrayValue(draft, targetField, items, index);
  }

  if (parentDictField && dictEntryIndex !== undefined) {
    if (
      (importedVal.kind !== "dict" && importedVal.kind !== "typed_dict") ||
      importedVal.entries.length === 0
    ) {
      return { ok: false, reason: t("clipboard.invalidDictEntryData") };
    }
    const pair = importedVal.entries[0];
    const finalVal =
      compat.promoteDictValueIntToFloat && pair.value.kind === "int"
        ? ({ kind: "float", value: pair.value.value } as TresValue)
        : pair.value;
    upsertFlattenedDictEntry(draft, parentDictField, pair.key, finalVal, index);
    return { ok: true, dirtyFieldName: parentDictField.name };
  }

  if (
    targetField.kind === "dictionary" &&
    (importedVal.kind === "dict" || importedVal.kind === "typed_dict")
  ) {
    const entries = compat.promoteDictValueIntToFloat
      ? importedVal.entries.map((e) => ({
          key: e.key,
          value:
            e.value.kind === "int"
              ? ({ kind: "float", value: e.value.value } as TresValue)
              : e.value,
        }))
      : importedVal.entries;
    importedVal = buildTypedDictValue(draft, targetField, entries, index);
  }

  if (parentArrayField && arrayIndex !== undefined) {
    setFlattenedArrayElement(
      draft,
      parentArrayField,
      arrayIndex,
      importedVal,
      index
    );
    return { ok: true, dirtyFieldName: parentArrayField.name };
  }

  if (parentSubField) {
    const parentName = parentSubField.name;
    let subId = resolvedParentSubId;
    if (needCreateParentSub && parentSubField.resourceType) {
      const created = createSubResourceForClass(
        draft,
        parentSubField.resourceType,
        index
      );
      subId = created.id;
      setPropertyInList(draft.resource.properties, parentName, {
        kind: "sub_resource",
        id: subId,
      });
    }

    const sub = draft.subResources.find((s) => s.id === subId);
    if (!sub) {
      return { ok: false, reason: t("clipboard.subResourceNotFound") };
    }
    const prevProp = sub.properties.find((p) => p.key === targetField.name);
    let needsSubGc = false;
    if (prevProp) {
      const prevRefs = new Set<string>();
      collectSubResourceRefsInValue(prevProp.value, prevRefs);
      if (prevRefs.size > 0) needsSubGc = true;
    }
    setPropertyInList(sub.properties, targetField.name, importedVal);
    return { ok: true, dirtyFieldName: parentName, needsSubGc };
  }

  const prevProp = draft.resource.properties.find(
    (p) => p.key === targetField.name
  );
  let needsSubGc = false;
  if (prevProp) {
    const prevRefs = new Set<string>();
    collectSubResourceRefsInValue(prevProp.value, prevRefs);
    if (prevRefs.size > 0) needsSubGc = true;
  }
  setPropertyInList(draft.resource.properties, targetField.name, importedVal);
  return { ok: true, dirtyFieldName: targetField.name, needsSubGc };
}

/**
 * Pastes a structured clipboard entry into `targetDoc` at `targetField` (or flattened child field),
 * performing full type validation, deep cloning, ExtResource remapping, and independent SubResource ID allocation.
 */
export function pasteCellFromClipboard(
  targetDoc: TresDocument,
  targetField: GdFieldDef,
  entry: CellClipboardEntry,
  index: GdProjectIndex,
  parentSubField?: GdFieldDef,
  parentArrayField?: GdFieldDef,
  arrayIndex?: number,
  parentDictField?: GdFieldDef,
  dictEntryIndex?: number
): PasteCellResult {
  const isDictEntryTarget = Boolean(
    parentDictField && dictEntryIndex !== undefined
  );
  const compatField = isDictEntryTarget ? parentDictField! : targetField;
  const compat = checkCellPasteCompatibility(entry, compatField, index, {
    targetIsDictEntry: isDictEntryTarget,
  });
  if (!compat.compatible) {
    return {
      ok: false,
      reason: compat.reason ?? t("grid.toast.pasteTypeMismatch"),
    };
  }

  const draft = cloneTresDocument(targetDoc);
  const applied = applyEntryIntoDraftDoc(
    draft,
    targetField,
    entry,
    compat,
    index,
    parentSubField,
    parentArrayField,
    arrayIndex,
    parentDictField,
    dictEntryIndex
  );
  if (!applied.ok || !applied.dirtyFieldName) {
    return {
      ok: false,
      reason: applied.reason ?? t("clipboard.pasteFailed"),
    };
  }

  if (applied.needsSubGc) {
    draft.subResources = gcAndTopoSortSubResources(draft);
  }

  return {
    ok: true,
    nextDoc: draft,
    dirtyFieldName: applied.dirtyFieldName,
    clonedSubResourceCount: entry.bundle.subResources.length,
  };
}

/**
 * Executes a batch paste across any set of target cells (supporting both 1-to-many broadcast
 * and block-to-block rectangular paste). Multiple writes targeting the same `.tres` file
 * accumulate cleanly into a single cloned `TresDocument`, each cell is strictly type-checked
 * and independently deep-cloned, and incompatible cells are safely skipped without mutation.
 */
export function executeBatchPaste(
  docsByResPath: Map<string, TresDocument>,
  targets: BatchPasteTargetCell[],
  index: GdProjectIndex
): BatchPasteResult {
  const workingDrafts = new Map<string, TresDocument>();
  const dirtyFieldsByRow = new Map<string, Set<string>>();
  const rowsNeedingSubGc = new Set<string>();
  let pastedCount = 0;
  let skippedCount = 0;
  let clonedSubResourceCount = 0;
  let firstErrorReason: string | undefined;

  for (const target of targets) {
    const baseDoc = docsByResPath.get(target.rowResPath);
    if (!baseDoc) continue;

    const isDictEntryTarget = Boolean(
      target.parentDictField && target.dictEntryIndex !== undefined
    );
    const compatField = isDictEntryTarget
      ? target.parentDictField!
      : target.field;
    const compat = checkCellPasteCompatibility(
      target.entry,
      compatField,
      index,
      { targetIsDictEntry: isDictEntryTarget }
    );
    if (!compat.compatible) {
      skippedCount++;
      if (!firstErrorReason) {
        firstErrorReason = compat.reason ?? t("grid.toast.pasteTypeMismatch");
      }
      continue;
    }

    let draft = workingDrafts.get(target.rowResPath);
    if (!draft) {
      draft = cloneTresDocument(baseDoc);
      workingDrafts.set(target.rowResPath, draft);
    }

    const applied = applyEntryIntoDraftDoc(
      draft,
      target.field,
      target.entry,
      compat,
      index,
      target.parentSubField,
      target.parentArrayField,
      target.arrayIndex,
      target.parentDictField,
      target.dictEntryIndex
    );
    if (!applied.ok || !applied.dirtyFieldName) {
      skippedCount++;
      if (!firstErrorReason) {
        firstErrorReason = applied.reason ?? t("clipboard.pasteFailed");
      }
      continue;
    }

    if (applied.needsSubGc) {
      rowsNeedingSubGc.add(target.rowResPath);
    }

    pastedCount++;
    clonedSubResourceCount += target.entry.bundle.subResources.length;

    let dirtySet = dirtyFieldsByRow.get(target.rowResPath);
    if (!dirtySet) {
      dirtySet = new Set<string>();
      dirtyFieldsByRow.set(target.rowResPath, dirtySet);
    }
    dirtySet.add(applied.dirtyFieldName);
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
    pastedCount,
    skippedCount,
    clonedSubResourceCount,
    firstErrorReason,
  };
}
