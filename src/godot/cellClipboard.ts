import { isSubclassOrSame } from "./gdParser";
import { getImplicitFieldFallback } from "./dirtyState";
import {
  buildTypedArrayValue,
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
      classes.push(sc ?? ext.type);
    }
  } else if (val.kind === "array" || val.kind === "typed_array") {
    for (const item of val.items) {
      classes.push(...resolveValueResourceClasses(doc, item, index));
    }
  }
  return classes;
}

export interface CellClipboardMetadata {
  fieldKind: GdFieldKind;
  rawType: string;
  elementKind?: GdFieldKind;
  elementRawType?: string;
  resourceType?: string;
  enumRef?: string;
  inlineEnumSignature?: string;
  valueKind: TresValue["kind"];
  /** Resolved concrete class(es) for sub_resource / ext_resource / array[resource] */
  actualResourceClasses: string[];
  hasNullValue: boolean;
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
          valueKind: "dict",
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
          valueKind: "array",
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

  return {
    meta: {
      fieldKind: field.kind,
      rawType: field.rawType,
      elementKind: field.elementKind,
      elementRawType: field.elementRawType,
      resourceType: field.resourceType,
      enumRef: field.enumRef,
      inlineEnumSignature: getInlineEnumSignature(field.inlineEnumOptions),
      valueKind: effectiveVal.kind,
      actualResourceClasses,
      hasNullValue: effectiveVal.kind === "null",
    },
    bundle,
    sourceFileName,
    sourceFieldName: field.name,
  };
}

export interface PasteCompatibilityResult {
  compatible: boolean;
  reason?: string;
  promoteIntToFloat?: boolean;
  promoteArrayIntToFloat?: boolean;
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
  index: GdProjectIndex
): PasteCompatibilityResult {
  const src = entry.meta;
  const targetKind = targetField.kind;

  // 1. Dictionary & readonly built-in types
  if (src.fieldKind === "readonly" || targetKind === "readonly") {
    if (isDictionaryRawType(src.rawType) && isDictionaryRawType(targetField.rawType)) {
      if (normalizeRawType(src.rawType) === normalizeRawType(targetField.rawType)) {
        return { compatible: true };
      }
      return {
        compatible: false,
        reason: `字典类型不匹配（${src.rawType} → ${targetField.rawType}）`,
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
      reason: `类型不匹配，无法粘贴（${src.rawType} → ${targetField.rawType}）`,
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
        reason: `类型不匹配，无法粘贴（${src.rawType} → ${targetField.rawType}）`,
      };
    }
    if (!isSameEnumType(src, targetField)) {
      return {
        compatible: false,
        reason: `枚举类型不一致，无法粘贴（${src.rawType} → ${targetField.rawType}）`,
      };
    }
    return { compatible: true };
  }

  if (src.fieldKind === "flags" || targetKind === "flags") {
    if (src.fieldKind !== "flags" || targetKind !== "flags") {
      return {
        compatible: false,
        reason: `类型不匹配，无法粘贴（${src.rawType} → ${targetField.rawType}）`,
      };
    }
    if (!isSameEnumType(src, targetField)) {
      return {
        compatible: false,
        reason: `位标志类型不一致，无法粘贴`,
      };
    }
    return { compatible: true };
  }

  // 4. Typed Arrays
  if (src.fieldKind === "array" || targetKind === "array") {
    if (src.fieldKind !== "array" || targetKind !== "array") {
      return {
        compatible: false,
        reason: `类型不匹配，无法粘贴（${src.rawType} → ${targetField.rawType}）`,
      };
    }

    // int[] -> float[] safe promotion
    if (src.elementKind === "int" && targetField.elementKind === "float") {
      return { compatible: true, promoteArrayIntToFloat: true };
    }

    if (src.elementKind !== targetField.elementKind) {
      return {
        compatible: false,
        reason: `数组元素类型不匹配，无法粘贴（${src.rawType} → ${targetField.rawType}）`,
      };
    }

    if (src.elementKind === "enum") {
      if (!isSameEnumType(src, targetField)) {
        return {
          compatible: false,
          reason: `数组枚举类型不一致，无法粘贴（${src.rawType} → ${targetField.rawType}）`,
        };
      }
      return { compatible: true };
    }

    if (
      src.elementKind === "sub_resource" ||
      src.elementKind === "ext_resource"
    ) {
      if (src.actualResourceClasses.length > 0) {
        const allOk = src.actualResourceClasses.every((clsName) =>
          isResourceTypeCompatible(clsName, targetField.resourceType, index)
        );
        if (!allOk) {
          return {
            compatible: false,
            reason: `数组资源类型不兼容，无法粘贴（${src.rawType} → ${targetField.rawType}）`,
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
          reason: `数组资源类型不兼容，无法粘贴（${src.rawType} → ${targetField.rawType}）`,
        };
      }
      return { compatible: true };
    }

    return { compatible: true };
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
        reason: `资源类型不兼容，无法粘贴（${candidateClasses[0]} → ${targetField.resourceType ?? targetField.rawType}）`,
      };
    }
    return { compatible: true };
  }

  if (src.fieldKind === "ext_resource" && targetKind === "ext_resource") {
    const candidate = src.actualResourceClasses[0] ?? src.resourceType;
    if (!isResourceTypeCompatible(candidate, targetField.resourceType, index)) {
      return {
        compatible: false,
        reason: `外部资源类型不兼容，无法粘贴（${src.rawType} → ${targetField.rawType}）`,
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
      reason: `资源类型不兼容，无法粘贴（${src.rawType} → ${targetField.rawType}）`,
    };
  }

  // 6. All other basic/value types require exact kind match (int, float, bool, String, StringName, file, Vector2, Vector2i, Color)
  if (src.fieldKind === targetKind) {
    return { compatible: true };
  }

  return {
    compatible: false,
    reason: `类型不匹配，无法粘贴（${src.rawType} → ${targetField.rawType}）`,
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
  arrayIndex?: number
): { ok: boolean; reason?: string; dirtyFieldName?: string } {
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
          reason: "该 SubResource 类型不可直接实例化，请从分组标题格创建",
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
      return { ok: false, reason: "无法定位目标子资源" };
    }
    setPropertyInList(sub.properties, targetField.name, importedVal);
    return { ok: true, dirtyFieldName: parentName };
  }

  setPropertyInList(draft.resource.properties, targetField.name, importedVal);
  return { ok: true, dirtyFieldName: targetField.name };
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
  arrayIndex?: number
): PasteCellResult {
  const compat = checkCellPasteCompatibility(entry, targetField, index);
  if (!compat.compatible) {
    return {
      ok: false,
      reason: compat.reason ?? "类型不匹配，无法粘贴",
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
    arrayIndex
  );
  if (!applied.ok || !applied.dirtyFieldName) {
    return {
      ok: false,
      reason: applied.reason ?? "粘贴失败",
    };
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
  let pastedCount = 0;
  let skippedCount = 0;
  let clonedSubResourceCount = 0;
  let firstErrorReason: string | undefined;

  for (const target of targets) {
    const baseDoc = docsByResPath.get(target.rowResPath);
    if (!baseDoc) continue;

    const compat = checkCellPasteCompatibility(
      target.entry,
      target.field,
      index
    );
    if (!compat.compatible) {
      skippedCount++;
      if (!firstErrorReason) {
        firstErrorReason = compat.reason ?? "类型不匹配，无法粘贴";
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
      target.arrayIndex
    );
    if (!applied.ok || !applied.dirtyFieldName) {
      skippedCount++;
      if (!firstErrorReason) {
        firstErrorReason = applied.reason ?? "粘贴失败";
      }
      continue;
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
