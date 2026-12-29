import React, {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FolderOpen,
  GripVertical,
  Languages,
  Lock,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import {
  GdEnumOption,
  GdFieldDef,
  GdProjectIndex,
  TresDocument,
  TresSubResource,
  TresValue,
} from "../godot/types";
import { LocalizationEntry } from "../godot/localizationCsv";
import { formatTresValue } from "../godot/tresSerializer";
import { numericText } from "../godot/numericValue";
import { isFieldValueEqualToDefault } from "../godot/dirtyState";
import {
  buildTypedArrayValue,
  createSubResourceForClass,
  ensureExtResource,
  getSubResourceClassChoices,
  getTwoFieldSubResourceSpec,
  inferExtResourceType,
  resolveSingleSubResourceCellMode,
  resolveSubResourceClass,
  setPropertyInList,
  TwoFieldSubResourceSpec,
} from "../godot/subResourceOps";
import {
  getArrayElementDefaultValue,
  isFlattenableSimpleArrayField,
} from "../godot/flattenedArrayOps";
import { t as i18nT, useI18n } from "../i18n";
import { usePointerListReorder } from "../hooks/usePointerListReorder";
import { RowDensity } from "../types/workspace";
import {
  parseStrictClampedFloat,
  parseStrictFloat,
  parseStrictHexColor,
  parseStrictInt,
} from "../utils/parsedInput";
import {
  computeAnchoredPopoverLayout,
  isInsideOwnedPopover,
} from "../utils/pickerLayout";
import {
  CellUpdateHistoryOptions,
  CoalescedEditFinishMode,
} from "../utils/editHistory";
import { locTooltipAttrs } from "../utils/tooltipAttrs";
import { CellEditCompleteAction, DraftParsedInput } from "./DraftParsedInput";
import { ExtResourcePicker } from "./ExtResourcePicker";
import { LocalizationPopoverAnchorRect } from "./LocalizationPopover";
import { ProjectImageThumb } from "./ProjectImageThumb";
import { TypedDictCell } from "./TypedDictEditor";

const IMAGE_EXTS = [".png", ".svg", ".webp", ".jpg", ".jpeg", ".bmp", ".gif"];
function isImagePath(p: string): boolean {
  const lower = p.toLowerCase();
  return IMAGE_EXTS.some((ext) => lower.endsWith(ext));
}

export type { CellEditCompleteAction };

export type CellValueUpdater =
  | TresValue
  | ((draftDoc: TresDocument) => TresValue);

export interface CellEditRequest {
  mode: "edit" | "replace" | "trigger";
  initialDraft?: string;
  token: number;
}

export interface CellLocalizationContext {
  activeLocale: string | null;
  availableLocales: readonly string[];
  entriesByKey: Readonly<Record<string, LocalizationEntry>>;
  dirtyLocalesByKey: Readonly<Record<string, readonly string[]>>;
  onUpdateTranslation: (
    csvResPath: string,
    rowIndex: number,
    locale: string,
    nextValue: string,
    options?: CellUpdateHistoryOptions
  ) => void;
  onFinishTranslationEdit: (
    mergeKey: string,
    mode: CoalescedEditFinishMode
  ) => void;
  onOpenPopover: (
    rawKey: string,
    isMultiline: boolean,
    anchorRect: LocalizationPopoverAnchorRect
  ) => void;
  onNotify?: (msg: string, isError?: boolean) => void;
}

interface CellEditorProps {
  projectRoot: string | null;
  field: GdFieldDef;
  value: TresValue | undefined;
  doc: TresDocument;
  index: GdProjectIndex;
  /** Optional sibling res:// paths observed in the same column across other rows (helps detect path string arrays even when empty) */
  columnSamplePaths?: string[];
  /** Optional sheet-wide String / StringName dictionary key candidates sorted by frequency */
  dictKeySuggestions?: readonly string[];
  onChange: (updater: CellValueUpdater) => void;
  onMutateDoc?: (mutator: (draft: TresDocument) => void) => void;
  onOpenSubResourceDrawer?: () => void;
  compact?: boolean;
  inlinePair?: boolean;
  rowDensity?: RowDensity;
  /** When true, CellEditor participates in DataGrid two-stage Selected/Editing mode */
  gridManaged?: boolean;
  /** When true (nested inside an unselected composite cell), first single click selects outer cell without focusing/opening */
  deferSubEdit?: boolean;
  isSelected?: boolean;
  isEditing?: boolean;
  editRequest?: CellEditRequest | null;
  onSelectCell?: () => void;
  onRequestEdit?: (
    mode?: "edit" | "replace" | "trigger",
    initialDraft?: string
  ) => void;
  onEditComplete?: (action: CellEditCompleteAction) => void;
  /** When true, displays @export_multiline text in fixed-height top-aligned scrollable mode */
  multilineExpanded?: boolean;
  /** Called on Esc inside an active live-syncing multiline edit session to revert session edits */
  onRevertEdit?: () => void;
  /** Called on normal exit of a live-syncing multiline edit session (unchanged=true allows discarding no-op history) */
  onCommitEditSession?: (unchanged: boolean) => void;
  /** When true, displays real value in a non-editable read-only locked state (e.g. flattened ExtResource sub-field) */
  readOnly?: boolean;
  /** When true, represents a non-existent/null virtual slot (null SubResource child or out-of-bounds Array index): renders completely blank when idle */
  blankVirtual?: boolean;
  /** Optional tooltip shown on read-only blank virtual cells (e.g. abstract SubResource guidance) */
  blankReadOnlyTooltip?: string;
  /** Called when user tries to double-click a read-only blank virtual cell */
  onBlankReadOnlyAttempt?: () => void;
  /** When true on simple Array[T] cells (e.g. flattened Array header), single click only selects; double-click or button opens popover */
  arraySelectOnlyOnClick?: boolean;
  /** When true, creating a SubResource via ExtResourcePicker does not automatically open the right drawer */
  suppressSubResourceDrawerOnCreate?: boolean;
  /** Optional project-level Godot localization context for String/StringName translation preview & in-place CSV editing */
  localization?: CellLocalizationContext;
}

const CELL_FONT_CLS = "text-[length:var(--ts-font-size,12px)]";
const CELL_CHIP_FONT_CLS =
  "text-[length:max(10px,calc(var(--ts-font-size,12px)*0.92))]";
const CELL_AUX_FONT_CLS =
  "text-[length:max(10px,calc(var(--ts-font-size,12px)*0.85))]";

const MUTED_DOT_COLORS = [
  "bg-[#5c85d6]",
  "bg-[#6ba587]",
  "bg-[#9a86c8]",
  "bg-[#c49a5c]",
  "bg-[#c47a7a]",
  "bg-[#6c9fb0]",
];

export function mutedDotClass(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) {
    h = (h * 31 + name.charCodeAt(i)) | 0;
  }
  return MUTED_DOT_COLORS[Math.abs(h) % MUTED_DOT_COLORS.length];
}

export function getEnumOptions(
  field: GdFieldDef,
  index: GdProjectIndex
): GdEnumOption[] {
  if (field.inlineEnumOptions) return field.inlineEnumOptions;
  if (field.enumRef && index.enums[field.enumRef]) {
    return index.enums[field.enumRef].values;
  }
  return [];
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

export function rgbaToHex(r: number, g: number, b: number): string {
  const toHex = (v: number) =>
    Math.round(clamp01(v) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return [
    Number(r.toFixed(4)),
    Number(g.toFixed(4)),
    Number(b.toFixed(4)),
  ];
}

export function shortenClassNameForChip(className: string): string {
  const stripped = className.replace(
    /(SkillAction|Condition|Feature|Modifier)$/,
    ""
  );
  if (stripped.length >= 4 && stripped !== "Resource") {
    return stripped;
  }
  return className;
}

export function summarizeSubResource(
  doc: TresDocument,
  sub: TresSubResource,
  index: GdProjectIndex
): { className: string; summary: string } {
  const cls = resolveSubResourceClass(doc, sub, index);
  const className = cls?.className ?? sub.type;

  const interesting: string[] = [];
  const fieldsToInspect = cls?.allFields ?? [];

  if (fieldsToInspect.length > 0 && fieldsToInspect.length <= 2) {
    for (const fDef of fieldsToInspect) {
      const prop = sub.properties.find((p) => p.key === fDef.name);
      const val = prop?.value ?? fDef.defaultValue;
      if (!val) continue;
      if (fDef.kind === "enum" && val.kind === "int") {
        const opts = getEnumOptions(fDef, index);
        const hit = opts.find((o) => o.value === val.value);
        interesting.push(hit ? hit.name : String(val.value));
      } else if (val.kind === "string" || val.kind === "string_name") {
        if (val.value) interesting.push(val.value.slice(0, 14));
      } else if (val.kind === "int" || val.kind === "float") {
        interesting.push(numericText(val));
      } else if (val.kind === "bool") {
        interesting.push(`${fDef.name}:${val.value ? "✓" : "✗"}`);
      }
    }
    return { className, summary: interesting.join(" · ") };
  }

  const explicitProps = sub.properties.filter(
    (p) => p.key !== "script" && !p.key.startsWith("metadata/")
  );

  for (const prop of explicitProps.slice(0, 2)) {
    const fDef = fieldsToInspect.find((f) => f.name === prop.key);
    let rendered = "";
    if (fDef && fDef.kind === "enum" && prop.value.kind === "int") {
      const enumVal = prop.value.value;
      const opts = getEnumOptions(fDef, index);
      const hit = opts.find((o) => o.value === enumVal);
      rendered = hit ? hit.name : String(enumVal);
    } else if (prop.value.kind === "string" || prop.value.kind === "string_name") {
      rendered = prop.value.value.slice(0, 14);
    } else if (prop.value.kind === "int" || prop.value.kind === "float") {
      rendered = numericText(prop.value);
    } else if (prop.value.kind === "bool") {
      rendered = `${prop.key}:${prop.value.value ? "✓" : "✗"}`;
    } else if (prop.value.kind === "vector2" || prop.value.kind === "vector2i") {
      rendered = `(${prop.value.x},${prop.value.y})`;
    } else if (prop.value.kind === "typed_array" || prop.value.kind === "array") {
      rendered = `${prop.key}[${prop.value.items.length}]`;
    } else if (prop.value.kind === "sub_resource") {
      rendered = `${prop.key}:Sub`;
    }
    if (rendered) interesting.push(rendered);
  }

  if (interesting.length === 0 && fieldsToInspect.length > 0) {
    for (const f of fieldsToInspect.slice(0, 2)) {
      if (f.kind === "enum" && f.defaultValue?.kind === "int") {
        const defVal = f.defaultValue.value;
        const opts = getEnumOptions(f, index);
        const hit = opts.find((o) => o.value === defVal);
        if (hit) interesting.push(hit.name);
      } else if (f.defaultValue?.kind === "int" || f.defaultValue?.kind === "float") {
        interesting.push(numericText(f.defaultValue));
      }
    }
  }

  return {
    className,
    summary: interesting.join(" · "),
  };
}

function getCompactHeightClass(rowDensity: RowDensity): string {
  switch (rowDensity) {
    case "compact":
      return "h-[22px]";
    case "relaxed":
      return "h-[30px]";
    default:
      return "h-[26px]";
  }
}

/**
 * Clean custom enum dropdown:
 * - Closed trigger displays ONLY the clean enum name (e.g. `WOOD`)
 * - Open dropdown menu lists every option with name on left and numeric value on right
 */
export interface CompactEnumSelectProps {
  options: GdEnumOption[];
  value: number;
  isImplicitDefault: boolean;
  compact: boolean;
  minimalChevron?: boolean;
  controlH: string;
  fontCls: string;
  onChange: (nextVal: number) => void;
  triggerOpenToken?: number;
  onTriggerClick?: () => void;
  deferOpenUntilSelected?: boolean;
  /** When true (main DataGrid enum cells), splits trigger into select-first text zone + quick-open w-6 arrow zone */
  splitTrigger?: boolean;
  /** Whether the hosting grid cell is currently single-selected (used with splitTrigger) */
  isSelected?: boolean;
  /** Optional parent popover ID so nested portals are not treated as outside clicks */
  ownerPopoverId?: string;
  /** Immediately open the dropdown when mounted (used for triggered blank virtual cells) */
  autoOpenOnMount?: boolean;
  /** Notified whenever the dropdown opens or closes */
  onOpenChange?: (open: boolean) => void;
  /** Enum integer values that are disabled (e.g. already-used dictionary keys) */
  disabledValues?: ReadonlySet<number>;
}

export const CompactEnumSelect: React.FC<CompactEnumSelectProps> = ({
  options,
  value,
  isImplicitDefault,
  compact,
  minimalChevron = false,
  controlH,
  fontCls,
  onChange,
  triggerOpenToken = 0,
  onTriggerClick,
  deferOpenUntilSelected = false,
  splitTrigger = false,
  isSelected = false,
  ownerPopoverId,
  autoOpenOnMount = false,
  onOpenChange,
  disabledValues,
}) => {
  const { t } = useI18n();
  const [open, setOpen] = useState(Boolean(autoOpenOnMount));
  const prevOpenRef = useRef(Boolean(autoOpenOnMount));
  useEffect(() => {
    if (open !== prevOpenRef.current) {
      prevOpenRef.current = open;
      onOpenChange?.(open);
    }
  }, [open, onOpenChange]);
  const [highlightIdx, setHighlightIdx] = useState(0);
  const highlightIdxRef = useRef(0);
  highlightIdxRef.current = highlightIdx;
  const triggerRef = useRef<HTMLElement | null>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const lastTriggerTokenRef = useRef(triggerOpenToken);
  const deferredOnMouseDownRef = useRef(false);
  const wasSelectedOnMouseDownRef = useRef(false);
  const [pos, setPos] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    width: number;
    maxHeight: number;
  }>({ top: 0, left: 0, width: 140, maxHeight: 240 });

  useEffect(() => {
    if (triggerOpenToken !== lastTriggerTokenRef.current) {
      lastTriggerTokenRef.current = triggerOpenToken;
      if (triggerOpenToken > 0) {
        const curIdx = options.findIndex((o) => o.value === value);
        setHighlightIdx(curIdx >= 0 ? curIdx : 0);
        setOpen(true);
      }
    }
  }, [triggerOpenToken, options, value]);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const r = triggerRef.current.getBoundingClientRect();
    const viewportW = document.documentElement.clientWidth || window.innerWidth;
    const viewportH =
      document.documentElement.clientHeight || window.innerHeight;
    const width = Math.max(140, r.width);
    const estH = Math.min(240, options.length * 28 + 12);
    const layout = computeAnchoredPopoverLayout(
      { top: r.top, bottom: r.bottom, left: r.left, width: r.width },
      viewportW,
      viewportH,
      {
        width,
        preferredHeight: estH,
        maxHeight: 240,
        minHeight: 96,
        viewportMargin: 8,
        gap: 3,
      }
    );
    setPos({
      top: layout.top,
      bottom: layout.bottom,
      left: layout.left,
      width,
      maxHeight: layout.maxHeight,
    });
  }, [open, options.length]);

  useEffect(() => {
    if (!open) return;
    const curIdx = options.findIndex((o) => o.value === value);
    setHighlightIdx(curIdx >= 0 ? curIdx : 0);
    const onDown = (e: MouseEvent) => {
      if (
        popRef.current &&
        !popRef.current.contains(e.target as Node) &&
        triggerRef.current &&
        !triggerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setOpen(false);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setHighlightIdx((i) =>
          options.length > 0 ? (i + 1) % options.length : 0
        );
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setHighlightIdx((i) =>
          options.length > 0 ? (i - 1 + options.length) % options.length : 0
        );
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        const picked = options[highlightIdxRef.current];
        if (picked && !disabledValues?.has(picked.value)) {
          onChange(picked.value);
          setOpen(false);
        }
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open, options, value, onChange, disabledValues]);

  const currentOpt = options.find((o) => o.value === value);
  const displayLabel = currentOpt ? currentOpt.name : String(value);
  const tooltipText = currentOpt
    ? `${currentOpt.name} (${currentOpt.value})`
    : String(value);

  return (
    <>
      {splitTrigger ? (
        <div
          ref={(el) => {
            triggerRef.current = el;
          }}
          data-tooltip={tooltipText}
          className={`group/enum relative w-full rounded ${fontCls} text-left flex items-stretch overflow-hidden transition-colors ${controlH} ${
            compact
              ? "bg-[#25252a] border border-[#33333b] hover:border-[#44444e]"
              : "bg-[#2a2a2f] border border-[#36363e] hover:border-[#45454f]"
          } ${
            open ? "border-[#5c85d6]" : ""
          } ${isImplicitDefault ? "text-[#71717a]" : "text-[#e4e4e7]"}`}
        >
          {/* Main text hit zone: select-first on click (preserves box-drag & modifier selection); opens on second click / dblclick / F2 */}
          <div
            onMouseDown={(e) => {
              if (
                e.button === 0 &&
                !e.shiftKey &&
                !e.ctrlKey &&
                !e.metaKey
              ) {
                wasSelectedOnMouseDownRef.current = isSelected;
              } else {
                wasSelectedOnMouseDownRef.current = false;
              }
            }}
            onClick={(e) => {
              e.stopPropagation();
              if (e.shiftKey || e.ctrlKey || e.metaKey) return;
              if (
                document.activeElement instanceof HTMLElement &&
                document.activeElement.dataset.imeProxy !== "true"
              ) {
                document.activeElement.blur();
              }
              const wasSelected = wasSelectedOnMouseDownRef.current;
              wasSelectedOnMouseDownRef.current = false;
              if (!wasSelected && e.detail < 2) {
                onTriggerClick?.();
                return;
              }
              onTriggerClick?.();
              if (e.detail >= 2) {
                setOpen(true);
              } else {
                setOpen((v) => !v);
              }
            }}
            onDoubleClick={(e) => {
              e.stopPropagation();
              if (e.shiftKey || e.ctrlKey || e.metaKey) return;
              onTriggerClick?.();
              setOpen(true);
            }}
            className="flex-1 min-w-0 flex items-center pl-1.5 pr-1 select-none cursor-default"
          >
            <span className="truncate flex-1 min-w-0">{displayLabel}</span>
          </div>

          {/* Dedicated right arrow hot zone: selects cell & opens dropdown in one click even when unselected */}
          <button
            type="button"
            tabIndex={-1}
            data-no-cell-select="true"
            aria-label={displayLabel}
            aria-expanded={open}
            onMouseDown={(e) => {
              if (e.button === 0) {
                e.stopPropagation();
              }
            }}
            onClick={(e) => {
              e.stopPropagation();
              e.currentTarget.blur();
              onTriggerClick?.();
              setOpen((v) => !v);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            className={`w-6 h-full shrink-0 flex items-center justify-center border-l transition-colors cursor-pointer ${
              open
                ? "bg-[#2a2f3d] border-[#5c85d6]/50 text-[#7ea1e8]"
                : "border-[#33333b]/70 text-[#71717a] hover:bg-[#32323c] hover:text-[#e4e4e7]"
            }`}
          >
            <ChevronDown className="w-3 h-3 shrink-0" />
          </button>
        </div>
      ) : (
        <button
          ref={(el) => {
            triggerRef.current = el;
          }}
          type="button"
          onMouseDown={(e) => {
            if (deferOpenUntilSelected && e.button === 0 && e.detail === 1) {
              deferredOnMouseDownRef.current = true;
              e.preventDefault();
              e.stopPropagation();
              if (document.activeElement instanceof HTMLElement) {
                document.activeElement.blur();
              }
              onTriggerClick?.();
            } else {
              deferredOnMouseDownRef.current = false;
            }
          }}
          onClick={(e) => {
            e.stopPropagation();
            if (deferredOnMouseDownRef.current) {
              deferredOnMouseDownRef.current = false;
              return;
            }
            onTriggerClick?.();
            setOpen((v) => !v);
          }}
          data-tooltip={tooltipText}
          className={`group/enum relative w-full rounded ${fontCls} text-left flex items-center justify-between gap-1 cursor-pointer transition-colors ${controlH} ${
            compact
              ? minimalChevron
                ? "px-1 bg-[#25252a] border border-[#33333b] hover:border-[#44444e]"
                : "px-1.5 bg-[#25252a] border border-[#33333b] hover:border-[#44444e]"
              : "px-2 bg-[#2a2a2f] border border-[#36363e] hover:border-[#45454f]"
          } ${
            open ? "border-[#5c85d6]" : ""
          } ${isImplicitDefault ? "text-[#71717a]" : "text-[#e4e4e7]"}`}
        >
          <span className="truncate flex-1 min-w-0">{displayLabel}</span>
          {minimalChevron ? (
            <ChevronDown
              className={`w-2.5 h-2.5 text-[#8a8a96] pointer-events-none absolute right-1 top-1/2 -translate-y-1/2 bg-[#25252a]/85 rounded-sm transition-opacity ${
                open
                  ? "opacity-100"
                  : "opacity-0 group-hover/enum:opacity-100 group-focus-visible/enum:opacity-100"
              }`}
            />
          ) : (
            <ChevronDown className="w-3 h-3 text-[#71717a] shrink-0" />
          )}
        </button>
      )}

      {open &&
        createPortal(
          <div
            ref={popRef}
            role="listbox"
            data-popover-open="true"
            data-owner-popover={ownerPopoverId}
            style={{
              top: pos.top,
              bottom: pos.bottom,
              left: pos.left,
              minWidth: pos.width,
              maxHeight: pos.maxHeight,
            }}
            onClick={(e) => e.stopPropagation()}
            className="fixed z-[60] overflow-y-auto rounded-md border border-[#3a3a42] bg-[#1e1e21] shadow-xl shadow-black/60 py-1"
          >
            {options.map((opt, idx) => {
              const selected = opt.value === value;
              const isDisabled = Boolean(
                !selected && disabledValues?.has(opt.value)
              );
              const highlighted = !isDisabled && idx === highlightIdx;
              return (
                <button
                  key={`${opt.name}_${opt.value}`}
                  type="button"
                  disabled={isDisabled}
                  onMouseEnter={() => {
                    if (!isDisabled) setHighlightIdx(idx);
                  }}
                  onClick={() => {
                    if (isDisabled) return;
                    onChange(opt.value);
                    setOpen(false);
                  }}
                  className={`w-full px-2.5 py-1.5 text-left text-xs flex items-center justify-between gap-3 transition-colors ${
                    isDisabled
                      ? "text-[#5c5c68] cursor-not-allowed opacity-55"
                      : highlighted
                      ? "bg-[#2e3444] text-[#f4f4f5]"
                      : selected
                      ? "bg-[#2b2f3a] text-[#f4f4f5] font-medium"
                      : "text-[#d4d4d8] hover:bg-[#2a2a31]"
                  } ${selected ? "font-medium" : ""}`}
                >
                  <span className="truncate">{opt.name}</span>
                  <span className="text-[10px] font-mono tabular-nums text-[#71717a] shrink-0">
                    {isDisabled ? t("cell.enumUsed") : `(${opt.value})`}
                  </span>
                </button>
              );
            })}
            {!currentOpt && (
              <div className="px-2.5 py-1.5 text-xs text-[#e58585] flex items-center justify-between">
                <span>{t("common.unknown")}</span>
                <span className="text-[10px] font-mono tabular-nums">({value})</span>
              </div>
            )}
          </div>,
          document.body
        )}
    </>
  );
};

function isNumericField(f: GdFieldDef): boolean {
  return f.kind === "int" || f.kind === "float";
}

function getTwoFieldSlotClasses(
  fieldA: GdFieldDef,
  fieldB: GdFieldDef
): [string, string] {
  const aNum = isNumericField(fieldA);
  const bNum = isNumericField(fieldB);
  if (!aNum && bNum) {
    return ["flex-1 min-w-0", "w-[46px] min-w-0 shrink-0"];
  }
  if (aNum && !bNum) {
    return ["w-[46px] min-w-0 shrink-0", "flex-1 min-w-0"];
  }
  return ["flex-1 min-w-0", "flex-1 min-w-0"];
}

function shouldFlipFloatingActionsTop(el: HTMLElement | null): boolean {
  if (!el) return false;
  const rect = el.getBoundingClientRect();
  const scrollParent = el.closest("[data-grid-scroll]");
  const bottomBound = scrollParent
    ? scrollParent.getBoundingClientRect().bottom
    : window.innerHeight;
  return bottomBound - rect.bottom < 36;
}

/**
 * Inline single 2-field SubResource editor (e.g. FaithCost):
 * - Zero permanent chrome width; hover floats `×` at row end and compact `[>]` pill at bottom/top-right.
 */
interface SingleTwoFieldInlineEditorProps {
  projectRoot: string | null;
  field: GdFieldDef;
  spec: TwoFieldSubResourceSpec;
  sub: TresSubResource | undefined;
  doc: TresDocument;
  index: GdProjectIndex;
  controlH: string;
  rowDensity: RowDensity;
  onMutateDoc: (mutator: (draft: TresDocument) => void) => void;
  onOpenSubResourceDrawer?: () => void;
  onSelectCell?: () => void;
  deferSubEdit?: boolean;
}

const SingleTwoFieldInlineEditor: React.FC<SingleTwoFieldInlineEditorProps> = ({
  projectRoot,
  field,
  spec,
  sub,
  doc,
  index,
  controlH,
  rowDensity,
  onMutateDoc,
  onOpenSubResourceDrawer,
  onSelectCell,
  deferSubEdit = false,
}) => {
  const { t } = useI18n();
  const rootRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState(false);
  const [flipTop, setFlipTop] = useState(false);

  if (!sub) {
    return (
      <div className={`w-full flex items-center justify-end gap-0.5 ${controlH} px-1`}>
        <button
          type="button"
          data-tooltip={t("common.add")}
          onClick={(e) => {
            e.stopPropagation();
            onSelectCell?.();
            onMutateDoc((draft) => {
              const created = createSubResourceForClass(
                draft,
                spec.cls.className,
                index
              );
              setPropertyInList(draft.resource.properties, field.name, {
                kind: "sub_resource",
                id: created.id,
              });
            });
          }}
          className="p-0.5 rounded text-[#8a8a96] hover:text-[#e4e4e7] hover:bg-[#2f2f38] opacity-0 group-hover/cell:opacity-100 transition-opacity"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          data-tooltip={t("cell.inspectInDrawer")}
          onClick={(e) => {
            e.stopPropagation();
            onSelectCell?.();
            onOpenSubResourceDrawer?.();
          }}
          className="p-0.5 rounded text-[#71717a] hover:text-[#e4e4e7] hover:bg-[#2f2f38] opacity-0 group-hover/cell:opacity-100 transition-opacity"
        >
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
      </div>
    );
  }

  const propA = sub.properties.find((p) => p.key === spec.fieldA.name);
  const propB = sub.properties.find((p) => p.key === spec.fieldB.name);
  const [slotACls, slotBCls] = getTwoFieldSlotClasses(spec.fieldA, spec.fieldB);

  const updateSubField = (propKey: string, updater: CellValueUpdater) => {
    onMutateDoc((draft) => {
      const targetSub = draft.subResources.find((s) => s.id === sub.id);
      if (!targetSub) return;
      const nextVal = typeof updater === "function" ? updater(draft) : updater;
      setPropertyInList(targetSub.properties, propKey, nextVal);
    });
  };

  return (
    <div
      ref={rootRef}
      onMouseEnter={() => {
        setFlipTop(shouldFlipFloatingActionsTop(rootRef.current));
        setHovered(true);
      }}
      onMouseLeave={() => setHovered(false)}
      className="group/item relative w-full min-w-0 flex items-center"
    >
      <div
        onClick={(e) => {
          e.stopPropagation();
          onSelectCell?.();
        }}
        className="flex items-center gap-1 flex-1 min-w-0"
      >
        <div className={slotACls}>
          <CellEditor
            projectRoot={projectRoot}
            field={spec.fieldA}
            value={propA?.value}
            doc={doc}
            index={index}
            compact
            inlinePair
            rowDensity={rowDensity}
            deferSubEdit={deferSubEdit}
            onSelectCell={onSelectCell}
            onChange={(upd) => updateSubField(spec.fieldA.name, upd)}
          />
        </div>
        <div className={slotBCls}>
          <CellEditor
            projectRoot={projectRoot}
            field={spec.fieldB}
            value={propB?.value}
            doc={doc}
            index={index}
            compact
            inlinePair
            rowDensity={rowDensity}
            deferSubEdit={deferSubEdit}
            onSelectCell={onSelectCell}
            onChange={(upd) => updateSubField(spec.fieldB.name, upd)}
          />
        </div>
      </div>

      <button
        type="button"
        data-tooltip={t("common.clear")}
        onClick={(e) => {
          e.stopPropagation();
          onSelectCell?.();
          setHovered(false);
          onMutateDoc((draft) => {
            setPropertyInList(draft.resource.properties, field.name, {
              kind: "null",
            });
          });
        }}
        className="absolute right-0.5 top-1/2 -translate-y-1/2 z-[5] w-4 h-4 rounded flex items-center justify-center bg-[#23232a]/90 text-[#8a8a96] hover:text-[#f08c8c] hover:bg-[#35262a] opacity-0 pointer-events-none group-hover/item:opacity-100 group-hover/item:pointer-events-auto transition-opacity"
      >
        <X className="w-2.5 h-2.5" />
      </button>

      {hovered && onOpenSubResourceDrawer && (
        <div
          onClick={(e) => e.stopPropagation()}
          className={`absolute right-0 z-[9] flex items-center rounded border border-[#3d3d47] bg-[#1d1d22] shadow-lg shadow-black/60 overflow-hidden ${
            flipTop ? "bottom-[calc(100%-1px)]" : "top-[calc(100%-1px)]"
          }`}
        >
          <button
            type="button"
            data-tooltip={t("cell.inspectInDrawer")}
            onClick={(e) => {
              e.stopPropagation();
              onSelectCell?.();
              onOpenSubResourceDrawer();
            }}
            className="h-[20px] px-1.5 flex items-center justify-center text-[#8a8a96] hover:text-[#f4f4f5] hover:bg-[#2d2d36] transition-colors"
          >
            <ChevronRight className="w-3 h-3" />
          </button>
        </div>
      )}
    </div>
  );
};

/**
 * Inline 2-field SubResource array editor using Pointer Events for WebView2-safe drag-to-reorder.
 */
interface TwoFieldInlineArrayEditorProps {
  projectRoot: string | null;
  field: GdFieldDef;
  spec: TwoFieldSubResourceSpec;
  items: TresValue[];
  doc: TresDocument;
  index: GdProjectIndex;
  controlH: string;
  rowDensity: RowDensity;
  onMutateDoc: (mutator: (draft: TresDocument) => void) => void;
  onOpenSubResourceDrawer?: () => void;
  onSelectCell?: () => void;
  deferSubEdit?: boolean;
}

const TwoFieldInlineArrayEditor: React.FC<TwoFieldInlineArrayEditorProps> = ({
  projectRoot,
  field,
  spec,
  items,
  doc,
  index,
  controlH,
  rowDensity,
  onMutateDoc,
  onOpenSubResourceDrawer,
  onSelectCell,
  deferSubEdit = false,
}) => {
  const { t } = useI18n();
  const rootRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState(false);
  const [flipTop, setFlipTop] = useState(false);

  const handleQuickAppend = (e: React.MouseEvent) => {
    e.stopPropagation();
    onSelectCell?.();
    onMutateDoc((draft) => {
      const created = createSubResourceForClass(draft, spec.cls.className, index);
      const curProp = draft.resource.properties.find((p) => p.key === field.name);
      const curItems =
        curProp?.value.kind === "typed_array" || curProp?.value.kind === "array"
          ? [...curProp.value.items]
          : [];
      curItems.push({ kind: "sub_resource", id: created.id });
      const typedVal = buildTypedArrayValue(draft, field, curItems, index);
      setPropertyInList(draft.resource.properties, field.name, typedVal);
    });
  };

  const handleQuickDelete = (e: React.MouseEvent, targetIdx: number) => {
    e.stopPropagation();
    onSelectCell?.();
    if (items.length <= 1) setHovered(false);
    onMutateDoc((draft) => {
      const curProp = draft.resource.properties.find((p) => p.key === field.name);
      const curItems =
        curProp?.value.kind === "typed_array" || curProp?.value.kind === "array"
          ? curProp.value.items.filter((_, i) => i !== targetIdx)
          : [];
      const typedVal = buildTypedArrayValue(draft, field, curItems, index);
      setPropertyInList(draft.resource.properties, field.name, typedVal);
    });
  };

  const handleReorder = (fromIdx: number, toIdx: number) => {
    onMutateDoc((draft) => {
      const curProp = draft.resource.properties.find((p) => p.key === field.name);
      const curItems =
        curProp?.value.kind === "typed_array" || curProp?.value.kind === "array"
          ? [...curProp.value.items]
          : [];
      if (
        fromIdx < 0 ||
        toIdx < 0 ||
        fromIdx >= curItems.length ||
        toIdx >= curItems.length
      ) {
        return;
      }
      const [moved] = curItems.splice(fromIdx, 1);
      curItems.splice(toIdx, 0, moved);
      const typedVal = buildTypedArrayValue(draft, field, curItems, index);
      setPropertyInList(draft.resource.properties, field.name, typedVal);
    });
  };

  const reorder = usePointerListReorder(items.length, handleReorder);
  const [slotACls, slotBCls] = getTwoFieldSlotClasses(spec.fieldA, spec.fieldB);

  if (items.length === 0) {
    return (
      <div className={`w-full flex items-center justify-end gap-0.5 ${controlH} px-1`}>
        <button
          type="button"
          tabIndex={-1}
          data-no-cell-select="true"
          data-tooltip={t("common.add")}
          onMouseDown={(e) => {
            if (e.button === 0) e.stopPropagation();
          }}
          onClick={handleQuickAppend}
          onDoubleClick={(e) => e.stopPropagation()}
          className="p-0.5 rounded text-[#8a8a96] hover:text-[#e4e4e7] hover:bg-[#2f2f38] opacity-0 group-hover/cell:opacity-100 transition-opacity"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          tabIndex={-1}
          data-no-cell-select="true"
          data-tooltip={t("cell.inspectInDrawer")}
          onMouseDown={(e) => {
            if (e.button === 0) e.stopPropagation();
          }}
          onClick={(e) => {
            e.stopPropagation();
            e.currentTarget.blur();
            onSelectCell?.();
            onOpenSubResourceDrawer?.();
          }}
          onDoubleClick={(e) => e.stopPropagation()}
          className="p-0.5 rounded text-[#71717a] hover:text-[#e4e4e7] hover:bg-[#2f2f38] opacity-0 group-hover/cell:opacity-100 transition-opacity"
        >
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      onMouseEnter={() => {
        setFlipTop(shouldFlipFloatingActionsTop(rootRef.current));
        setHovered(true);
      }}
      onMouseLeave={() => setHovered(false)}
      className="relative w-full min-w-0 flex flex-col gap-1"
    >
      {items.map((item, idx) => {
        if (item.kind !== "sub_resource") return null;
        const sub = doc.subResources.find((s) => s.id === item.id);
        if (!sub) return null;

        const propA = sub.properties.find((p) => p.key === spec.fieldA.name);
        const propB = sub.properties.find((p) => p.key === spec.fieldB.name);

        const updateSubField = (propKey: string, updater: CellValueUpdater) => {
          onMutateDoc((draft) => {
            const targetSub = draft.subResources.find((s) => s.id === sub.id);
            if (!targetSub) return;
            const nextVal =
              typeof updater === "function" ? updater(draft) : updater;
            setPropertyInList(targetSub.properties, propKey, nextVal);
          });
        };

        const isDragging = reorder.draggingIdx === idx;
        const isDropAbove =
          reorder.draggingIdx !== null &&
          reorder.overIdx === idx &&
          reorder.draggingIdx > idx;
        const isDropBelow =
          reorder.draggingIdx !== null &&
          reorder.overIdx === idx &&
          reorder.draggingIdx < idx;

        return (
          <div
            key={`${item.id}_${idx}`}
            ref={reorder.setItemRef(idx)}
            className={`group/item relative flex items-center w-full min-w-0 rounded transition-colors ${
              isDragging ? "opacity-50 bg-[#2a2d38]" : ""
            } ${
              isDropAbove
                ? "shadow-[inset_0_2px_0_#5c85d6]"
                : isDropBelow
                ? "shadow-[inset_0_-2px_0_#5c85d6]"
                : ""
            }`}
          >
            {items.length > 1 && (
              <span
                data-no-cell-select="true"
                onPointerDown={(e) => reorder.startDrag(idx, e)}
                data-tooltip={t("common.dragToReorder")}
                className={`absolute -left-[6px] top-0 bottom-0 w-[10px] z-[4] flex items-center justify-center rounded-l bg-[#1e1e23]/95 text-[#7a7a88] hover:text-[#e4e4e7] cursor-grab active:cursor-grabbing touch-none transition-opacity ${
                  isDragging
                    ? "opacity-100 pointer-events-auto"
                    : "opacity-0 pointer-events-none group-hover/item:opacity-100 group-hover/item:pointer-events-auto"
                }`}
              >
                <GripVertical className="w-2.5 h-2.5" />
              </span>
            )}

            <div
              onClick={(e) => {
                e.stopPropagation();
                onSelectCell?.();
              }}
              className="flex items-center gap-1 flex-1 min-w-0"
            >
              <div className={slotACls}>
                <CellEditor
                  projectRoot={projectRoot}
                  field={spec.fieldA}
                  value={propA?.value}
                  doc={doc}
                  index={index}
                  compact
                  inlinePair
                  rowDensity={rowDensity}
                  deferSubEdit={deferSubEdit}
                  onSelectCell={onSelectCell}
                  onChange={(upd) => updateSubField(spec.fieldA.name, upd)}
                />
              </div>
              <div className={slotBCls}>
                <CellEditor
                  projectRoot={projectRoot}
                  field={spec.fieldB}
                  value={propB?.value}
                  doc={doc}
                  index={index}
                  compact
                  inlinePair
                  rowDensity={rowDensity}
                  deferSubEdit={deferSubEdit}
                  onSelectCell={onSelectCell}
                  onChange={(upd) => updateSubField(spec.fieldB.name, upd)}
                />
              </div>
            </div>

            <button
              type="button"
              data-tooltip={t("common.delete")}
              onClick={(e) => handleQuickDelete(e, idx)}
              className="absolute right-0.5 top-1/2 -translate-y-1/2 z-[5] w-4 h-4 rounded flex items-center justify-center bg-[#23232a]/90 text-[#8a8a96] hover:text-[#f08c8c] hover:bg-[#35262a] opacity-0 pointer-events-none group-hover/item:opacity-100 group-hover/item:pointer-events-auto transition-opacity"
            >
              <X className="w-2.5 h-2.5" />
            </button>
          </div>
        );
      })}

      {hovered && reorder.draggingIdx === null && (
        <div
          onClick={(e) => e.stopPropagation()}
          className={`absolute right-0 z-[9] flex items-center rounded border border-[#3d3d47] bg-[#1d1d22] shadow-lg shadow-black/60 overflow-hidden ${
            flipTop ? "bottom-[calc(100%-1px)]" : "top-[calc(100%-1px)]"
          }`}
        >
          <button
            type="button"
            data-tooltip={t("common.add")}
            onClick={handleQuickAppend}
            className="h-[20px] px-1.5 flex items-center justify-center text-[#a1a1aa] hover:text-[#f4f4f5] hover:bg-[#2d2d36] transition-colors"
          >
            <Plus className="w-3 h-3" />
          </button>
          <div className="w-px h-3 bg-[#33333c]" />
          <button
            type="button"
            data-tooltip={t("cell.inspectInDrawer")}
            onClick={(e) => {
              e.stopPropagation();
              onSelectCell?.();
              onOpenSubResourceDrawer?.();
            }}
            className="h-[20px] px-1.5 flex items-center justify-center text-[#8a8a96] hover:text-[#f4f4f5] hover:bg-[#2d2d36] transition-colors"
          >
            <ChevronRight className="w-3 h-3" />
          </button>
        </div>
      )}
    </div>
  );
};

/**
 * Anchored popover editor for Array[String | enum | int | float | Vector2i],
 * with Pointer Events drag-to-reorder AND searchable project-file picker for path string arrays.
 */
interface PrimitiveOrPathArrayEditorProps {
  projectRoot: string | null;
  field: GdFieldDef;
  items: TresValue[];
  doc: TresDocument;
  index: GdProjectIndex;
  columnSamplePaths?: string[];
  compact: boolean;
  controlH: string;
  fontCls: string;
  onUpdateItems: (nextItems: TresValue[]) => void;
  onUpdateItemWithDraft?: (
    idx: number,
    updater: CellValueUpdater
  ) => void;
  triggerOpenToken?: number;
  onTriggerClick?: () => void;
  isDefaultValue?: boolean;
  selectOnlyOnClick?: boolean;
  isSelected?: boolean;
  autoOpenOnMount?: boolean;
  onOpenChange?: (open: boolean) => void;
}

const PrimitiveOrPathArrayEditor: React.FC<PrimitiveOrPathArrayEditorProps> = ({
  projectRoot,
  field,
  items,
  doc,
  index,
  columnSamplePaths = [],
  compact,
  controlH,
  fontCls,
  onUpdateItems,
  onUpdateItemWithDraft,
  triggerOpenToken = 0,
  onTriggerClick,
  isDefaultValue = false,
  selectOnlyOnClick = false,
  isSelected = false,
  autoOpenOnMount = false,
  onOpenChange,
}) => {
  const { t } = useI18n();
  const popoverId = useId();
  const [open, setOpen] = useState(Boolean(autoOpenOnMount));
  const prevOpenRef = useRef(Boolean(autoOpenOnMount));
  useEffect(() => {
    if (open !== prevOpenRef.current) {
      prevOpenRef.current = open;
      onOpenChange?.(open);
    }
  }, [open, onOpenChange]);
  const lastTriggerTokenRef = useRef(triggerOpenToken);
  useEffect(() => {
    if (triggerOpenToken !== lastTriggerTokenRef.current) {
      lastTriggerTokenRef.current = triggerOpenToken;
      if (triggerOpenToken > 0) setOpen(true);
    }
  }, [triggerOpenToken]);
  const triggerRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    maxHeight: number;
  }>({ top: 0, left: 0, maxHeight: 380 });

  // Path-picker state inside popover (for res:// string arrays)
  const [pickingForIdx, setPickingForIdx] = useState<number | "new" | null>(null);
  const [fileQuery, setFileQuery] = useState("");
  const [showAllProjectFiles, setShowAllProjectFiles] = useState(false);
  const [manualTextRows, setManualTextRows] = useState<Record<number, boolean>>({});
  const searchInputRef = useRef<HTMLInputElement>(null);

  const enumOpts =
    field.elementKind === "enum" ? getEnumOptions(field, index) : [];

  const allResPathsInContext = useMemo(() => {
    const paths: string[] = [];
    for (const it of items) {
      if (it.kind === "string" && it.value.startsWith("res://")) {
        paths.push(it.value);
      }
    }
    for (const p of columnSamplePaths) {
      if (p.startsWith("res://")) paths.push(p);
    }
    return paths;
  }, [items, columnSamplePaths]);

  const isPathStringArray = useMemo(() => {
    if (field.elementKind !== "String") return false;
    if (field.fileFilters && field.fileFilters.length > 0) return true;
    if (allResPathsInContext.length > 0) return true;
    return false;
  }, [field.elementKind, field.fileFilters, allResPathsInContext]);

  // Preferred directory & extension inferred from existing res:// items or filters
  const { preferredDirs, preferredExts } = useMemo(() => {
    const dirs = new Set<string>();
    const exts = new Set<string>();
    for (const p of allResPathsInContext) {
      const slash = p.lastIndexOf("/");
      if (slash > 6) dirs.add(p.slice(0, slash + 1).toLowerCase());
      const dot = p.lastIndexOf(".");
      if (dot > slash) exts.add(p.slice(dot).toLowerCase());
    }
    if (field.fileFilters) {
      for (const f of field.fileFilters) {
        const clean = f.trim().toLowerCase();
        if (clean.startsWith("*.")) exts.add(clean.slice(1));
      }
    }
    return { preferredDirs: dirs, preferredExts: exts };
  }, [allResPathsInContext, field.fileFilters]);

  const fileCandidates = useMemo(() => {
    if (pickingForIdx === null) return [];
    let list = index.projectFiles;
    if (!showAllProjectFiles && preferredExts.size > 0) {
      list = list.filter((p) => {
        const lower = p.toLowerCase();
        for (const ext of preferredExts) {
          if (lower.endsWith(ext)) return true;
        }
        return false;
      });
    }
    const q = fileQuery.trim().toLowerCase();
    if (q) {
      list = list.filter((p) => p.toLowerCase().includes(q));
    }
    // Sort: same-directory files first, then alphabetical
    return [...list]
      .sort((a, b) => {
        const aDir = a.slice(0, a.lastIndexOf("/") + 1).toLowerCase();
        const bDir = b.slice(0, b.lastIndexOf("/") + 1).toLowerCase();
        const aPref = preferredDirs.has(aDir) ? 0 : 1;
        const bPref = preferredDirs.has(bDir) ? 0 : 1;
        if (aPref !== bPref) return aPref - bPref;
        return a.localeCompare(b);
      })
      .slice(0, 120);
  }, [
    pickingForIdx,
    index.projectFiles,
    showAllProjectFiles,
    preferredExts,
    preferredDirs,
    fileQuery,
  ]);

  const handleReorder = (fromIdx: number, toIdx: number) => {
    if (
      fromIdx === toIdx ||
      fromIdx < 0 ||
      toIdx < 0 ||
      fromIdx >= items.length ||
      toIdx >= items.length
    ) {
      return;
    }
    const next = [...items];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    onUpdateItems(next);
  };

  const reorder = usePointerListReorder(items.length, handleReorder);

  useLayoutEffect(() => {
    if (!open) return;

    const updateLayout = () => {
      if (!triggerRef.current) return;
      const r = triggerRef.current.getBoundingClientRect();
      const viewportW =
        document.documentElement.clientWidth || window.innerWidth;
      const viewportH =
        document.documentElement.clientHeight || window.innerHeight;
      const popW =
        isPathStringArray ||
        field.elementKind === "ext_resource" ||
        field.elementKind === "file" ||
        field.elementKind === "Color"
          ? 360
          : 320;
      const preferredH = pickingForIdx !== null ? 360 : 270;
      const layout = computeAnchoredPopoverLayout(
        { top: r.top, bottom: r.bottom, left: r.left, width: r.width },
        viewportW,
        viewportH,
        {
          width: popW,
          preferredHeight: preferredH,
          maxHeight: 460,
          minHeight: 160,
          viewportMargin: 8,
          gap: 4,
        }
      );
      setPos({
        top: layout.top,
        bottom: layout.bottom,
        left: layout.left,
        maxHeight: layout.maxHeight,
      });
    };

    updateLayout();
    window.addEventListener("resize", updateLayout);
    return () => {
      window.removeEventListener("resize", updateLayout);
    };
  }, [open, isPathStringArray, pickingForIdx, field.elementKind]);

  useEffect(() => {
    if (!open) {
      setPickingForIdx(null);
      setFileQuery("");
      return;
    }

    const onDown = (e: MouseEvent) => {
      if (
        !isInsideOwnedPopover(
          e.target,
          popRef.current,
          triggerRef.current,
          popoverId
        )
      ) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // Let nested CompactEnumSelect dropdown handle Escape first
        if (document.querySelector(`[data-owner-popover="${popoverId}"]`)) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        if (pickingForIdx !== null) {
          setPickingForIdx(null);
        } else {
          setOpen(false);
        }
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open, pickingForIdx, popoverId]);

  useEffect(() => {
    if (pickingForIdx !== null) {
      setTimeout(() => searchInputRef.current?.focus(), 0);
    }
  }, [pickingForIdx]);

  const formatItemChip = (it: TresValue): string => {
    if (field.elementKind === "enum" && it.kind === "int") {
      return (
        enumOpts.find((o) => o.value === it.value)?.name ?? String(it.value)
      );
    }
    if (field.elementKind === "flags" && it.kind === "int") {
      const opts = getEnumOptions(field, index);
      const active = opts.filter((o) => (it.value & o.value) !== 0).map((o) => o.name);
      return active.length > 0 ? active.join("|") : "0";
    }
    if (it.kind === "string" || it.kind === "string_name") {
      return it.value.split("/").pop() || it.value || '""';
    }
    if (it.kind === "bool") return it.value ? "true" : "false";
    if (it.kind === "int" || it.kind === "float") return numericText(it);
    if (it.kind === "vector2" || it.kind === "vector2i") return `(${it.x},${it.y})`;
    if (it.kind === "color") return rgbaToHex(it.r, it.g, it.b).toUpperCase();
    if (it.kind === "ext_resource") {
      const ext = doc.extResources.find((e) => e.id === it.id);
      return ext ? ext.path.split("/").pop() || ext.path : `Ext(${it.id})`;
    }
    if (it.kind === "null") return "null";
    return formatTresValue(it);
  };

  const handleChooseFile = (resPath: string) => {
    if (pickingForIdx === "new") {
      onUpdateItems([...items, { kind: "string", value: resPath }]);
    } else if (typeof pickingForIdx === "number") {
      const next = [...items];
      next[pickingForIdx] = { kind: "string", value: resPath };
      onUpdateItems(next);
    }
    setPickingForIdx(null);
    setFileQuery("");
  };

  const popWidth =
    isPathStringArray ||
    field.elementKind === "ext_resource" ||
    field.elementKind === "file" ||
    field.elementKind === "Color"
      ? 360
      : 320;

  return (
    <div
      ref={triggerRef}
      onClick={
        selectOnlyOnClick
          ? (e) => {
              e.stopPropagation();
              if (e.shiftKey || e.ctrlKey || e.metaKey) return;
              if (
                document.activeElement instanceof HTMLElement &&
                document.activeElement.dataset.imeProxy !== "true"
              ) {
                document.activeElement.blur();
              }
              onTriggerClick?.();
            }
          : undefined
      }
      onDoubleClick={
        selectOnlyOnClick
          ? (e) => {
              e.stopPropagation();
              if (e.shiftKey || e.ctrlKey || e.metaKey) return;
              onTriggerClick?.();
              setOpen(true);
            }
          : undefined
      }
      className="relative flex items-center w-full min-w-0 gap-1"
    >
      {selectOnlyOnClick ? (
        <>
          <div
            className={`flex-1 min-w-0 flex items-center gap-1 px-1 rounded overflow-hidden text-left select-none cursor-default ${controlH}`}
          >
            {items.length > 0 && (
              <div className="flex items-center gap-1 overflow-hidden flex-1 min-w-0">
                <span
                  className={`px-1 py-0.2 rounded bg-[#2c2c33] ${CELL_AUX_FONT_CLS} leading-none font-mono tabular-nums text-[#a1a1aa] shrink-0`}
                >
                  {items.length}
                </span>
                {items.slice(0, 3).map((it, idx) => (
                  <span
                    key={idx}
                    className={`px-1.5 py-0.2 rounded bg-[#25252b] border border-[#34343c] ${
                      isDefaultValue ? "text-[#71717a]" : "text-[#d4d4d8]"
                    } ${CELL_CHIP_FONT_CLS} leading-tight truncate min-w-0 max-w-[110px]`}
                  >
                    {formatItemChip(it)}
                  </span>
                ))}
                {items.length > 3 && (
                  <span
                    className={`${CELL_AUX_FONT_CLS} leading-none font-mono tabular-nums text-[#71717a] shrink-0`}
                  >
                    +{items.length - 3}
                  </span>
                )}
              </div>
            )}
          </div>
          <button
            type="button"
            tabIndex={-1}
            data-no-cell-select="true"
            data-tooltip={t("cell.editArray")}
            aria-label={t("cell.editArray")}
            onMouseDown={(e) => {
              if (e.button === 0) e.stopPropagation();
            }}
            onClick={(e) => {
              e.stopPropagation();
              e.currentTarget.blur();
              onTriggerClick?.();
              setOpen((v) => !v);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            className={`p-0.5 rounded shrink-0 transition-opacity ${
              open
                ? "text-[#7ea1e8] bg-[#2a2f3d] opacity-100"
                : isSelected
                ? "text-[#8a8a96] hover:text-[#e4e4e7] hover:bg-[#303038] opacity-100"
                : "text-[#71717a] hover:text-[#e4e4e7] hover:bg-[#303038] opacity-0 group-hover/cell:opacity-100"
            }`}
          >
            {items.length === 0 ? (
              <Plus className="w-3 h-3" />
            ) : (
              <Pencil className="w-3 h-3" />
            )}
          </button>
        </>
      ) : (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onTriggerClick?.();
            setOpen((v) => !v);
          }}
          className={`w-full flex items-center gap-1 px-1.5 rounded border ${fontCls} overflow-hidden text-left transition-all ${controlH} ${
            items.length === 0
              ? compact
                ? "justify-end border-transparent opacity-0 group-hover/cell:opacity-100 focus:opacity-100 hover:border-[#383842] hover:bg-[#25252b]"
                : "justify-start bg-[#2a2a2f] border-[#36363e] hover:border-[#484852]"
              : compact
              ? "justify-start border-transparent hover:border-[#383842] hover:bg-[#25252b]"
              : "justify-start bg-[#2a2a2f] border-[#36363e] hover:border-[#484852]"
          }`}
        >
          {items.length === 0 ? (
            <Plus className="w-3 h-3 text-[#71717a]" />
          ) : (
            <div className="flex items-center gap-1 overflow-hidden flex-1 min-w-0">
              <span
                className={`px-1 py-0.2 rounded bg-[#2c2c33] ${CELL_AUX_FONT_CLS} leading-none font-mono tabular-nums text-[#a1a1aa] shrink-0`}
              >
                {items.length}
              </span>
              {items.slice(0, 3).map((it, idx) => (
                <span
                  key={idx}
                  className={`px-1.5 py-0.2 rounded bg-[#25252b] border border-[#34343c] ${
                    isDefaultValue ? "text-[#71717a]" : "text-[#d4d4d8]"
                  } ${CELL_CHIP_FONT_CLS} leading-tight truncate min-w-0 max-w-[110px]`}
                >
                  {formatItemChip(it)}
                </span>
              ))}
              {items.length > 3 && (
                <span
                  className={`${CELL_AUX_FONT_CLS} leading-none font-mono tabular-nums text-[#71717a] shrink-0`}
                >
                  +{items.length - 3}
                </span>
              )}
            </div>
          )}
        </button>
      )}

      {open &&
        createPortal(
          <div
            ref={popRef}
            data-popover-open="true"
            style={{
              top: pos.top,
              bottom: pos.bottom,
              left: pos.left,
              width: popWidth,
              maxHeight: pos.maxHeight,
            }}
            className="fixed z-50 rounded-md border border-[#3a3a42] bg-[#1e1e21] shadow-2xl shadow-black/70 p-2.5 flex flex-col gap-2 overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-[#303036] pb-1.5">
              <span className="text-xs font-medium text-[#e4e4e7] font-mono">
                {field.name} ({items.length})
              </span>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="text-[#8a8a96] hover:text-[#e4e4e7]"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Items List with Pointer Events Drag-to-Reorder */}
            {items.length > 0 && (
              <div className="min-h-0 max-h-52 overflow-y-auto flex flex-col gap-1">
                {items.map((it, idx) => {
                  const isDragging = reorder.draggingIdx === idx;
                  const isDropAbove =
                    reorder.draggingIdx !== null &&
                    reorder.overIdx === idx &&
                    reorder.draggingIdx > idx;
                  const isDropBelow =
                    reorder.draggingIdx !== null &&
                    reorder.overIdx === idx &&
                    reorder.draggingIdx < idx;
                  const isManual = !!manualTextRows[idx];

                  return (
                    <div
                      key={idx}
                      ref={reorder.setItemRef(idx)}
                      className={`flex items-center gap-1 rounded py-0.5 ${
                        isDragging ? "opacity-50 bg-[#2a2d38]" : ""
                      } ${
                        isDropAbove
                          ? "shadow-[inset_0_2px_0_#5c85d6]"
                          : isDropBelow
                          ? "shadow-[inset_0_-2px_0_#5c85d6]"
                          : ""
                      }`}
                    >
                      {items.length > 1 && (
                        <span
                          onPointerDown={(e) => reorder.startDrag(idx, e)}
                          data-tooltip={t("common.dragToReorder")}
                          className="text-[#63636e] hover:text-[#b4b4be] cursor-grab active:cursor-grabbing shrink-0 touch-none px-0.5"
                        >
                          <GripVertical className="w-3.5 h-3.5" />
                        </span>
                      )}

                      {field.elementKind === "enum" ? (
                        <div className="flex-1 min-w-0">
                          <CompactEnumSelect
                            options={enumOpts}
                            value={it.kind === "int" ? it.value : 0}
                            isImplicitDefault={false}
                            compact={false}
                            controlH="h-7"
                            fontCls="text-xs"
                            ownerPopoverId={popoverId}
                            onChange={(nextVal) => {
                              const next = [...items];
                              next[idx] = { kind: "int", value: nextVal };
                              onUpdateItems(next);
                            }}
                          />
                        </div>
                      ) : isPathStringArray && !isManual ? (
                        <div className="flex items-center gap-1 flex-1 min-w-0">
                          <button
                            type="button"
                            data-tooltip={it.kind === "string" ? it.value : ""}
                            onClick={() => {
                              setPickingForIdx(pickingForIdx === idx ? null : idx);
                              setFileQuery("");
                            }}
                            className={`flex-1 min-w-0 h-7 px-2 rounded border text-xs text-left flex items-center gap-1.5 transition-colors ${
                              pickingForIdx === idx
                                ? "bg-[#2b2f3a] border-[#5c85d6] text-[#f4f4f5]"
                                : "bg-[#2a2a2f] border-[#36363e] hover:border-[#4b4b56] text-[#e4e4e7]"
                            }`}
                          >
                            <FileCode2 className="w-3.5 h-3.5 text-[#8a8a96] shrink-0" />
                            <span className="truncate">
                              {it.kind === "string" && it.value
                                ? it.value.split("/").pop() ?? it.value
                                : t("cell.chooseFileEllipsis")}
                            </span>
                          </button>
                          <button
                            type="button"
                            data-tooltip={t("cell.manualEditText")}
                            onClick={() =>
                              setManualTextRows((p) => ({ ...p, [idx]: true }))
                            }
                            className="p-1 text-[#71717a] hover:text-[#d4d4d8] rounded shrink-0"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                        </div>
                      ) : field.elementKind === "bool" ? (
                        <label className="flex items-center gap-2 flex-1 min-w-0 h-7 px-2 rounded bg-[#2a2a2f] border border-[#36363e] cursor-pointer text-xs text-[#e4e4e7] select-none">
                          <input
                            type="checkbox"
                            checked={it.kind === "bool" ? it.value : false}
                            onChange={(e) => {
                              const next = [...items];
                              next[idx] = { kind: "bool", value: e.target.checked };
                              onUpdateItems(next);
                            }}
                            className="w-3.5 h-3.5 rounded border-[#45454f] bg-[#2a2a2f] cursor-pointer accent-[#5c85d6]"
                          />
                          <span>{it.kind === "bool" && it.value ? "true" : "false"}</span>
                        </label>
                      ) : field.elementKind === "StringName" ? (
                        <input
                          type="text"
                          value={it.kind === "string_name" ? it.value : ""}
                          onChange={(e) => {
                            const next = [...items];
                            next[idx] = { kind: "string_name", value: e.target.value };
                            onUpdateItems(next);
                          }}
                          className="flex-1 min-w-0 h-7 bg-[#2a2a2f] border border-[#36363e] focus:border-[#5c85d6] rounded px-2 text-xs text-left text-[#e4e4e7] font-mono"
                        />
                      ) : field.elementKind === "file" ? (
                        <div className="flex-1 min-w-0">
                          <ExtResourcePicker
                            projectRoot={projectRoot}
                            currentPath={it.kind === "string" ? it.value : ""}
                            fileFilters={field.fileFilters}
                            index={index}
                            compact={false}
                            ownerPopoverId={popoverId}
                            onSelect={(resPath) => {
                              const next = [...items];
                              next[idx] = { kind: "string", value: resPath ?? "" };
                              onUpdateItems(next);
                            }}
                          />
                        </div>
                      ) : field.elementKind === "ext_resource" ? (
                        <div className="flex-1 min-w-0">
                          <ExtResourcePicker
                            projectRoot={projectRoot}
                            currentPath={(() => {
                              if (it.kind !== "ext_resource") return "";
                              return (
                                doc.extResources.find((e) => e.id === it.id)?.path ??
                                ""
                              );
                            })()}
                            resourceType={field.resourceType}
                            index={index}
                            compact={false}
                            ownerPopoverId={popoverId}
                            onSelect={(resPath) => {
                              if (!resPath) {
                                const next = [...items];
                                next[idx] = { kind: "null" };
                                onUpdateItems(next);
                                return;
                              }
                              const resType = inferExtResourceType(
                                resPath,
                                field.resourceType
                              );
                              if (onUpdateItemWithDraft) {
                                onUpdateItemWithDraft(idx, (draftDoc) => {
                                  const extId = ensureExtResource(
                                    draftDoc,
                                    resPath,
                                    resType,
                                    index
                                  );
                                  return { kind: "ext_resource", id: extId };
                                });
                              }
                            }}
                          />
                        </div>
                      ) : field.elementKind === "Vector2" ||
                        field.elementKind === "Vector2i" ? (
                        <div className="flex items-center gap-1 flex-1 min-w-0">
                          <DraftParsedInput
                            value={
                              it.kind === "vector2" || it.kind === "vector2i"
                                ? it.x
                                : 0
                            }
                            format={String}
                            parse={
                              field.elementKind === "Vector2i"
                                ? parseStrictInt
                                : parseStrictFloat
                            }
                            inputMode={
                              field.elementKind === "Vector2i"
                                ? "numeric"
                                : "decimal"
                            }
                            onCommit={(nx) => {
                              const next = [...items];
                              const y =
                                it.kind === "vector2" || it.kind === "vector2i"
                                  ? it.y
                                  : 0;
                              next[idx] =
                                field.elementKind === "Vector2i"
                                  ? { kind: "vector2i", x: nx, y }
                                  : { kind: "vector2", x: nx, y };
                              onUpdateItems(next);
                            }}
                            className="w-1/2 h-7 bg-[#2a2a2f] border border-[#36363e] focus:border-[#5c85d6] rounded px-2 text-xs font-mono tabular-nums text-left text-[#e4e4e7]"
                          />
                          <DraftParsedInput
                            value={
                              it.kind === "vector2" || it.kind === "vector2i"
                                ? it.y
                                : 0
                            }
                            format={String}
                            parse={
                              field.elementKind === "Vector2i"
                                ? parseStrictInt
                                : parseStrictFloat
                            }
                            inputMode={
                              field.elementKind === "Vector2i"
                                ? "numeric"
                                : "decimal"
                            }
                            onCommit={(ny) => {
                              const next = [...items];
                              const x =
                                it.kind === "vector2" || it.kind === "vector2i"
                                  ? it.x
                                  : 0;
                              next[idx] =
                                field.elementKind === "Vector2i"
                                  ? { kind: "vector2i", x, y: ny }
                                  : { kind: "vector2", x, y: ny };
                              onUpdateItems(next);
                            }}
                            className="w-1/2 h-7 bg-[#2a2a2f] border border-[#36363e] focus:border-[#5c85d6] rounded px-2 text-xs font-mono tabular-nums text-left text-[#e4e4e7]"
                          />
                        </div>
                      ) : field.elementKind === "Color" ? (
                        (() => {
                          const col =
                            it.kind === "color"
                              ? it
                              : { kind: "color" as const, r: 0, g: 0, b: 0, a: 1 };
                          const hex = rgbaToHex(col.r, col.g, col.b);
                          return (
                            <div className="flex items-center gap-1 flex-1 min-w-0">
                              <label className="relative w-5 h-5 rounded border border-[#45454f] shrink-0 cursor-pointer overflow-hidden">
                                <span
                                  className="block w-full h-full"
                                  style={{
                                    backgroundColor: `rgba(${Math.round(
                                      col.r * 255
                                    )}, ${Math.round(col.g * 255)}, ${Math.round(
                                      col.b * 255
                                    )}, ${col.a})`,
                                  }}
                                />
                                <input
                                  type="color"
                                  value={hex}
                                  onChange={(e) => {
                                    const [r, g, b] = hexToRgb(e.target.value);
                                    const next = [...items];
                                    next[idx] = { kind: "color", r, g, b, a: col.a };
                                    onUpdateItems(next);
                                  }}
                                  className="absolute inset-0 opacity-0 cursor-pointer"
                                />
                              </label>
                              <DraftParsedInput<[number, number, number]>
                                value={[col.r, col.g, col.b]}
                                format={([r, g, b]) =>
                                  rgbaToHex(r, g, b).toUpperCase()
                                }
                                parse={parseStrictHexColor}
                                isEqual={(a, b) =>
                                  rgbaToHex(a[0], a[1], a[2]) ===
                                  rgbaToHex(b[0], b[1], b[2])
                                }
                                onCommit={([r, g, b]) => {
                                  const next = [...items];
                                  next[idx] = { kind: "color", r, g, b, a: col.a };
                                  onUpdateItems(next);
                                }}
                                className="flex-1 min-w-0 h-7 bg-[#2a2a2f] border border-[#36363e] focus:border-[#5c85d6] rounded px-1.5 text-xs font-mono tabular-nums text-left text-[#e4e4e7]"
                              />
                              <DraftParsedInput
                                value={Number(col.a.toFixed(2))}
                                format={String}
                                parse={(raw) => parseStrictClampedFloat(raw, 0, 1)}
                                isEqual={(a, b) => Math.abs(a - b) < 1e-6}
                                inputMode="decimal"
                                onCommit={(a) => {
                                  const next = [...items];
                                  next[idx] = {
                                    kind: "color",
                                    r: col.r,
                                    g: col.g,
                                    b: col.b,
                                    a,
                                  };
                                  onUpdateItems(next);
                                }}
                                className="w-12 shrink-0 h-7 bg-[#2a2a2f] border border-[#36363e] focus:border-[#5c85d6] rounded px-1.5 text-xs font-mono tabular-nums text-left text-[#e4e4e7]"
                              />
                            </div>
                          );
                        })()
                      ) : field.elementKind === "String" ? (
                        <input
                          type="text"
                          value={it.kind === "string" ? it.value : ""}
                          onChange={(e) => {
                            const next = [...items];
                            next[idx] = { kind: "string", value: e.target.value };
                            onUpdateItems(next);
                          }}
                          className="flex-1 min-w-0 h-7 bg-[#2a2a2f] border border-[#36363e] focus:border-[#5c85d6] rounded px-2 text-xs text-left text-[#e4e4e7] font-mono"
                        />
                      ) : (
                        <DraftParsedInput
                          value={
                            it.kind === "int" || it.kind === "float" ? it.value : 0
                          }
                          format={() => numericText(it)}
                          parse={
                            field.elementKind === "float"
                              ? parseStrictFloat
                              : parseStrictInt
                          }
                          inputMode={
                            field.elementKind === "float" ? "decimal" : "numeric"
                          }
                          onCommit={(v) => {
                            const next = [...items];
                            next[idx] =
                              field.elementKind === "float"
                                ? { kind: "float", value: v }
                                : { kind: "int", value: v };
                            onUpdateItems(next);
                          }}
                          className="flex-1 h-7 bg-[#2a2a2f] border border-[#36363e] focus:border-[#5c85d6] rounded px-2 text-xs font-mono tabular-nums text-left text-[#e4e4e7]"
                        />
                      )}

                      <button
                        type="button"
                        data-tooltip={t("common.delete")}
                        onClick={() =>
                          onUpdateItems(items.filter((_, i) => i !== idx))
                        }
                        className="p-1 text-[#71717a] hover:text-[#e58585] rounded shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Inline Project File Search Picker for Path String Arrays */}
            {pickingForIdx !== null && (
              <div className="rounded border border-[#383842] bg-[#18181b] overflow-hidden flex flex-col">
                <div className="p-1.5 border-b border-[#303036] flex items-center gap-1.5 bg-[#222226]">
                  <Search className="w-3.5 h-3.5 text-[#71717a] shrink-0" />
                  <input
                    ref={searchInputRef}
                    value={fileQuery}
                    onChange={(e) => setFileQuery(e.target.value)}
                    placeholder={t("cell.searchProjectFiles")}
                    className="w-full bg-transparent text-xs text-[#e4e4e7] placeholder-[#71717a] text-left"
                  />
                  {preferredExts.size > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowAllProjectFiles((v) => !v)}
                      className={`text-[10px] px-1.5 py-0.5 rounded border shrink-0 ${
                        showAllProjectFiles
                          ? "bg-[#2e3240] border-[#5c85d6]/60 text-[#d4d8e8]"
                          : "bg-[#2a2a2f] border-[#383840] text-[#a1a1aa]"
                      }`}
                    >
                      {showAllProjectFiles
                        ? t("common.all")
                        : Array.from(preferredExts).join(",")}
                    </button>
                  )}
                </div>
                <div className="max-h-44 overflow-y-auto py-1">
                  {fileCandidates.length === 0 ? (
                    <div className="px-3 py-3 text-center text-xs text-[#71717a]">
                      {t("cell.noMatchingFiles")}
                    </div>
                  ) : (
                    fileCandidates.map((resPath) => {
                      const shortName = resPath.split("/").pop() ?? resPath;
                      const dir = resPath.slice(
                        6,
                        resPath.length - shortName.length
                      );
                      return (
                        <button
                          key={resPath}
                          type="button"
                          onClick={() => handleChooseFile(resPath)}
                          className="w-full px-2.5 py-1.5 text-left text-xs hover:bg-[#2a2a31] text-[#d4d4d8] flex flex-col"
                        >
                          <span className="font-medium truncate">
                            {shortName}
                          </span>
                          <span className="text-[10px] text-[#71717a] truncate flex items-center gap-1">
                            <FolderOpen className="w-2.5 h-2.5 shrink-0" />
                            {dir || "/"}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}

            {/* Add Footer */}
            {isPathStringArray ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setPickingForIdx(pickingForIdx === "new" ? null : "new");
                    setFileQuery("");
                  }}
                  className="flex-1 flex items-center justify-center gap-1.5 h-7 rounded bg-[#2a2a2f] border border-[#3a3a42] text-[#e4e4e7] hover:bg-[#32323a] text-xs font-medium whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {t("cell.pickFileToAdd")}
                </button>
                <button
                  type="button"
                  data-tooltip={t("cell.manualPathTooltip")}
                  onClick={() => {
                    const nextIdx = items.length;
                    setManualTextRows((p) => ({ ...p, [nextIdx]: true }));
                    onUpdateItems([...items, { kind: "string", value: "" }]);
                  }}
                  className="h-7 px-2 rounded bg-[#242429] border border-[#34343c] text-[#a1a1aa] hover:text-[#e4e4e7] text-xs whitespace-nowrap"
                >
                  {t("cell.manualShort")}
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    const newItem = getArrayElementDefaultValue(field, index);
                    onUpdateItems([...items, newItem]);
                  }}
                  className="flex-1 flex items-center justify-center gap-1.5 h-7 rounded bg-[#2a2a2f] border border-[#3a3a42] text-[#d4d4d8] hover:bg-[#32323a] text-xs font-medium whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {t("common.add")}
                </button>
                {field.elementKind === "String" && (
                  <button
                    type="button"
                    data-tooltip={t("cell.pickFromProjectTooltip")}
                    onClick={() => {
                      setPickingForIdx(pickingForIdx === "new" ? null : "new");
                      setFileQuery("");
                    }}
                    className="h-7 px-2 rounded bg-[#242429] border border-[#34343c] text-[#a1a1aa] hover:text-[#e4e4e7] text-xs flex items-center gap-1 whitespace-nowrap"
                  >
                    <FileCode2 className="w-3 h-3" />
                    {t("cell.fileShort")}
                  </button>
                )}
              </div>
            )}
          </div>,
          document.body
        )}
    </div>
  );
};

function formatMultilineCellPreview(val: string): string {
  return val.replace(/\r?\n/g, " ↵ ");
}

interface InPlaceMultilineTextareaProps {
  value: string;
  initialDraft?: string;
  startedBlank?: boolean;
  fontCls: string;
  onLiveChange: (nextValue: string) => void;
  onRevertEdit?: () => void;
  onCommitEditSession?: (unchanged: boolean) => void;
  onEditComplete?: (action: CellEditCompleteAction) => void;
}

const InPlaceMultilineTextarea: React.FC<InPlaceMultilineTextareaProps> = ({
  value,
  initialDraft,
  startedBlank = false,
  fontCls,
  onLiveChange,
  onRevertEdit,
  onCommitEditSession,
  onEditComplete,
}) => {
  const initialValueRef = useRef(value);
  const startedBlankRef = useRef(startedBlank);
  const [draft, setDraft] = useState(() =>
    initialDraft !== undefined ? initialDraft : value
  );
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const [hasLocalEdit, setHasLocalEdit] = useState(() =>
    Boolean(initialDraft !== undefined && initialDraft.length > 0)
  );
  const lastSyncedRef = useRef(value);
  const hasSyncedRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composingRef = useRef(false);
  const skipNextBlurRef = useRef(false);
  const doneRef = useRef(false);
  const isDraftClean =
    !hasLocalEdit && !hasSyncedRef.current && draft === initialValueRef.current;

  const syncLiveValue = (raw: string): string => {
    const normalized = raw.replace(/\r\n/g, "\n");
    if (normalized !== lastSyncedRef.current) {
      lastSyncedRef.current = normalized;
      hasSyncedRef.current = true;
      onLiveChange(normalized);
    }
    return normalized;
  };

  useEffect(() => {
    const el = textareaRef.current;
    if (el) {
      el.focus({ preventScroll: true });
      const len = el.value.length;
      try {
        el.setSelectionRange(len, len);
      } catch {
        // Ignore selection range errors
      }
      el.scrollTop = el.scrollHeight;
    }
    if (initialDraft !== undefined && initialDraft.length > 0) {
      syncLiveValue(initialDraft);
    }
    // Only run once when mounting this edit session
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const finishNormally = (action: CellEditCompleteAction) => {
    if (doneRef.current) return;
    doneRef.current = true;
    const normalized = syncLiveValue(draftRef.current);
    if (startedBlankRef.current && normalized === "") {
      if (hasSyncedRef.current) {
        onRevertEdit?.();
      }
      onEditComplete?.(action);
      return;
    }
    onCommitEditSession?.(normalized === initialValueRef.current);
    onEditComplete?.(action);
  };

  const cancelAndRevert = () => {
    if (doneRef.current) return;
    doneRef.current = true;
    onRevertEdit?.();
    onEditComplete?.("escape");
  };

  return (
    <textarea
      ref={textareaRef}
      data-draft-input="true"
      data-draft-clean={isDraftClean ? "true" : undefined}
      data-multiline-inline="true"
      spellCheck={false}
      value={draft}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onChange={(e) => {
        const next = e.target.value;
        setHasLocalEdit(true);
        draftRef.current = next;
        setDraft(next);
        if (!composingRef.current) {
          syncLiveValue(next);
        }
      }}
      onCompositionStart={() => {
        composingRef.current = true;
      }}
      onCompositionEnd={(e) => {
        composingRef.current = false;
        const next = e.currentTarget.value;
        setHasLocalEdit(true);
        draftRef.current = next;
        setDraft(next);
        syncLiveValue(next);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          if (composingRef.current || e.nativeEvent.isComposing) return;
          e.preventDefault();
          e.stopPropagation();
          e.nativeEvent.stopImmediatePropagation();
          if ((e.ctrlKey || e.metaKey) && !e.altKey) {
            const el = e.currentTarget;
            const start = el.selectionStart ?? draftRef.current.length;
            const end = el.selectionEnd ?? start;
            const nextVal =
              draftRef.current.slice(0, start) +
              "\n" +
              draftRef.current.slice(end);
            setHasLocalEdit(true);
            draftRef.current = nextVal;
            setDraft(nextVal);
            syncLiveValue(nextVal);
            window.requestAnimationFrame(() => {
              if (textareaRef.current) {
                textareaRef.current.setSelectionRange(start + 1, start + 1);
                if (start + 1 === nextVal.length) {
                  textareaRef.current.scrollTop =
                    textareaRef.current.scrollHeight;
                }
              }
            });
            return;
          }
          skipNextBlurRef.current = true;
          finishNormally(e.shiftKey ? "shift-enter" : "enter");
          textareaRef.current?.blur();
          return;
        }
        if (e.key === "Escape") {
          if (composingRef.current || e.nativeEvent.isComposing) return;
          e.preventDefault();
          e.stopPropagation();
          e.nativeEvent.stopImmediatePropagation();
          skipNextBlurRef.current = true;
          cancelAndRevert();
          textareaRef.current?.blur();
          return;
        }
        if (e.key === "Tab") {
          if (composingRef.current || e.nativeEvent.isComposing) return;
          e.preventDefault();
          e.stopPropagation();
          e.nativeEvent.stopImmediatePropagation();
          skipNextBlurRef.current = true;
          finishNormally(e.shiftKey ? "shift-tab" : "tab");
          textareaRef.current?.blur();
        }
      }}
      onBlur={() => {
        composingRef.current = false;
        if (skipNextBlurRef.current) {
          skipNextBlurRef.current = false;
          return;
        }
        finishNormally("blur");
      }}
      className={`block w-full h-[100px] px-1.5 py-1.5 rounded bg-[#2a2a2f] border border-[#5c85d6]/80 ${fontCls} text-left text-[#e4e4e7] leading-[1.5] resize-none overflow-y-auto overflow-x-hidden whitespace-pre-wrap break-words ts-thin-scrollbar`}
    />
  );
};

const MissingLocaleEditGuard: React.FC<{
  csvFileName: string;
  activeLocale: string;
  onNotify?: (msg: string, isError?: boolean) => void;
  onEditComplete?: (action: CellEditCompleteAction) => void;
}> = ({ csvFileName, activeLocale, onNotify, onEditComplete }) => {
  useEffect(() => {
    onNotify?.(
      i18nT("cell.missingLocaleCol", {
        fileName: csvFileName,
        locale: activeLocale,
      })
    );
    onEditComplete?.("escape");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
};

export const CellEditor: React.FC<CellEditorProps> = ({
  projectRoot,
  field,
  value,
  doc,
  index,
  columnSamplePaths,
  dictKeySuggestions,
  onChange,
  onMutateDoc,
  onOpenSubResourceDrawer,
  compact = true,
  inlinePair = false,
  rowDensity = "standard",
  gridManaged = false,
  deferSubEdit = false,
  isSelected = false,
  isEditing = false,
  editRequest = null,
  onSelectCell,
  onRequestEdit,
  onEditComplete,
  multilineExpanded = false,
  onRevertEdit,
  onCommitEditSession,
  readOnly = false,
  blankVirtual = false,
  blankReadOnlyTooltip,
  onBlankReadOnlyAttempt,
  arraySelectOnlyOnClick = false,
  suppressSubResourceDrawerOnCreate = false,
  localization,
}) => {
  const { t } = useI18n();
  const effective = blankVirtual ? undefined : value ?? field.defaultValue;
  const isDefaultValue = blankVirtual
    ? true
    : isFieldValueEqualToDefault(field, value, doc, index);
  const defaultTextCls = isDefaultValue ? "text-[#71717a]" : "text-[#e4e4e7]";
  const compositeDefer = Boolean(
    !blankVirtual && (deferSubEdit || (gridManaged && !isSelected))
  );
  const compactH = getCompactHeightClass(rowDensity);
  const controlH = compact ? compactH : "h-7";
  const fontCls = CELL_FONT_CLS;

  const baseInputCls = compact
    ? `w-full ${controlH} ${
        inlinePair
          ? "px-1 bg-[#232328]/70 border-[#303038] hover:border-[#44444e]"
          : "px-1.5 bg-transparent border-transparent hover:bg-[#26262c]"
      } rounded ${fontCls} text-left border focus:bg-[#2a2a2f] focus:border-[#5c85d6]/70 transition-colors`
    : `w-full h-7 px-2 rounded ${fontCls} text-left bg-[#2a2a2f] border border-[#36363e] hover:border-[#45454f] focus:border-[#5c85d6] transition-colors`;

  const [flagsOpen, setFlagsOpen] = useState(false);
  const prevFlagsOpenRef = useRef(false);
  const flagsBtnRef = useRef<HTMLButtonElement>(null);
  const flagsPopRef = useRef<HTMLDivElement>(null);
  const flagsDeferredRef = useRef(false);
  const [flagsPos, setFlagsPos] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    maxHeight: number;
  }>({ top: 0, left: 0, maxHeight: 280 });

  const compositeContainerRef = useRef<HTMLDivElement>(null);
  const vecXRef = useRef<HTMLInputElement>(null);
  const vecYRef = useRef<HTMLInputElement>(null);
  const colorHexRef = useRef<HTMLInputElement>(null);
  const colorAlphaRef = useRef<HTMLInputElement>(null);

  const lastEditReqTokenRef = useRef<number>(editRequest?.token ?? 0);

  // Notify DataGrid when a blank virtual flags popover closes without selecting
  useEffect(() => {
    if (flagsOpen !== prevFlagsOpenRef.current) {
      prevFlagsOpenRef.current = flagsOpen;
      if (blankVirtual && !flagsOpen && editRequest?.mode === "trigger") {
        onEditComplete?.("blur");
      }
    }
  }, [flagsOpen, blankVirtual, editRequest?.mode, onEditComplete]);

  // Programmatic trigger handling for composite cells (F2) & flags popover (Space)
  useEffect(() => {
    if (readOnly) return;
    const token = editRequest?.token ?? 0;
    if (token === lastEditReqTokenRef.current || token === 0) return;
    lastEditReqTokenRef.current = token;

    if (editRequest?.mode === "trigger" && field.kind === "flags") {
      setFlagsOpen(true);
      return;
    }

    if (editRequest?.mode === "edit") {
      if (field.kind === "Vector2" || field.kind === "Vector2i") {
        // Never steal focus back to X when user is already focusing X or Y directly
        const active = document.activeElement;
        if (active !== vecXRef.current && active !== vecYRef.current) {
          const el = vecXRef.current;
          if (el) {
            el.focus({ preventScroll: true });
            const len = el.value.length;
            try {
              el.setSelectionRange(len, len);
            } catch {
              // ignore
            }
          }
        }
      } else if (field.kind === "Color") {
        // Never steal focus back to Hex when user is already focusing Hex or Alpha directly
        const active = document.activeElement;
        if (active !== colorHexRef.current && active !== colorAlphaRef.current) {
          const el = colorHexRef.current;
          if (el) {
            el.focus({ preventScroll: true });
            const len = el.value.length;
            try {
              el.setSelectionRange(len, len);
            } catch {
              // ignore
            }
          }
        }
      }
    }
  }, [editRequest, field.kind]);

  useLayoutEffect(() => {
    if (!flagsOpen || !flagsBtnRef.current) return;
    const r = flagsBtnRef.current.getBoundingClientRect();
    const viewportW = document.documentElement.clientWidth || window.innerWidth;
    const viewportH =
      document.documentElement.clientHeight || window.innerHeight;
    const layout = computeAnchoredPopoverLayout(
      { top: r.top, bottom: r.bottom, left: r.left, width: r.width },
      viewportW,
      viewportH,
      {
        width: 208,
        preferredHeight: 220,
        maxHeight: 320,
        minHeight: 120,
        viewportMargin: 8,
        gap: 4,
      }
    );
    setFlagsPos({
      top: layout.top,
      bottom: layout.bottom,
      left: layout.left,
      maxHeight: layout.maxHeight,
    });
  }, [flagsOpen]);

  useEffect(() => {
    if (!flagsOpen) return;
    const onDown = (e: MouseEvent) => {
      if (
        flagsPopRef.current &&
        !flagsPopRef.current.contains(e.target as Node) &&
        flagsBtnRef.current &&
        !flagsBtnRef.current.contains(e.target as Node)
      ) {
        setFlagsOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setFlagsOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [flagsOpen]);

  const triggerOpenToken =
    editRequest?.mode === "trigger" ? editRequest.token : 0;

  // 0. BLANK VIRTUAL SLOT (null SubResource child or out-of-bounds flattened Array slot):
  // Renders completely blank (no default text, borders, chevrons, checkboxes, or buttons)
  // until explicitly activated via typing, double-click, or keyboard trigger.
  if (blankVirtual) {
    if (readOnly) {
      return (
        <div
          onClick={(e) => {
            e.stopPropagation();
            onSelectCell?.();
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            onBlankReadOnlyAttempt?.();
          }}
          data-tooltip={blankReadOnlyTooltip}
          className={`w-full ${controlH} select-none cursor-default`}
        />
      );
    }

    const isBlankActive =
      isEditing || editRequest?.mode === "trigger";
    if (!isBlankActive) {
      const showBlankResourceFolderShortcut =
        field.kind === "ext_resource" || field.kind === "file";
      return (
        <div
          onClick={(e) => {
            e.stopPropagation();
            onSelectCell?.();
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            if (field.kind === "bool") {
              onSelectCell?.();
              onChange({ kind: "bool", value: true });
              return;
            }
            if (
              field.kind === "int" ||
              field.kind === "float" ||
              field.kind === "String" ||
              field.kind === "StringName" ||
              field.kind === "Vector2" ||
              field.kind === "Vector2i" ||
              field.kind === "Color"
            ) {
              onRequestEdit?.("edit");
              return;
            }
            if (
              field.kind === "enum" ||
              field.kind === "flags" ||
              field.kind === "file" ||
              field.kind === "ext_resource" ||
              field.kind === "sub_resource" ||
              field.kind === "dictionary" ||
              (field.kind === "array" && isFlattenableSimpleArrayField(field))
            ) {
              onRequestEdit?.("trigger");
            }
          }}
          className={`w-full ${controlH} flex items-center justify-end select-none cursor-default`}
        >
          {showBlankResourceFolderShortcut && (
            <button
              type="button"
              tabIndex={-1}
              data-no-cell-select="true"
              data-tooltip={field.kind === "file" ? t("cell.chooseFile") : t("cell.chooseResource")}
              aria-label={field.kind === "file" ? t("cell.chooseFile") : t("cell.chooseResource")}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                e.currentTarget.blur();
                onSelectCell?.();
                onRequestEdit?.("trigger");
              }}
              onDoubleClick={(e) => e.stopPropagation()}
              className={`p-0.5 rounded shrink-0 transition-opacity cursor-pointer ${
                isSelected
                  ? "text-[#8a8a96] hover:text-[#e4e4e7] hover:bg-[#303038] opacity-100"
                  : "text-[#71717a] hover:text-[#e4e4e7] hover:bg-[#303038] opacity-0 group-hover/cell:opacity-100 hover:opacity-100 focus-visible:opacity-100"
              }`}
            >
              <FolderOpen className="w-3 h-3" />
            </button>
          )}
        </div>
      );
    }
  }

  const isBlankTriggered = Boolean(
    blankVirtual && editRequest?.mode === "trigger"
  );

  // 1. BOOL
  if (field.kind === "bool") {
    const checked = effective?.kind === "bool" ? effective.value : false;
    if (readOnly) {
      return (
        <div
          onClick={(e) => {
            e.stopPropagation();
            onSelectCell?.();
          }}
          className={`flex items-center justify-start gap-1.5 w-full cursor-default select-none ${controlH} ${
            compact ? "px-1.5" : "px-0.5"
          }`}
        >
          <input
            type="checkbox"
            tabIndex={-1}
            checked={checked}
            disabled
            onChange={() => {}}
            className="w-3.5 h-3.5 rounded border-[#45454f] bg-[#2a2a2f] accent-[#5c85d6] shrink-0 pointer-events-none opacity-75"
          />
          <span className={`${fontCls} cursor-default ${defaultTextCls}`}>
            {checked ? "true" : "false"}
          </span>
        </div>
      );
    }
    if (gridManaged) {
      return (
        <div
          onClick={(e) => {
            e.stopPropagation();
            onSelectCell?.();
          }}
          className={`flex items-center justify-start gap-1.5 w-full cursor-default select-none ${controlH} ${
            compact ? "px-1.5" : "px-0.5"
          }`}
        >
          <input
            type="checkbox"
            data-bool-checkbox="true"
            tabIndex={-1}
            checked={checked}
            onClick={(e) => {
              e.stopPropagation();
            }}
            onChange={(e) => {
              onSelectCell?.();
              onChange({ kind: "bool", value: e.target.checked });
              e.currentTarget.blur();
            }}
            className="w-3.5 h-3.5 rounded border-[#45454f] bg-[#2a2a2f] cursor-pointer accent-[#5c85d6] shrink-0"
          />
          <span className={`${fontCls} cursor-default ${defaultTextCls}`}>
            {checked ? "true" : "false"}
          </span>
        </div>
      );
    }

    return (
      <label
        onClick={(e) => {
          e.stopPropagation();
          onSelectCell?.();
        }}
        className={`flex items-center justify-start gap-1.5 w-full cursor-pointer select-none ${controlH} ${
          compact ? "px-1.5" : "px-0.5"
        }`}
      >
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => {
            onSelectCell?.();
            onChange({ kind: "bool", value: e.target.checked });
          }}
          className="w-3.5 h-3.5 rounded border-[#45454f] bg-[#2a2a2f] cursor-pointer accent-[#5c85d6]"
        />
        <span className={`${fontCls} ${defaultTextCls}`}>
          {checked ? "true" : "false"}
        </span>
      </label>
    );
  }

  // 2. INT / FLOAT
  if (field.kind === "int" || field.kind === "float") {
    const numVal =
      effective?.kind === "int" || effective?.kind === "float"
        ? effective.value
        : 0;
    const outOfRange =
      field.range &&
      !field.range.hints.includes("or_greater") &&
      !field.range.hints.includes("or_less") &&
      (numVal < field.range.min || numVal > field.range.max);
    const rangeTitle = field.range
      ? `${field.range.min} ~ ${field.range.max}${
          field.range.step ? t("cell.rangeStep", { step: field.range.step }) : ""
        }`
      : undefined;
    const colorCls = outOfRange
      ? "text-[#e58585] border-[#7a3e3e]"
      : defaultTextCls;

    if (readOnly) {
      return (
        <div
          data-tooltip={rangeTitle}
          onClick={(e) => {
            e.stopPropagation();
            onSelectCell?.();
          }}
          className={`${baseInputCls} !hover:bg-transparent flex items-center font-mono tabular-nums select-none cursor-default truncate ${colorCls}`}
        >
          <span className="truncate">{numericText(effective)}</span>
        </div>
      );
    }

    if (gridManaged && !isEditing) {
      return (
        <div
          data-tooltip={rangeTitle}
          onClick={(e) => {
            e.stopPropagation();
            if (isSelected) {
              onRequestEdit?.("edit");
            } else {
              onSelectCell?.();
            }
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            onRequestEdit?.("edit");
          }}
          className={`${baseInputCls} flex items-center font-mono tabular-nums select-none cursor-default truncate ${colorCls}`}
        >
          <span className="truncate">{numericText(effective)}</span>
        </div>
      );
    }

    return (
      <DraftParsedInput
        key={gridManaged ? `edit_${editRequest?.token ?? 0}` : undefined}
        value={numVal}
        format={() => numericText(effective)}
        parse={field.kind === "int" ? parseStrictInt : parseStrictFloat}
        inputMode={field.kind === "int" ? "numeric" : "decimal"}
        tooltip={rangeTitle}
        autoFocus={Boolean(gridManaged && isEditing)}
        initialDraft={
          gridManaged && editRequest?.mode === "replace"
            ? editRequest.initialDraft
            : blankVirtual && gridManaged && isEditing
            ? ""
            : undefined
        }
        commitWhenDirtyEvenIfEqual={Boolean(blankVirtual)}
        caretAtEnd={Boolean(gridManaged && isEditing)}
        interceptTab={Boolean(gridManaged)}
        deferFocusUntilSelected={!gridManaged && deferSubEdit}
        onDeferSelectCell={onSelectCell}
        onEditComplete={gridManaged ? onEditComplete : undefined}
        onCommit={(parsed) => {
          onChange(
            field.kind === "int"
              ? { kind: "int", value: parsed }
              : { kind: "float", value: parsed }
          );
        }}
        className={`${baseInputCls} font-mono tabular-nums ${colorCls} ${
          outOfRange ? "" : "focus:text-[#e4e4e7]"
        } ${
          gridManaged && isEditing ? "!bg-[#2a2a2f] !border-[#5c85d6]/80" : ""
        }`}
      />
    );
  }

  // 3. STRING / STRINGNAME
  if (field.kind === "String" || field.kind === "StringName") {
    const strVal =
      effective?.kind === "string" || effective?.kind === "string_name"
        ? effective.value
        : "";
    const makeVal = (v: string): TresValue =>
      field.kind === "StringName"
        ? { kind: "string_name", value: v }
        : { kind: "string", value: v };

    // Localization mode: only when activeLocale !== null AND raw string hits a CSV key
    const activeLocale = localization?.activeLocale ?? null;
    const locEntry =
      activeLocale && strVal
        ? localization?.entriesByKey[strVal] ?? null
        : null;

    if (locEntry && activeLocale && localization) {
      const hasActiveLocaleCol = locEntry.csvLocales.includes(activeLocale);
      const locValue = hasActiveLocaleCol
        ? locEntry.locales[activeLocale] ?? ""
        : "";
      const isUntranslated = !hasActiveLocaleCol || locValue === "";
      const locTooltip = locTooltipAttrs(locEntry, activeLocale);
      const locSingleLinePreview = field.multiline
        ? formatMultilineCellPreview(locValue)
        : locValue;
      const untranslatedLabel = strVal;

      const openPopoverFromEl = (el: HTMLElement) => {
        const anchor = el.closest("td") ?? el.parentElement ?? el;
        const rect = anchor.getBoundingClientRect();
        localization.onOpenPopover(strVal, Boolean(field.multiline), {
          top: rect.top,
          bottom: rect.bottom,
          left: rect.left,
          width: rect.width,
        });
      };

      const locBadgeButton = (
        <button
          type="button"
          tabIndex={-1}
          data-no-cell-select="true"
          aria-label={t("cell.editTranslations")}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            openPopoverFromEl(e.currentTarget);
          }}
          onDoubleClick={(e) => e.stopPropagation()}
          className={`shrink-0 h-[16px] w-[16px] rounded flex items-center justify-center transition-colors cursor-pointer ${
            isUntranslated
              ? "text-[#d4a054] hover:text-[#e6b76c] hover:bg-[#332b1f]"
              : "text-[#6f91d6]/75 hover:text-[#a5c4ff] hover:bg-[#2a3347]"
          }`}
        >
          <Languages className="w-[11px] h-[11px]" />
        </button>
      );

      if (readOnly) {
        if (field.multiline && multilineExpanded) {
          return (
            <div
              {...locTooltip}
              data-multiline-scroll="true"
              onClick={(e) => {
                e.stopPropagation();
                onSelectCell?.();
              }}
              className={`relative w-full h-[100px] pl-1.5 pr-6 py-1.5 rounded border border-transparent ${fontCls} text-left leading-[1.5] whitespace-pre-wrap break-words overflow-y-auto overflow-x-hidden ts-thin-scrollbar select-none cursor-default ${
                isUntranslated ? "text-[#7c7c88] italic" : "text-[#e4e4e7]"
              }`}
            >
              {isUntranslated ? untranslatedLabel : locValue}
              <span className="absolute top-1 right-1">{locBadgeButton}</span>
            </div>
          );
        }
        return (
          <div
            {...locTooltip}
            onClick={(e) => {
              e.stopPropagation();
              onSelectCell?.();
            }}
            className={`${baseInputCls} !hover:bg-transparent flex items-center gap-1 min-w-0 select-none cursor-default ${
              isUntranslated ? "text-[#7c7c88] italic" : "text-[#e4e4e7]"
            }`}
          >
            <span className="truncate flex-1 min-w-0">
              {isUntranslated ? untranslatedLabel : locSingleLinePreview}
            </span>
            {locBadgeButton}
          </div>
        );
      }

      // Grid-managed in-place editing of CSV translation (keeps .tres Key untouched!)
      if (gridManaged && isEditing) {
        if (!hasActiveLocaleCol) {
          return (
            <>
              <MissingLocaleEditGuard
                csvFileName={locEntry.csvFileName}
                activeLocale={activeLocale}
                onNotify={localization.onNotify}
                onEditComplete={onEditComplete}
              />
              <div
                {...locTooltip}
                className={`${baseInputCls} flex items-center gap-1 min-w-0 select-none cursor-default text-[#7c7c88] italic`}
              >
                <span className="truncate flex-1 min-w-0">
                  {untranslatedLabel}
                </span>
                {locBadgeButton}
              </div>
            </>
          );
        }

        if (field.multiline) {
          const locMultilineMergeKey = `loc-ml:${locEntry.csvResPath}:${locEntry.rowIndex}:${activeLocale}:${editRequest?.token ?? 0}`;
          return (
            <div className="flex items-center w-full gap-1 min-w-0">
              <InPlaceMultilineTextarea
                key={`loc_multiline_${editRequest?.token ?? 0}`}
                value={locValue}
                startedBlank={false}
                initialDraft={
                  editRequest?.mode === "replace"
                    ? editRequest.initialDraft
                    : undefined
                }
                fontCls={fontCls}
                onLiveChange={(nextStr) =>
                  localization.onUpdateTranslation(
                    locEntry.csvResPath,
                    locEntry.rowIndex,
                    activeLocale,
                    nextStr,
                    { historyMergeKey: locMultilineMergeKey }
                  )
                }
                onRevertEdit={() =>
                  localization.onFinishTranslationEdit(
                    locMultilineMergeKey,
                    "revert"
                  )
                }
                onCommitEditSession={(unchanged) =>
                  localization.onFinishTranslationEdit(
                    locMultilineMergeKey,
                    unchanged ? "discard_noop" : "seal"
                  )
                }
                onEditComplete={onEditComplete}
              />
            </div>
          );
        }

        return (
          <div className="flex items-center w-full gap-1 min-w-0">
            <DraftParsedInput<string>
              key={`loc_edit_${editRequest?.token ?? 0}`}
              value={locValue}
              format={(v) => v}
              parse={(d) => d}
              isEqual={(a, b) => a === b}
              autoFocus
              initialDraft={
                editRequest?.mode === "replace"
                  ? editRequest.initialDraft
                  : undefined
              }
              caretAtEnd
              interceptTab
              onEditComplete={onEditComplete}
              onCommit={(nextStr) =>
                localization.onUpdateTranslation(
                  locEntry.csvResPath,
                  locEntry.rowIndex,
                  activeLocale,
                  nextStr
                )
              }
              className={`${baseInputCls} min-w-0 !bg-[#2a2a2f] !border-[#5c85d6]/80 text-[#e4e4e7]`}
            />
          </div>
        );
      }

      // Grid-managed idle display (multiline expanded or single-line)
      if (gridManaged) {
        if (field.multiline && multilineExpanded) {
          return (
            <div
              {...locTooltip}
              data-multiline-scroll="true"
              onClick={(e) => {
                e.stopPropagation();
                if (
                  e.currentTarget.scrollHeight > e.currentTarget.clientHeight &&
                  e.nativeEvent.offsetX >= e.currentTarget.clientWidth
                ) {
                  if (!isSelected) onSelectCell?.();
                  return;
                }
                if (isSelected) {
                  if (!hasActiveLocaleCol) {
                    localization.onNotify?.(
                      t("cell.missingLocaleCol", {
                        fileName: locEntry.csvFileName,
                        locale: activeLocale,
                      })
                    );
                    return;
                  }
                  onRequestEdit?.("edit");
                } else {
                  onSelectCell?.();
                }
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                if (
                  e.currentTarget.scrollHeight > e.currentTarget.clientHeight &&
                  e.nativeEvent.offsetX >= e.currentTarget.clientWidth
                ) {
                  return;
                }
                if (!hasActiveLocaleCol) {
                  openPopoverFromEl(e.currentTarget);
                  return;
                }
                onRequestEdit?.("edit");
              }}
              className={`relative w-full h-[100px] pl-1.5 pr-6 py-1.5 rounded border border-transparent hover:bg-[#26262c] transition-colors ${fontCls} text-left leading-[1.5] whitespace-pre-wrap break-words overflow-y-auto overflow-x-hidden ts-thin-scrollbar select-none cursor-default ${
                isUntranslated ? "text-[#7c7c88] italic" : "text-[#e4e4e7]"
              }`}
            >
              {isUntranslated ? untranslatedLabel : locValue}
              <span className="absolute top-1 right-1">{locBadgeButton}</span>
            </div>
          );
        }

        return (
          <div
            {...locTooltip}
            onClick={(e) => {
              e.stopPropagation();
              if (isSelected) {
                if (!hasActiveLocaleCol) {
                  localization.onNotify?.(
                    t("cell.missingLocaleCol", {
                      fileName: locEntry.csvFileName,
                      locale: activeLocale,
                    })
                  );
                  return;
                }
                onRequestEdit?.("edit");
              } else {
                onSelectCell?.();
              }
            }}
            onDoubleClick={(e) => {
              e.stopPropagation();
              if (!hasActiveLocaleCol) {
                openPopoverFromEl(e.currentTarget);
                return;
              }
              onRequestEdit?.("edit");
            }}
            className={`${baseInputCls} flex items-center gap-1 min-w-0 select-none cursor-default ${
              isUntranslated ? "text-[#7c7c88] italic" : "text-[#e4e4e7]"
            }`}
          >
            <span className="truncate flex-1 min-w-0">
              {isUntranslated ? untranslatedLabel : locSingleLinePreview}
            </span>
            {locBadgeButton}
          </div>
        );
      }

      // Flattened Dictionary[K, String] Value side (`inlinePair` without `gridManaged`)
      if (inlinePair) {
        return (
          <div
            {...locTooltip}
            className="flex items-center w-full gap-0.5 min-w-0"
          >
            {hasActiveLocaleCol ? (
              <DraftParsedInput<string>
                value={locValue}
                format={(v) => v}
                parse={(d) => d}
                isEqual={(a, b) => a === b}
                placeholder={untranslatedLabel}
                deferFocusUntilSelected={deferSubEdit}
                onDeferSelectCell={onSelectCell}
                onCommit={(nextStr) =>
                  localization.onUpdateTranslation(
                    locEntry.csvResPath,
                    locEntry.rowIndex,
                    activeLocale,
                    nextStr
                  )
                }
                className={`${baseInputCls} flex-1 min-w-0 truncate text-[#e4e4e7] placeholder-[#7c7c88] placeholder:italic`}
              />
            ) : (
              <div
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectCell?.();
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  openPopoverFromEl(e.currentTarget);
                }}
                className={`${baseInputCls} flex-1 min-w-0 flex items-center truncate text-[#7c7c88] italic select-none cursor-default`}
              >
                <span className="truncate">{untranslatedLabel}</span>
              </div>
            )}
            {locBadgeButton}
          </div>
        );
      }
    }

    const hasLineBreak = /[\r\n]/.test(strVal);
    const singleLinePreview = field.multiline
      ? formatMultilineCellPreview(strVal)
      : strVal;

    if (readOnly) {
      if (field.multiline && multilineExpanded) {
        return (
          <div
            data-multiline-scroll="true"
            onClick={(e) => {
              e.stopPropagation();
              onSelectCell?.();
            }}
            className={`w-full h-[100px] px-1.5 py-1.5 rounded border border-transparent ${fontCls} text-left leading-[1.5] whitespace-pre-wrap break-words overflow-y-auto overflow-x-hidden ts-thin-scrollbar select-none cursor-default ${defaultTextCls}`}
          >
            {strVal}
          </div>
        );
      }
      return (
        <div
          onClick={(e) => {
            e.stopPropagation();
            onSelectCell?.();
          }}
          data-tooltip={strVal || undefined}
          data-tooltip-overflow={
            field.multiline && hasLineBreak ? undefined : "true"
          }
          className={`${baseInputCls} !hover:bg-transparent flex items-center min-w-0 truncate select-none cursor-default ${defaultTextCls}`}
        >
          <span data-tooltip-overflow-target className="truncate">
            {singleLinePreview}
          </span>
        </div>
      );
    }

    return (
      <div className="flex items-center w-full gap-1 min-w-0">
        {field.multiline && !compact ? (
          <textarea
            value={strVal}
            rows={3}
            onChange={(e) => onChange(makeVal(e.target.value))}
            className={`w-full rounded bg-[#2a2a2f] border border-[#36363e] hover:border-[#45454f] focus:border-[#5c85d6] px-2 py-1.5 ${fontCls} text-left ${defaultTextCls} focus:text-[#e4e4e7] resize-y leading-relaxed ts-thin-scrollbar`}
          />
        ) : gridManaged && field.multiline ? (
          isEditing ? (
            <InPlaceMultilineTextarea
              key={`multiline_${editRequest?.token ?? 0}`}
              value={blankVirtual ? "" : strVal}
              startedBlank={Boolean(blankVirtual)}
              initialDraft={
                editRequest?.mode === "replace"
                  ? editRequest.initialDraft
                  : blankVirtual
                  ? ""
                  : undefined
              }
              fontCls={fontCls}
              onLiveChange={(nextStr) => onChange(makeVal(nextStr))}
              onRevertEdit={onRevertEdit}
              onCommitEditSession={onCommitEditSession}
              onEditComplete={onEditComplete}
            />
          ) : multilineExpanded ? (
            <div
              data-multiline-scroll="true"
              onClick={(e) => {
                e.stopPropagation();
                if (
                  e.currentTarget.scrollHeight > e.currentTarget.clientHeight &&
                  e.nativeEvent.offsetX >= e.currentTarget.clientWidth
                ) {
                  if (!isSelected) onSelectCell?.();
                  return;
                }
                if (isSelected) {
                  onRequestEdit?.("edit");
                } else {
                  onSelectCell?.();
                }
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                if (
                  e.currentTarget.scrollHeight > e.currentTarget.clientHeight &&
                  e.nativeEvent.offsetX >= e.currentTarget.clientWidth
                ) {
                  return;
                }
                onRequestEdit?.("edit");
              }}
              className={`w-full h-[100px] px-1.5 py-1.5 rounded border border-transparent hover:bg-[#26262c] transition-colors ${fontCls} text-left leading-[1.5] whitespace-pre-wrap break-words overflow-y-auto overflow-x-hidden ts-thin-scrollbar select-none cursor-default ${defaultTextCls}`}
            >
              {strVal}
            </div>
          ) : (
            <div
              onClick={(e) => {
                e.stopPropagation();
                if (isSelected) {
                  onRequestEdit?.("edit");
                } else {
                  onSelectCell?.();
                }
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                onRequestEdit?.("edit");
              }}
              data-tooltip={strVal || undefined}
              data-tooltip-overflow={hasLineBreak ? undefined : "true"}
              className={`${baseInputCls} flex items-center min-w-0 truncate select-none cursor-default ${defaultTextCls}`}
            >
              <span data-tooltip-overflow-target className="truncate">
                {singleLinePreview}
              </span>
            </div>
          )
        ) : gridManaged && !isEditing ? (
          <div
            onClick={(e) => {
              e.stopPropagation();
              if (isSelected) {
                onRequestEdit?.("edit");
              } else {
                onSelectCell?.();
              }
            }}
            onDoubleClick={(e) => {
              e.stopPropagation();
              onRequestEdit?.("edit");
            }}
            data-tooltip={strVal || undefined}
            data-tooltip-overflow="true"
            className={`${baseInputCls} flex items-center min-w-0 truncate select-none cursor-default ${defaultTextCls}`}
          >
            <span data-tooltip-overflow-target className="truncate">
              {strVal}
            </span>
          </div>
        ) : gridManaged ? (
          <DraftParsedInput<string>
            key={`edit_${editRequest?.token ?? 0}`}
            value={blankVirtual ? "" : strVal}
            format={(v) => v}
            parse={(d) => d}
            isEqual={(a, b) => a === b}
            autoFocus
            initialDraft={
              editRequest?.mode === "replace"
                ? editRequest.initialDraft
                : blankVirtual
                ? ""
                : undefined
            }
            commitWhenDirtyEvenIfEqual={Boolean(blankVirtual)}
            commitOnExplicitConfirm={Boolean(blankVirtual)}
            caretAtEnd
            interceptTab
            onEditComplete={onEditComplete}
            onCommit={(nextStr) => onChange(makeVal(nextStr))}
            className={`${baseInputCls} min-w-0 !bg-[#2a2a2f] !border-[#5c85d6]/80 ${defaultTextCls} focus:text-[#e4e4e7]`}
          />
        ) : inlinePair ? (
          <DraftParsedInput<string>
            value={strVal}
            format={(v) => v}
            parse={(d) => d}
            isEqual={(a, b) => a === b}
            deferFocusUntilSelected={deferSubEdit}
            onDeferSelectCell={onSelectCell}
            onCommit={(nextStr) => onChange(makeVal(nextStr))}
            className={`${baseInputCls} min-w-0 truncate ${defaultTextCls} focus:text-[#e4e4e7]`}
          />
        ) : (
          <input
            type="text"
            value={strVal}
            onChange={(e) => onChange(makeVal(e.target.value))}
            className={`${baseInputCls} min-w-0 truncate ${defaultTextCls} focus:text-[#e4e4e7]`}
          />
        )}
      </div>
    );
  }

  // 4. ENUM
  if (field.kind === "enum") {
    const options = getEnumOptions(field, index);
    const curInt =
      effective?.kind === "int" ? effective.value : options[0]?.value ?? 0;

    if (readOnly) {
      const currentOpt = options.find((o) => o.value === curInt);
      const displayLabel = currentOpt ? currentOpt.name : String(curInt);
      return (
        <div
          onClick={(e) => {
            e.stopPropagation();
            onSelectCell?.();
          }}
          data-tooltip={
            currentOpt ? `${currentOpt.name} (${currentOpt.value})` : String(curInt)
          }
          className={`w-full rounded ${fontCls} text-left flex items-center gap-1 select-none cursor-default ${controlH} ${
            compact
              ? "px-1.5 bg-[#232328] border border-[#2f2f37]"
              : "px-2 bg-[#26262c] border border-[#32323a]"
          } ${isDefaultValue ? "text-[#71717a]" : "text-[#d4d4d8]"}`}
        >
          <span className="truncate flex-1 min-w-0">{displayLabel}</span>
        </div>
      );
    }

    return (
      <CompactEnumSelect
        options={options}
        value={curInt}
        isImplicitDefault={isDefaultValue}
        compact={compact}
        minimalChevron={inlinePair}
        controlH={controlH}
        fontCls={fontCls}
        triggerOpenToken={triggerOpenToken}
        onTriggerClick={onSelectCell}
        deferOpenUntilSelected={deferSubEdit}
        splitTrigger={Boolean(gridManaged && !inlinePair)}
        isSelected={isSelected}
        autoOpenOnMount={isBlankTriggered}
        onOpenChange={(open) => {
          if (blankVirtual && !open) {
            onEditComplete?.("blur");
          }
        }}
        onChange={(nextVal) => onChange({ kind: "int", value: nextVal })}
      />
    );
  }

  // 5. FLAGS
  if (field.kind === "flags") {
    const options = getEnumOptions(field, index);
    const mask = effective?.kind === "int" ? effective.value : 0;
    const activeNames = options
      .filter((o) => (mask & o.value) !== 0)
      .map((o) => o.name);

    if (readOnly) {
      const flagsText = activeNames.length > 0 ? activeNames.join(" | ") : "0";
      return (
        <div
          onClick={(e) => {
            e.stopPropagation();
            onSelectCell?.();
          }}
          data-tooltip={flagsText}
          data-tooltip-overflow="true"
          className={`w-full min-w-0 text-left flex items-center rounded bg-[#232328] border border-[#2f2f37] ${fontCls} ${defaultTextCls} truncate select-none cursor-default ${controlH} ${
            compact ? "px-1.5" : "px-2"
          }`}
        >
          <span data-tooltip-overflow-target className="truncate">
            {flagsText}
          </span>
        </div>
      );
    }

    return (
      <>
        <button
          ref={flagsBtnRef}
          type="button"
          onMouseDown={(e) => {
            if (deferSubEdit && e.button === 0 && e.detail === 1) {
              flagsDeferredRef.current = true;
              e.preventDefault();
              e.stopPropagation();
              if (document.activeElement instanceof HTMLElement) {
                document.activeElement.blur();
              }
              onSelectCell?.();
            } else {
              flagsDeferredRef.current = false;
            }
          }}
          onClick={(e) => {
            e.stopPropagation();
            if (flagsDeferredRef.current) {
              flagsDeferredRef.current = false;
              return;
            }
            onSelectCell?.();
            setFlagsOpen((v) => !v);
          }}
          className={`w-full min-w-0 text-left rounded bg-[#2a2a2f] border border-[#36363e] hover:border-[#484852] ${fontCls} ${defaultTextCls} truncate ${controlH} ${
            compact ? "px-1.5" : "px-2"
          }`}
        >
          {activeNames.length > 0 ? activeNames.join(" | ") : "0"}
        </button>
        {flagsOpen &&
          createPortal(
            <div
              ref={flagsPopRef}
              data-popover-open="true"
              style={{
                top: flagsPos.top,
                bottom: flagsPos.bottom,
                left: flagsPos.left,
                maxHeight: flagsPos.maxHeight,
              }}
              className="fixed z-50 w-52 overflow-y-auto rounded-md border border-[#3a3a42] bg-[#1e1e21] shadow-xl p-2 flex flex-col gap-1"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="text-[11px] font-medium text-[#8a8a96] px-1 pb-1 border-b border-[#303036] tabular-nums">
                Mask = {mask}
              </div>
              {options.map((opt) => {
                const checked = (mask & opt.value) !== 0;
                return (
                  <label
                    key={opt.name}
                    className="flex items-center gap-2 px-1.5 py-1 rounded hover:bg-[#2a2a2f] cursor-pointer text-xs text-[#d4d4d8]"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => {
                        const nextMask = checked
                          ? mask & ~opt.value
                          : mask | opt.value;
                        onChange({ kind: "int", value: nextMask });
                      }}
                      className="accent-[#5c85d6]"
                    />
                    <span className="flex-1 text-left">{opt.name}</span>
                    <span className="text-[10px] font-mono tabular-nums text-[#71717a]">
                      {opt.value}
                    </span>
                  </label>
                );
              })}
            </div>,
            document.body
          )}
      </>
    );
  }

  // 6. VECTOR2 / VECTOR2I
  if (field.kind === "Vector2" || field.kind === "Vector2i") {
    const isInt = field.kind === "Vector2i";
    const x =
      effective?.kind === "vector2" || effective?.kind === "vector2i"
        ? effective.x
        : 0;
    const y =
      effective?.kind === "vector2" || effective?.kind === "vector2i"
        ? effective.y
        : 0;
    const vecInputCls = `w-full min-w-0 ${controlH} ${
      inlinePair ? "px-0.5" : compact ? "px-1" : "px-1.5"
    } rounded bg-[#25252a] border border-[#33333b] focus:border-[#5c85d6] ${fontCls} font-mono tabular-nums text-left ${defaultTextCls} focus:text-[#e4e4e7]`;

    if (readOnly) {
      const roBoxCls = `w-full min-w-0 ${controlH} ${
        compact ? "px-1" : "px-1.5"
      } rounded bg-[#232328] border border-[#2f2f37] ${fontCls} font-mono tabular-nums text-left flex items-center truncate select-none cursor-default ${defaultTextCls}`;
      return (
        <div
          onClick={(e) => {
            e.stopPropagation();
            onSelectCell?.();
          }}
          className="flex items-center justify-start gap-1 w-full min-w-0"
        >
          <div className="flex items-center gap-0.5 flex-1 min-w-0">
            <span
              className={`${CELL_AUX_FONT_CLS} leading-none text-[#71717a] font-mono shrink-0 select-none`}
            >
              X
            </span>
            <div className={roBoxCls}>
              <span className="truncate">{String(x)}</span>
            </div>
          </div>
          <div className="flex items-center gap-0.5 flex-1 min-w-0">
            <span
              className={`${CELL_AUX_FONT_CLS} leading-none text-[#71717a] font-mono shrink-0 select-none`}
            >
              Y
            </span>
            <div className={roBoxCls}>
              <span className="truncate">{String(y)}</span>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div
        ref={compositeContainerRef}
        onBlur={(e) => {
          if (
            blankVirtual &&
            isEditing &&
            !compositeContainerRef.current?.contains(e.relatedTarget as Node)
          ) {
            onEditComplete?.("blur");
          }
        }}
        className={`flex items-center justify-start ${
          inlinePair ? "gap-0.5" : "gap-1"
        } w-full min-w-0`}
      >
        <div className="flex items-center gap-0.5 flex-1 min-w-0">
          <span
            className={`${CELL_AUX_FONT_CLS} leading-none text-[#71717a] font-mono shrink-0 select-none`}
          >
            X
          </span>
          <DraftParsedInput
            inputRefExternal={vecXRef}
            value={x}
            format={String}
            parse={isInt ? parseStrictInt : parseStrictFloat}
            inputMode={isInt ? "numeric" : "decimal"}
            autoFocus={Boolean(blankVirtual && isEditing)}
            caretAtEnd={Boolean(blankVirtual && isEditing)}
            commitWhenDirtyEvenIfEqual={Boolean(blankVirtual)}
            interceptTab={Boolean(gridManaged)}
            deferFocusUntilSelected={compositeDefer}
            onDeferSelectCell={onSelectCell}
            onFocusEdit={() => {
              onSelectCell?.();
              onRequestEdit?.("edit");
            }}
            onEditComplete={
              gridManaged
                ? (action) => {
                    if (action === "tab") {
                      vecYRef.current?.focus({ preventScroll: true });
                      return;
                    }
                    if (blankVirtual && action === "blur") return;
                    onEditComplete?.(action);
                  }
                : undefined
            }
            onCommit={(nx) => {
              onChange(
                isInt
                  ? { kind: "vector2i", x: nx, y }
                  : { kind: "vector2", x: nx, y }
              );
            }}
            className={vecInputCls}
          />
        </div>
        <div className="flex items-center gap-0.5 flex-1 min-w-0">
          <span
            className={`${CELL_AUX_FONT_CLS} leading-none text-[#71717a] font-mono shrink-0 select-none`}
          >
            Y
          </span>
          <DraftParsedInput
            inputRefExternal={vecYRef}
            value={y}
            format={String}
            parse={isInt ? parseStrictInt : parseStrictFloat}
            inputMode={isInt ? "numeric" : "decimal"}
            commitWhenDirtyEvenIfEqual={Boolean(blankVirtual)}
            interceptTab={Boolean(gridManaged)}
            deferFocusUntilSelected={compositeDefer}
            onDeferSelectCell={onSelectCell}
            onFocusEdit={() => {
              onSelectCell?.();
              onRequestEdit?.("edit");
            }}
            onEditComplete={
              gridManaged
                ? (action) => {
                    if (action === "shift-tab") {
                      vecXRef.current?.focus({ preventScroll: true });
                      return;
                    }
                    if (blankVirtual && action === "blur") return;
                    onEditComplete?.(action);
                  }
                : undefined
            }
            onCommit={(ny) => {
              onChange(
                isInt
                  ? { kind: "vector2i", x, y: ny }
                  : { kind: "vector2", x, y: ny }
              );
            }}
            className={vecInputCls}
          />
        </div>
      </div>
    );
  }

  // 7. COLOR
  if (field.kind === "Color") {
    const col =
      effective?.kind === "color"
        ? effective
        : { kind: "color" as const, r: 0, g: 0, b: 0, a: 1 };
    const hex = rgbaToHex(col.r, col.g, col.b);
    if (readOnly) {
      return (
        <div
          onClick={(e) => {
            e.stopPropagation();
            onSelectCell?.();
          }}
          className={`flex items-center justify-start gap-1 w-full min-w-0 overflow-hidden select-none cursor-default ${controlH}`}
        >
          <span
            className={`relative ${
              compact ? "w-4 h-4" : "w-5 h-5"
            } rounded border border-[#45454f] shrink-0 overflow-hidden`}
          >
            <span
              className="block w-full h-full"
              style={{
                backgroundColor: `rgba(${Math.round(col.r * 255)}, ${Math.round(
                  col.g * 255
                )}, ${Math.round(col.b * 255)}, ${col.a})`,
              }}
            />
          </span>
          <span
            className={`flex-1 min-w-0 px-1 ${fontCls} font-mono tabular-nums text-left truncate ${defaultTextCls}`}
          >
            {hex.toUpperCase()}
          </span>
          <span
            className={`w-[3.1em] min-w-[30px] max-w-[46px] shrink-0 bg-[#232328] border border-[#2f2f37] rounded px-1 ${fontCls} font-mono tabular-nums text-left flex items-center ${defaultTextCls} ${controlH}`}
          >
            {Number(col.a.toFixed(2))}
          </span>
        </div>
      );
    }
    return (
      <div
        ref={compositeContainerRef}
        onBlur={(e) => {
          if (
            blankVirtual &&
            isEditing &&
            !compositeContainerRef.current?.contains(e.relatedTarget as Node)
          ) {
            onEditComplete?.("blur");
          }
        }}
        className="flex items-center justify-start gap-1 w-full min-w-0 overflow-hidden"
      >
        <label
          onClick={(e) => {
            e.stopPropagation();
            onSelectCell?.();
          }}
          className={`relative ${
            compact ? "w-4 h-4" : "w-5 h-5"
          } rounded border border-[#45454f] shrink-0 cursor-pointer overflow-hidden`}
        >
          <span
            className="block w-full h-full"
            style={{
              backgroundColor: `rgba(${Math.round(col.r * 255)}, ${Math.round(
                col.g * 255
              )}, ${Math.round(col.b * 255)}, ${col.a})`,
            }}
          />
          <input
            type="color"
            value={hex}
            onChange={(e) => {
              const [r, g, b] = hexToRgb(e.target.value);
              onChange({ kind: "color", r, g, b, a: col.a });
            }}
            className="absolute inset-0 opacity-0 cursor-pointer"
          />
        </label>
        <DraftParsedInput<[number, number, number]>
          inputRefExternal={colorHexRef}
          value={[col.r, col.g, col.b]}
          format={([r, g, b]) => rgbaToHex(r, g, b).toUpperCase()}
          parse={parseStrictHexColor}
          isEqual={(a, b) =>
            rgbaToHex(a[0], a[1], a[2]) === rgbaToHex(b[0], b[1], b[2])
          }
          tooltip={t("cell.hexColorTooltip")}
          autoFocus={Boolean(blankVirtual && isEditing)}
          caretAtEnd={Boolean(blankVirtual && isEditing)}
          commitWhenDirtyEvenIfEqual={Boolean(blankVirtual)}
          interceptTab={Boolean(gridManaged)}
          deferFocusUntilSelected={compositeDefer}
          onDeferSelectCell={onSelectCell}
          onFocusEdit={() => {
            onSelectCell?.();
            onRequestEdit?.("edit");
          }}
          onEditComplete={
            gridManaged
              ? (action) => {
                  if (action === "tab") {
                    colorAlphaRef.current?.focus({ preventScroll: true });
                    return;
                  }
                  if (blankVirtual && action === "blur") return;
                  onEditComplete?.(action);
                }
              : undefined
          }
          onCommit={([r, g, b]) =>
            onChange({ kind: "color", r, g, b, a: col.a })
          }
          className={`flex-1 min-w-0 bg-transparent hover:bg-[#26262c] focus:bg-[#2a2a2f] border border-transparent focus:border-[#5c85d6] rounded px-1 ${fontCls} font-mono tabular-nums text-left ${defaultTextCls} focus:text-[#e4e4e7] transition-colors ${controlH}`}
        />
        <DraftParsedInput
          inputRefExternal={colorAlphaRef}
          value={Number(col.a.toFixed(2))}
          format={String}
          parse={(raw) => parseStrictClampedFloat(raw, 0, 1)}
          isEqual={(a, b) => Math.abs(a - b) < 1e-6}
          inputMode="decimal"
          tooltip="Alpha (0 ~ 1)"
          commitWhenDirtyEvenIfEqual={Boolean(blankVirtual)}
          interceptTab={Boolean(gridManaged)}
          deferFocusUntilSelected={compositeDefer}
          onDeferSelectCell={onSelectCell}
          onFocusEdit={() => {
            onSelectCell?.();
            onRequestEdit?.("edit");
          }}
          onEditComplete={
            gridManaged
              ? (action) => {
                  if (action === "shift-tab") {
                    colorHexRef.current?.focus({ preventScroll: true });
                    return;
                  }
                  if (blankVirtual && action === "blur") return;
                  onEditComplete?.(action);
                }
              : undefined
          }
          onCommit={(a) =>
            onChange({
              kind: "color",
              r: col.r,
              g: col.g,
              b: col.b,
              a,
            })
          }
          className={`w-[3.1em] min-w-[30px] max-w-[46px] shrink-0 bg-[#2a2a2f] border border-[#36363e] rounded px-1 ${fontCls} font-mono tabular-nums text-left ${defaultTextCls} focus:text-[#e4e4e7] focus:border-[#5c85d6] ${controlH}`}
        />
      </div>
    );
  }

  // 8. @export_file
  if (field.kind === "file") {
    const curPath = effective?.kind === "string" ? effective.value : "";
    if (readOnly) {
      const fileName = curPath ? curPath.split("/").pop() ?? curPath : "";
      return (
        <div
          onClick={(e) => {
            e.stopPropagation();
            onSelectCell?.();
          }}
          data-tooltip={curPath || undefined}
          className={`w-full min-w-0 flex items-center gap-1.5 px-1.5 rounded select-none cursor-default truncate ${controlH} ${
            curPath ? defaultTextCls : "text-[#52525b]"
          }`}
        >
          {curPath && isImagePath(curPath) ? (
            <ProjectImageThumb
              projectRoot={projectRoot}
              resPath={curPath}
              size={16}
            />
          ) : curPath ? (
            <FileCode2 className="w-3 h-3 text-[#71717a] shrink-0" />
          ) : null}
          <span className={`${fontCls} truncate`}>{fileName}</span>
        </div>
      );
    }
    return (
      <ExtResourcePicker
        projectRoot={projectRoot}
        currentPath={curPath}
        fileFilters={field.fileFilters}
        index={index}
        compact={compact}
        inlineCompact={inlinePair}
        clearButtonMode={inlinePair ? "hover" : "always"}
        controlHeightClass={controlH}
        fontCls={fontCls}
        triggerOpenToken={triggerOpenToken}
        onTriggerClick={onSelectCell}
        deferOpenUntilSelected={deferSubEdit}
        selectOnlyOnClick={Boolean(gridManaged)}
        isSelected={Boolean(isSelected)}
        isDefaultValue={isDefaultValue}
        autoOpenOnMount={isBlankTriggered}
        onOpenChange={(open) => {
          if ((blankVirtual || editRequest?.mode === "trigger") && !open) {
            onEditComplete?.("blur");
          }
        }}
        onSelect={(resPath) =>
          onChange({ kind: "string", value: resPath ?? "" })
        }
      />
    );
  }

  // 9. EXT_RESOURCE
  if (field.kind === "ext_resource") {
    let curPath = "";
    if (effective?.kind === "ext_resource") {
      const ext = doc.extResources.find((e) => e.id === effective.id);
      if (ext) curPath = ext.path;
    }
    if (readOnly) {
      const fileName = curPath ? curPath.split("/").pop() ?? curPath : "";
      return (
        <div
          onClick={(e) => {
            e.stopPropagation();
            onSelectCell?.();
          }}
          data-tooltip={curPath || undefined}
          className={`w-full min-w-0 flex items-center gap-1.5 px-1.5 rounded select-none cursor-default truncate ${controlH} ${
            curPath ? defaultTextCls : "text-[#52525b]"
          }`}
        >
          {curPath && isImagePath(curPath) ? (
            <ProjectImageThumb
              projectRoot={projectRoot}
              resPath={curPath}
              size={16}
            />
          ) : curPath ? (
            <FileCode2 className="w-3 h-3 text-[#71717a] shrink-0" />
          ) : null}
          <span className={`${fontCls} truncate`}>{fileName}</span>
        </div>
      );
    }
    return (
      <ExtResourcePicker
        projectRoot={projectRoot}
        currentPath={curPath}
        resourceType={field.resourceType}
        index={index}
        compact={compact}
        inlineCompact={inlinePair}
        clearButtonMode={inlinePair ? "hover" : "always"}
        controlHeightClass={controlH}
        fontCls={fontCls}
        triggerOpenToken={triggerOpenToken}
        onTriggerClick={onSelectCell}
        deferOpenUntilSelected={deferSubEdit}
        selectOnlyOnClick={Boolean(gridManaged)}
        isSelected={Boolean(isSelected)}
        isDefaultValue={isDefaultValue}
        autoOpenOnMount={isBlankTriggered}
        onOpenChange={(open) => {
          if ((blankVirtual || editRequest?.mode === "trigger") && !open) {
            onEditComplete?.("blur");
          }
        }}
        onSelect={(resPath) => {
          if (!resPath) {
            onChange({ kind: "null" });
            return;
          }
          const resType = inferExtResourceType(resPath, field.resourceType);
          onChange((draftDoc) => {
            const extId = ensureExtResource(draftDoc, resPath, resType, index);
            return { kind: "ext_resource", id: extId };
          });
        }}
      />
    );
  }

  // 10. SINGLE SUB_RESOURCE (inline SubResource OR external .tres ExtResource OR empty Resource slot)
  if (field.kind === "sub_resource") {
    if (readOnly) {
      if (effective?.kind === "ext_resource") {
        const ext = doc.extResources.find((e) => e.id === effective.id);
        const curPath = ext?.path ?? "";
        const label = curPath
          ? curPath.split("/").pop() ?? curPath
          : `Ext(${effective.id})`;
        return (
          <div
            onClick={(e) => {
              e.stopPropagation();
              onSelectCell?.();
            }}
            data-tooltip={curPath || undefined}
            className={`w-full min-w-0 flex items-center gap-1.5 px-1.5 rounded select-none cursor-default truncate ${controlH} ${defaultTextCls}`}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-[#6ba587] shrink-0" />
            <span className={`${fontCls} truncate`}>{label}</span>
          </div>
        );
      }
      if (effective?.kind === "sub_resource") {
        const sub = doc.subResources.find((s) => s.id === effective.id);
        const twoFieldSpec = getTwoFieldSubResourceSpec(field, index);
        if (twoFieldSpec && sub) {
          const propA = sub.properties.find(
            (p) => p.key === twoFieldSpec.fieldA.name
          );
          const propB = sub.properties.find(
            (p) => p.key === twoFieldSpec.fieldB.name
          );
          const [slotACls, slotBCls] = getTwoFieldSlotClasses(
            twoFieldSpec.fieldA,
            twoFieldSpec.fieldB
          );
          return (
            <div className="flex items-center gap-1 w-full min-w-0">
              <div className={slotACls}>
                <CellEditor
                  projectRoot={projectRoot}
                  field={twoFieldSpec.fieldA}
                  value={propA?.value}
                  doc={doc}
                  index={index}
                  compact
                  inlinePair
                  rowDensity={rowDensity}
                  readOnly
                  onSelectCell={onSelectCell}
                  onChange={() => {}}
                />
              </div>
              <div className={slotBCls}>
                <CellEditor
                  projectRoot={projectRoot}
                  field={twoFieldSpec.fieldB}
                  value={propB?.value}
                  doc={doc}
                  index={index}
                  compact
                  inlinePair
                  rowDensity={rowDensity}
                  readOnly
                  onSelectCell={onSelectCell}
                  onChange={() => {}}
                />
              </div>
            </div>
          );
        }
        const info = sub
          ? summarizeSubResource(doc, sub, index)
          : { className: `SubResource(${effective.id})`, summary: "" };
        const label = info.summary
          ? `${info.className}: ${info.summary}`
          : info.className;
        const dotCls = sub ? mutedDotClass(info.className) : "bg-[#71717a]";
        return (
          <div
            onClick={(e) => {
              e.stopPropagation();
              onSelectCell?.();
            }}
            data-tooltip={label}
            className={`w-full min-w-0 overflow-hidden flex items-center gap-1.5 rounded border ${fontCls} text-left select-none cursor-default ${controlH} ${
              compact ? "px-1.5" : "px-2"
            } bg-[#232328] border-[#2f2f37] text-[#c4c4cc]`}
          >
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotCls}`} />
            <span className="truncate">{label}</span>
          </div>
        );
      }
      return <div className={controlH} />;
    }

    const cellMode = resolveSingleSubResourceCellMode(
      field,
      value,
      index,
      Boolean(compact && onMutateDoc)
    );

    if (cellMode === "inline_two_field" && onMutateDoc) {
      const twoFieldSpec = getTwoFieldSubResourceSpec(field, index);
      if (twoFieldSpec) {
        const sub =
          effective?.kind === "sub_resource"
            ? doc.subResources.find((s) => s.id === effective.id)
            : undefined;

        return (
          <SingleTwoFieldInlineEditor
            projectRoot={projectRoot}
            field={field}
            spec={twoFieldSpec}
            sub={sub}
            doc={doc}
            index={index}
            controlH={controlH}
            rowDensity={rowDensity}
            onMutateDoc={onMutateDoc}
            onOpenSubResourceDrawer={onOpenSubResourceDrawer}
            onSelectCell={onSelectCell}
            deferSubEdit={compositeDefer}
          />
        );
      }
    }

    if (cellMode === "inline_ext_picker") {
      let curPath = "";
      let missingExtPlaceholder = "";
      if (effective?.kind === "ext_resource") {
        const ext = doc.extResources.find((e) => e.id === effective.id);
        if (ext) {
          curPath = ext.path;
        } else {
          missingExtPlaceholder = `Ext(${effective.id})`;
        }
      }
      const subChoices = getSubResourceClassChoices(field.resourceType, index);

      return (
        <ExtResourcePicker
          projectRoot={projectRoot}
          currentPath={curPath}
          resourceType={field.resourceType}
          index={index}
          compact={compact}
          controlHeightClass={controlH}
          fontCls={fontCls}
          placeholder={missingExtPlaceholder}
          triggerOpenToken={triggerOpenToken}
          onTriggerClick={onSelectCell}
          deferOpenUntilSelected={deferSubEdit}
          selectOnlyOnClick={Boolean(gridManaged)}
          isSelected={Boolean(isSelected)}
          isDefaultValue={isDefaultValue}
          leadingIndicator="dot"
          inlineSubResourceChoices={subChoices}
          autoOpenOnMount={isBlankTriggered}
          onOpenChange={(open) => {
            if (blankVirtual && !open) {
              onEditComplete?.("blur");
            }
          }}
          onCreateSubResource={(className) => {
            onSelectCell?.();
            onChange((draftDoc) => {
              const created = createSubResourceForClass(
                draftDoc,
                className,
                index
              );
              return { kind: "sub_resource", id: created.id };
            });
            if (!suppressSubResourceDrawerOnCreate) {
              onOpenSubResourceDrawer?.();
            }
          }}
          onSelect={(resPath) => {
            if (!resPath) {
              onChange({ kind: "null" });
              return;
            }
            const resType = inferExtResourceType(resPath, "Resource");
            onChange((draftDoc) => {
              const extId = ensureExtResource(
                draftDoc,
                resPath,
                resType,
                index
              );
              return { kind: "ext_resource", id: extId };
            });
          }}
        />
      );
    }

    // Inline SubResource (e.g. DamageProfile): keep existing summary button -> opens right drawer
    let label = "";
    let dotCls: string | null = null;
    if (effective?.kind === "sub_resource") {
      const sub = doc.subResources.find((s) => s.id === effective.id);
      if (sub) {
        const { className, summary } = summarizeSubResource(doc, sub, index);
        label = summary ? `${className}: ${summary}` : className;
        dotCls = mutedDotClass(className);
      } else {
        label = `SubResource(${effective.id})`;
        dotCls = "bg-[#71717a]";
      }
    }

    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onSelectCell?.();
          onOpenSubResourceDrawer?.();
        }}
        className={`w-full min-w-0 overflow-hidden flex items-center justify-between gap-1.5 rounded border ${fontCls} text-left transition-colors ${controlH} ${
          compact ? "px-1.5" : "px-2"
        } bg-[#25252a] border-[#35353d] text-[#d4d4d8] hover:border-[#4b4b56] hover:bg-[#2a2a31]`}
      >
        <span className="truncate flex items-center gap-1.5 min-w-0">
          {dotCls && <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotCls}`} />}
          <span className="truncate">{label}</span>
        </span>
        <ChevronRight className="w-3.5 h-3.5 shrink-0 text-[#71717a]" />
      </button>
    );
  }

  // 11. ARRAY[SUB_RESOURCE]
  if (field.kind === "array" && field.elementKind === "sub_resource") {
    const items =
      effective?.kind === "typed_array" || effective?.kind === "array"
        ? effective.items
        : [];

    if (readOnly) {
      if (items.length === 0) return <div className={controlH} />;
      return (
        <div
          onClick={(e) => {
            e.stopPropagation();
            onSelectCell?.();
          }}
          className={`w-full ${controlH} flex items-center justify-start gap-1 px-1.5 rounded overflow-hidden text-left select-none cursor-default`}
        >
          <span
            className={`px-1 py-0.2 rounded bg-[#2c2c33] ${CELL_AUX_FONT_CLS} leading-none font-mono tabular-nums text-[#a1a1aa] shrink-0`}
          >
            {items.length}
          </span>
          {items.slice(0, 2).map((item, idx) => {
            if (item.kind === "sub_resource") {
              const sub = doc.subResources.find((s) => s.id === item.id);
              const info = sub
                ? summarizeSubResource(doc, sub, index)
                : { className: "Sub", summary: item.id };
              const shortCls = shortenClassNameForChip(info.className);
              return (
                <span
                  key={idx}
                  data-tooltip={`${info.className}${
                    info.summary ? ": " + info.summary : ""
                  }`}
                  className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-[#232328] border border-[#303038] text-[#c4c4cc] ${CELL_CHIP_FONT_CLS} leading-tight truncate min-w-0 max-w-[140px]`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${mutedDotClass(
                      info.className
                    )}`}
                  />
                  <span className="truncate">
                    {info.summary
                      ? `${shortCls}: ${info.summary}`
                      : info.className}
                  </span>
                </span>
              );
            }
            if (item.kind === "ext_resource") {
              const ext = doc.extResources.find((e) => e.id === item.id);
              const short = ext?.path.split("/").pop() ?? item.id;
              return (
                <span
                  key={idx}
                  data-tooltip={ext?.path || undefined}
                  className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-[#232328] border border-[#303038] text-[#c4c4cc] ${CELL_CHIP_FONT_CLS} leading-tight truncate min-w-0 max-w-[120px]`}
                >
                  <span className="w-1.5 h-1.5 rounded-full shrink-0 bg-[#6ba587]" />
                  <span className="truncate">{short}</span>
                </span>
              );
            }
            return null;
          })}
          {items.length > 2 && (
            <span
              className={`${CELL_AUX_FONT_CLS} leading-none font-mono tabular-nums text-[#71717a] shrink-0`}
            >
              +{items.length - 2}
            </span>
          )}
        </div>
      );
    }

    const twoFieldSpec =
      compact && onMutateDoc ? getTwoFieldSubResourceSpec(field, index) : null;

    if (twoFieldSpec && onMutateDoc) {
      return (
        <TwoFieldInlineArrayEditor
          projectRoot={projectRoot}
          field={field}
          spec={twoFieldSpec}
          items={items}
          doc={doc}
          index={index}
          controlH={controlH}
          rowDensity={rowDensity}
          onMutateDoc={onMutateDoc}
          onOpenSubResourceDrawer={onOpenSubResourceDrawer}
          onSelectCell={onSelectCell}
          deferSubEdit={compositeDefer}
        />
      );
    }

    if (gridManaged) {
      return (
        <div
          onClick={(e) => {
            e.stopPropagation();
            if (e.shiftKey || e.ctrlKey || e.metaKey) return;
            if (
              document.activeElement instanceof HTMLElement &&
              document.activeElement.dataset.imeProxy !== "true"
            ) {
              document.activeElement.blur();
            }
            onSelectCell?.();
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            if (e.shiftKey || e.ctrlKey || e.metaKey) return;
            onSelectCell?.();
            onOpenSubResourceDrawer?.();
          }}
          className="relative flex items-center w-full min-w-0 gap-1"
        >
          <div
            className={`flex-1 min-w-0 flex items-center justify-start gap-1 px-1 rounded overflow-hidden text-left select-none cursor-default ${controlH}`}
          >
            {items.length > 0 && (
              <div className="flex items-center gap-1 overflow-hidden flex-1 min-w-0">
                <span
                  className={`px-1 py-0.2 rounded bg-[#2c2c33] ${CELL_AUX_FONT_CLS} leading-none font-mono tabular-nums text-[#a1a1aa] shrink-0`}
                >
                  {items.length}
                </span>
                {items.slice(0, 2).map((item, idx) => {
                  if (item.kind === "sub_resource") {
                    const sub = doc.subResources.find((s) => s.id === item.id);
                    const info = sub
                      ? summarizeSubResource(doc, sub, index)
                      : { className: "Sub", summary: item.id };
                    const shortCls = shortenClassNameForChip(info.className);
                    return (
                      <span
                        key={idx}
                        data-tooltip={`${info.className}${
                          info.summary ? ": " + info.summary : ""
                        }`}
                        className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-[#25252b] border border-[#34343c] text-[#d4d4d8] ${CELL_CHIP_FONT_CLS} leading-tight truncate min-w-0 max-w-[140px]`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${mutedDotClass(
                            info.className
                          )}`}
                        />
                        <span className="truncate">
                          {info.summary
                            ? `${shortCls}: ${info.summary}`
                            : info.className}
                        </span>
                      </span>
                    );
                  }
                  if (item.kind === "ext_resource") {
                    const ext = doc.extResources.find((e) => e.id === item.id);
                    const short = ext?.path.split("/").pop() ?? item.id;
                    return (
                      <span
                        key={idx}
                        data-tooltip={ext?.path || undefined}
                        className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-[#25252b] border border-[#34343c] text-[#d4d4d8] ${CELL_CHIP_FONT_CLS} leading-tight truncate min-w-0 max-w-[120px]`}
                      >
                        <span className="w-1.5 h-1.5 rounded-full shrink-0 bg-[#6ba587]" />
                        <span className="truncate">{short}</span>
                      </span>
                    );
                  }
                  return null;
                })}
                {items.length > 2 && (
                  <span
                    className={`${CELL_AUX_FONT_CLS} leading-none font-mono tabular-nums text-[#71717a] shrink-0`}
                  >
                    +{items.length - 2}
                  </span>
                )}
              </div>
            )}
          </div>
          <button
            type="button"
            tabIndex={-1}
            data-no-cell-select="true"
            data-tooltip={t("cell.inspectInDrawer")}
            aria-label={t("cell.inspectInDrawer")}
            onMouseDown={(e) => {
              if (e.button === 0) e.stopPropagation();
            }}
            onClick={(e) => {
              e.stopPropagation();
              e.currentTarget.blur();
              onSelectCell?.();
              onOpenSubResourceDrawer?.();
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            className={`p-0.5 rounded shrink-0 transition-opacity cursor-pointer ${
              items.length > 0
                ? "text-[#71717a] hover:text-[#e4e4e7] hover:bg-[#303038] opacity-100"
                : isSelected
                ? "text-[#8a8a96] hover:text-[#e4e4e7] hover:bg-[#303038] opacity-100"
                : "text-[#71717a] hover:text-[#e4e4e7] hover:bg-[#303038] opacity-0 group-hover/cell:opacity-100"
            }`}
          >
            {items.length === 0 ? (
              <Plus className="w-3 h-3" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
          </button>
        </div>
      );
    }

    if (items.length === 0) {
      return (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onSelectCell?.();
            onOpenSubResourceDrawer?.();
          }}
          className={`w-full ${controlH} flex items-center justify-end gap-1 px-1.5 rounded border border-transparent hover:border-[#383842] hover:bg-[#25252b] opacity-0 group-hover/cell:opacity-100 focus:opacity-100 transition-opacity`}
        >
          <Plus className="w-3 h-3 text-[#71717a]" />
          <ChevronRight className="w-3.5 h-3.5 text-[#71717a]" />
        </button>
      );
    }

    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onSelectCell?.();
          onOpenSubResourceDrawer?.();
        }}
        className={`w-full ${controlH} flex items-center justify-start gap-1 px-1.5 rounded border border-transparent hover:border-[#383842] hover:bg-[#25252b] transition-colors overflow-hidden text-left`}
      >
        <div className="flex items-center gap-1 overflow-hidden flex-1 min-w-0">
          <span
            className={`px-1 py-0.2 rounded bg-[#2c2c33] ${CELL_AUX_FONT_CLS} leading-none font-mono tabular-nums text-[#a1a1aa] shrink-0`}
          >
            {items.length}
          </span>
          {items.slice(0, 2).map((item, idx) => {
            if (item.kind === "sub_resource") {
              const sub = doc.subResources.find((s) => s.id === item.id);
              const info = sub
                ? summarizeSubResource(doc, sub, index)
                : { className: "Sub", summary: item.id };
              const shortCls = shortenClassNameForChip(info.className);
              return (
                <span
                  key={idx}
                  data-tooltip={`${info.className}${
                    info.summary ? ": " + info.summary : ""
                  }`}
                  className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-[#25252b] border border-[#34343c] text-[#d4d4d8] ${CELL_CHIP_FONT_CLS} leading-tight truncate min-w-0 max-w-[140px]`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${mutedDotClass(
                      info.className
                    )}`}
                  />
                  <span className="truncate">
                    {info.summary
                      ? `${shortCls}: ${info.summary}`
                      : info.className}
                  </span>
                </span>
              );
            }
            if (item.kind === "ext_resource") {
              const ext = doc.extResources.find((e) => e.id === item.id);
              const short = ext?.path.split("/").pop() ?? item.id;
              return (
                <span
                  key={idx}
                  className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-[#25252b] border border-[#34343c] text-[#d4d4d8] ${CELL_CHIP_FONT_CLS} leading-tight truncate min-w-0 max-w-[120px]`}
                >
                  <span className="w-1.5 h-1.5 rounded-full shrink-0 bg-[#6ba587]" />
                  <span className="truncate">{short}</span>
                </span>
              );
            }
            return null;
          })}
          {items.length > 2 && (
            <span
              className={`${CELL_AUX_FONT_CLS} leading-none font-mono tabular-nums text-[#71717a] shrink-0`}
            >
              +{items.length - 2}
            </span>
          )}
        </div>
        <ChevronRight className="w-3.5 h-3.5 text-[#71717a] shrink-0 ml-auto" />
      </button>
    );
  }

  // 12. SIMPLE ARRAY[T] (anchored popover + path/resource picker + Pointer Events reorder)
  if (isFlattenableSimpleArrayField(field)) {
    const items =
      effective?.kind === "typed_array" || effective?.kind === "array"
        ? effective.items
        : [];
    if (readOnly) {
      if (items.length === 0) return <div className={controlH} />;
      const enumOpts = getEnumOptions(field, index);
      const formatReadOnlyChip = (it: TresValue): string => {
        if (field.elementKind === "enum" && it.kind === "int") {
          return (
            enumOpts.find((o) => o.value === it.value)?.name ?? String(it.value)
          );
        }
        if (it.kind === "string" || it.kind === "string_name") {
          return it.value.split("/").pop() || it.value || '""';
        }
        if (it.kind === "bool") return it.value ? "true" : "false";
        if (it.kind === "int" || it.kind === "float") return numericText(it);
        if (it.kind === "vector2" || it.kind === "vector2i") {
          return `(${it.x},${it.y})`;
        }
        if (it.kind === "color") {
          return rgbaToHex(it.r, it.g, it.b).toUpperCase();
        }
        if (it.kind === "ext_resource") {
          const ext = doc.extResources.find((e) => e.id === it.id);
          return ext ? ext.path.split("/").pop() || ext.path : `Ext(${it.id})`;
        }
        if (it.kind === "null") return "null";
        return formatTresValue(it);
      };
      return (
        <div
          onClick={(e) => {
            e.stopPropagation();
            onSelectCell?.();
          }}
          className={`w-full flex items-center gap-1 px-1.5 rounded overflow-hidden text-left select-none cursor-default ${controlH}`}
        >
          <span
            className={`px-1 py-0.2 rounded bg-[#2c2c33] ${CELL_AUX_FONT_CLS} leading-none font-mono tabular-nums text-[#a1a1aa] shrink-0`}
          >
            {items.length}
          </span>
          {items.slice(0, 3).map((it, idx) => (
            <span
              key={idx}
              className={`px-1.5 py-0.2 rounded bg-[#232328] border border-[#303038] ${
                isDefaultValue ? "text-[#71717a]" : "text-[#c4c4cc]"
              } ${CELL_CHIP_FONT_CLS} leading-tight truncate min-w-0 max-w-[110px]`}
            >
              {formatReadOnlyChip(it)}
            </span>
          ))}
          {items.length > 3 && (
            <span
              className={`${CELL_AUX_FONT_CLS} leading-none font-mono tabular-nums text-[#71717a] shrink-0`}
            >
              +{items.length - 3}
            </span>
          )}
        </div>
      );
    }
    const updateItems = (nextItems: TresValue[]) => {
      onChange((draftDoc) =>
        buildTypedArrayValue(draftDoc, field, nextItems, index)
      );
    };
    const updateItemWithDraft = (idx: number, updater: CellValueUpdater) => {
      onChange((draftDoc) => {
        const nextItems = items.map((it) => structuredClone(it));
        const nextVal =
          typeof updater === "function" ? updater(draftDoc) : updater;
        nextItems[idx] = nextVal;
        return buildTypedArrayValue(draftDoc, field, nextItems, index);
      });
    };

    return (
      <PrimitiveOrPathArrayEditor
        projectRoot={projectRoot}
        field={field}
        items={items}
        doc={doc}
        index={index}
        columnSamplePaths={columnSamplePaths}
        compact={compact}
        controlH={controlH}
        fontCls={fontCls}
        triggerOpenToken={triggerOpenToken}
        onTriggerClick={onSelectCell}
        onUpdateItems={updateItems}
        onUpdateItemWithDraft={updateItemWithDraft}
        isDefaultValue={isDefaultValue}
        selectOnlyOnClick={arraySelectOnlyOnClick || gridManaged}
        isSelected={isSelected}
        autoOpenOnMount={isBlankTriggered}
        onOpenChange={(open) => {
          if (blankVirtual && !open) {
            onEditComplete?.("blur");
          }
        }}
      />
    );
  }

  // 12b. STRONGLY-TYPED DICTIONARY[K, V] (Godot 4.4+)
  if (field.kind === "dictionary") {
    const entries =
      effective?.kind === "typed_dict" || effective?.kind === "dict"
        ? effective.entries
        : [];
    return (
      <TypedDictCell
        projectRoot={projectRoot}
        field={field}
        entries={entries}
        doc={doc}
        index={index}
        keySuggestions={dictKeySuggestions}
        compact={compact}
        controlH={controlH}
        fontCls={fontCls}
        readOnly={readOnly}
        isSelected={isSelected}
        isDefaultValue={isDefaultValue}
        triggerOpenToken={triggerOpenToken}
        onTriggerClick={onSelectCell}
        onChange={onChange}
        onOpenSubResourceDrawer={onOpenSubResourceDrawer}
        autoOpenOnMount={isBlankTriggered}
        onOpenChange={(open) => {
          if (blankVirtual && !open) {
            onEditComplete?.("blur");
          }
        }}
      />
    );
  }

  // 13. READONLY COMPLEX BUILT-IN TYPES
  if (!effective || effective.kind === "null") {
    return <div className={controlH} />;
  }
  if (
    (effective.kind === "typed_array" || effective.kind === "array") &&
    effective.items.length === 0
  ) {
    return <div className={controlH} />;
  }

  let readonlyLabel = field.rawType || t("common.readonly");
  if (effective.kind === "sub_resource") {
    const sub = doc.subResources.find((s) => s.id === effective.id);
    readonlyLabel = sub ? sub.type : `SubResource(${effective.id})`;
  } else if (effective.kind === "typed_array" || effective.kind === "array") {
    readonlyLabel = `${field.rawType} [${effective.items.length}]`;
  } else if (effective.kind === "dict" || effective.kind === "typed_dict") {
    readonlyLabel = `${field.rawType} {${effective.entries.length}}`;
  }

  return (
    <div
      className={`w-full min-w-0 flex items-center justify-start gap-1.5 px-1.5 rounded bg-[#232328] border border-[#303036] ${CELL_CHIP_FONT_CLS} text-[#8a8a96] select-none truncate ${controlH}`}
    >
      <Lock className="w-3 h-3 shrink-0 text-[#71717a]" />
      <span className="truncate">{readonlyLabel}</span>
    </div>
  );
};
