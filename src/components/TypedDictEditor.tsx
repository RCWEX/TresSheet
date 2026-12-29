import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, ListPlus, Pencil, Plus, Trash2, X } from "lucide-react";
import {
  GdEnumOption,
  GdFieldDef,
  GdFieldKind,
  GdProjectIndex,
  TresDocument,
  TresValue,
} from "../godot/types";
import { formatTresValue } from "../godot/tresSerializer";
import { numericText } from "../godot/numericValue";
import {
  buildTypedDictValue,
  createSubResourceForClass,
  ensureExtResource,
  getSubResourceClassChoices,
  inferExtResourceType,
} from "../godot/subResourceOps";
import { isFlattenableSimpleArrayField } from "../godot/flattenedArrayOps";
import {
  areDictKeysEqual,
  computeDictEntryColumnTracks,
  createDictValueFieldDef,
  filterDictKeySuggestions,
  generateNextUniqueDictKey,
  getDictEntryDefaultValue,
  getDictKeyEnumOptions,
  getDictValueDefaultForKind,
  getDictValueEnumOptions,
  getMissingEnumDictKeysInEntries,
  hasDuplicateDictKey,
  hasDuplicateExtResourceDictKey,
  isDrawerDictField,
  isSimpleDictValueKind,
  truncateDictPreviewText,
} from "../godot/typedDictOps";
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
  shouldDismissPopoverOnScroll,
} from "../utils/pickerLayout";
import { CellEditCompleteAction, DraftParsedInput } from "./DraftParsedInput";
import { ExtResourcePicker } from "./ExtResourcePicker";
import { useI18n } from "../i18n";
import {
  CellEditor,
  CellEditRequest,
  CellLocalizationContext,
  CellValueUpdater,
  CompactEnumSelect,
  hexToRgb,
  rgbaToHex,
  shortenClassNameForChip,
  summarizeSubResource,
} from "./CellEditor";

const CELL_CHIP_FONT_CLS =
  "text-[length:max(10px,calc(var(--ts-font-size,12px)*0.92))]";
const CELL_AUX_FONT_CLS =
  "text-[length:max(10px,calc(var(--ts-font-size,12px)*0.85))]";

/**
 * Formats a dictionary key or value atom for compact previews in table cells & tooltips.
 */
export function formatDictAtomChip(
  val: TresValue,
  kind: GdFieldKind | undefined,
  enumOpts: GdEnumOption[],
  doc: TresDocument,
  index: GdProjectIndex,
  options?: { shortSubResourceOnly?: boolean }
): string {
  if (kind === "enum" && (val.kind === "int" || val.kind === "float")) {
    const iv = Math.trunc(val.value);
    return enumOpts.find((o) => o.value === iv)?.name ?? String(iv);
  }
  if (kind === "flags" && val.kind === "int") {
    const active = enumOpts
      .filter((o) => (val.value & o.value) !== 0)
      .map((o) => o.name);
    return active.length > 0 ? active.join("|") : "0";
  }
  if (val.kind === "string" || val.kind === "string_name") {
    if (!val.value) return '""';
    if (val.value.startsWith("res://")) {
      return val.value.split("/").pop() || val.value;
    }
    return val.value;
  }
  if (val.kind === "bool") return val.value ? "true" : "false";
  if (val.kind === "int" || val.kind === "float") return numericText(val);
  if (val.kind === "vector2" || val.kind === "vector2i") {
    return `(${val.x},${val.y})`;
  }
  if (val.kind === "color") {
    return rgbaToHex(val.r, val.g, val.b).toUpperCase();
  }
  if (val.kind === "ext_resource") {
    const ext = doc.extResources.find((e) => e.id === val.id);
    return ext ? ext.path.split("/").pop() || ext.path : `Ext(${val.id})`;
  }
  if (val.kind === "sub_resource") {
    const sub = doc.subResources.find((s) => s.id === val.id);
    if (!sub) return `Sub(${val.id})`;
    const info = summarizeSubResource(doc, sub, index);
    const shortCls = shortenClassNameForChip(info.className);
    if (options?.shortSubResourceOnly) return shortCls;
    return info.summary ? `${shortCls}(${info.summary})` : shortCls;
  }
  if (val.kind === "array" || val.kind === "typed_array") {
    return `[${val.items.length}]`;
  }
  if (val.kind === "dict" || val.kind === "typed_dict") {
    return `{${val.entries.length}}`;
  }
  if (val.kind === "null") return "null";
  return formatTresValue(val);
}

export interface DictPreviewPayload {
  rows: [string, string][];
  total: number;
}

/**
 * Builds structured hover preview data (up to `maxRows` entries, each key/value
 * truncated to `maxAtomChars` so long strings never overflow the floating tooltip).
 */
export function buildDictPreviewData(
  field: GdFieldDef,
  entries: readonly { key: TresValue; value: TresValue }[],
  doc: TresDocument,
  index: GdProjectIndex,
  maxRows = 10,
  maxAtomChars = 50
): DictPreviewPayload {
  const keyEnumOpts = getDictKeyEnumOptions(field, index);
  const valEnumOpts = getDictValueEnumOptions(field, index);
  const rows: [string, string][] = entries.slice(0, maxRows).map((entry) => {
    const rawK = formatDictAtomChip(
      entry.key,
      field.keyKind,
      keyEnumOpts,
      doc,
      index,
      { shortSubResourceOnly: true }
    );
    const rawV = formatDictAtomChip(
      entry.value,
      field.valueKind,
      valEnumOpts,
      doc,
      index,
      { shortSubResourceOnly: true }
    );
    return [
      truncateDictPreviewText(rawK, maxAtomChars),
      truncateDictPreviewText(rawV, maxAtomChars),
    ];
  });
  return { rows, total: entries.length };
}

// =========================================================================
// Strongly-Typed Key Control with Real-Time Uniqueness Guard
// =========================================================================

export interface TypedDictKeyControlProps {
  projectRoot: string | null;
  field: GdFieldDef;
  entries: readonly { key: TresValue; value: TresValue }[];
  rowIdx: number;
  currentKey: TresValue;
  doc: TresDocument;
  index: GdProjectIndex;
  ownerPopoverId?: string;
  /** Sheet-wide String / StringName key candidates sorted by frequency */
  keySuggestions?: readonly string[];
  /** Compact inline mode for Mode B flattened dictionary table cells */
  compact?: boolean;
  controlH?: string;
  fontCls?: string;
  deferFocusUntilSelected?: boolean;
  onSelectCell?: () => void;
  onFocusEdit?: () => void;
  onTabNext?: () => void;
  onEditComplete?: (action: CellEditCompleteAction) => void;
  onCommitKey: (nextKey: TresValue) => void;
  onCommitKeyWithDraft: (updater: (draftDoc: TresDocument) => TresValue) => void;
}

export const TypedDictKeyControl: React.FC<TypedDictKeyControlProps> = ({
  projectRoot,
  field,
  entries,
  rowIdx,
  currentKey,
  doc,
  index,
  ownerPopoverId,
  keySuggestions,
  compact = false,
  controlH = "h-7",
  fontCls = "text-xs",
  deferFocusUntilSelected = false,
  onSelectCell,
  onFocusEdit,
  onTabNext,
  onEditComplete,
  onCommitKey,
  onCommitKeyWithDraft,
}) => {
  const { t } = useI18n();
  const keyKind = field.keyKind;
  const [dupError, setDupError] = useState<string | null>(null);
  const hCls = compact ? controlH : "h-7";
  const fCls = compact ? fontCls : "text-xs";
  const compactBoxCls = compact
    ? `${hCls} px-1 bg-[#232328]/70 border hover:border-[#44444e] focus:bg-[#2a2a2f] ${fCls}`
    : `${hCls} px-2 bg-[#2a2a2f] border ${fCls}`;

  // Local text draft for String / StringName / int / float / flags keys
  const formatTextKey = (k: TresValue): string => {
    if (k.kind === "string" || k.kind === "string_name") return k.value;
    if (k.kind === "int" || k.kind === "float") return numericText(k);
    return "";
  };
  const [textDraft, setTextDraft] = useState<string>(() =>
    formatTextKey(currentKey)
  );
  const [isTextFocused, setIsTextFocused] = useState(false);
  const [hasLocalEdit, setHasLocalEdit] = useState(false);
  const hasLocalEditRef = useRef(false);
  hasLocalEditRef.current = hasLocalEdit;
  const [isComposing, setIsComposing] = useState(false);
  const skipNextBlurRef = useRef(false);
  const textInputRef = useRef<HTMLInputElement>(null);
  const suggestPopRef = useRef<HTMLDivElement>(null);
  const [isSuggestOpen, setIsSuggestOpen] = useState(false);
  const [isFilteringByInput, setIsFilteringByInput] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(-1);
  const [suggestLayout, setSuggestLayout] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    width: number;
    maxHeight: number;
  }>({ top: 0, left: 0, width: 160, maxHeight: 200 });

  const formattedCurrentKey = formatTextKey(currentKey);
  const isTextDraftClean =
    !hasLocalEdit && !isComposing && !dupError && textDraft === formattedCurrentKey;

  const isStringKeyKind = keyKind === "String" || keyKind === "StringName";
  const filteredSuggestions =
    isStringKeyKind && keySuggestions && keySuggestions.length > 0
      ? filterDictKeySuggestions(keySuggestions, entries, rowIdx, textDraft, {
          filterByQuery: isFilteringByInput,
        })
      : [];
  const showSuggestPopover =
    isStringKeyKind &&
    isTextFocused &&
    isSuggestOpen &&
    filteredSuggestions.length > 0;

  // Keep highlighted index within filtered bounds
  useEffect(() => {
    if (highlightedIdx >= filteredSuggestions.length) {
      setHighlightedIdx(-1);
    }
  }, [filteredSuggestions.length, highlightedIdx]);

  // Anchor suggestion dropdown to the key input with viewport clamping & flip-upward support
  useLayoutEffect(() => {
    if (!showSuggestPopover) return;
    const updateLayout = () => {
      const inputEl = textInputRef.current;
      if (!inputEl) return;
      const r = inputEl.getBoundingClientRect();
      const viewportW =
        document.documentElement.clientWidth || window.innerWidth;
      const viewportH =
        document.documentElement.clientHeight || window.innerHeight;
      const width = Math.min(280, Math.max(160, Math.round(r.width)));
      const layout = computeAnchoredPopoverLayout(
        { top: r.top, bottom: r.bottom, left: r.left, width: r.width },
        viewportW,
        viewportH,
        {
          width,
          preferredHeight: Math.min(200, filteredSuggestions.length * 26 + 10),
          maxHeight: 200,
          minHeight: 72,
          viewportMargin: 8,
          gap: 3,
        }
      );
      setSuggestLayout({
        top: layout.top,
        bottom: layout.bottom,
        left: layout.left,
        width,
        maxHeight: layout.maxHeight,
      });
    };
    updateLayout();
    window.addEventListener("resize", updateLayout);
    return () => window.removeEventListener("resize", updateLayout);
  }, [showSuggestPopover, filteredSuggestions.length]);

  // Dismiss suggestion dropdown on external scroll (e.g. DataGrid or Drawer scrolling)
  useEffect(() => {
    if (!showSuggestPopover) return;
    const onScroll = (e: Event) => {
      if (shouldDismissPopoverOnScroll(e.target, suggestPopRef.current)) {
        setIsSuggestOpen(false);
        setHighlightedIdx(-1);
      }
    };
    window.addEventListener("scroll", onScroll, true);
    return () => window.removeEventListener("scroll", onScroll, true);
  }, [showSuggestPopover]);

  // Keep keyboard-highlighted suggestion scrolled into view
  useEffect(() => {
    if (!showSuggestPopover || highlightedIdx < 0) return;
    const itemEl = suggestPopRef.current?.querySelector<HTMLElement>(
      `[data-suggest-idx="${highlightedIdx}"]`
    );
    itemEl?.scrollIntoView({ block: "nearest" });
  }, [showSuggestPopover, highlightedIdx]);

  // Sync external key updates when not actively editing text
  useEffect(() => {
    if (!isTextFocused) {
      setTextDraft(formatTextKey(currentKey));
      setDupError(null);
      hasLocalEditRef.current = false;
      setHasLocalEdit(false);
      setIsSuggestOpen(false);
      setIsFilteringByInput(false);
      setHighlightedIdx(-1);
    }
  }, [currentKey, isTextFocused]);

  // Clear transient resource/composite duplicate error when entries change
  useEffect(() => {
    setDupError(null);
  }, [entries.length, rowIdx]);

  const handleDeferMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    if (deferFocusUntilSelected && e.button === 0 && e.detail === 1) {
      e.preventDefault();
      e.stopPropagation();
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      onSelectCell?.();
    }
  };

  // 1. ENUM KEY — disables already-used enum values
  if (keyKind === "enum") {
    const opts = getDictKeyEnumOptions(field, index);
    const curInt =
      currentKey.kind === "int" || currentKey.kind === "float"
        ? Math.trunc(currentKey.value)
        : opts[0]?.value ?? 0;
    const disabledValues = new Set<number>();
    for (let i = 0; i < entries.length; i++) {
      if (i === rowIdx) continue;
      const k = entries[i].key;
      if (k.kind === "int" || k.kind === "float") {
        disabledValues.add(Math.trunc(k.value));
      }
    }
    return (
      <div className="w-full min-w-0">
        <CompactEnumSelect
          options={opts}
          value={curInt}
          isImplicitDefault={false}
          compact={compact}
          minimalChevron={compact}
          controlH={hCls}
          fontCls={fCls}
          ownerPopoverId={ownerPopoverId}
          disabledValues={disabledValues}
          deferOpenUntilSelected={deferFocusUntilSelected}
          onTriggerClick={onSelectCell}
          onChange={(nextVal) => {
            const candidate: TresValue = { kind: "int", value: nextVal };
            if (hasDuplicateDictKey(entries, rowIdx, candidate, doc)) return;
            onCommitKey(candidate);
          }}
        />
      </div>
    );
  }

  // 2. BOOL KEY — max 2 entries, disables opposite when already used
  if (keyKind === "bool") {
    const curBool = currentKey.kind === "bool" ? currentKey.value : false;
    const otherUsed = hasDuplicateDictKey(
      entries,
      rowIdx,
      { kind: "bool", value: !curBool },
      doc
    );
    if (compact) {
      return (
        <div
          data-tooltip={
            otherUsed
              ? t("dict.boolOtherExistsTooltip", { val: curBool ? "true" : "false" })
              : t("dict.boolClickToggleTooltip", { val: curBool ? "true" : "false" })
          }
          onClick={(e) => {
            e.stopPropagation();
            onSelectCell?.();
          }}
          className={`inline-flex items-center justify-center shrink-0 px-0.5 ${hCls}`}
        >
          <input
            type="checkbox"
            data-bool-checkbox="true"
            tabIndex={-1}
            checked={curBool}
            disabled={otherUsed}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => {
              onSelectCell?.();
              if (otherUsed) return;
              onCommitKey({ kind: "bool", value: e.target.checked });
              e.currentTarget.blur();
            }}
            className={`w-3.5 h-3.5 rounded border-[#45454f] bg-[#2a2a2f] accent-[#5c85d6] shrink-0 ${
              otherUsed ? "opacity-55 cursor-not-allowed" : "cursor-pointer"
            }`}
          />
        </div>
      );
    }
    return (
      <button
        type="button"
        disabled={otherUsed}
        data-tooltip={otherUsed ? t("dict.boolOtherExists") : t("dict.boolToggleHint")}
        onMouseDown={handleDeferMouseDown}
        onClick={(e) => {
          e.stopPropagation();
          onSelectCell?.();
          if (otherUsed) return;
          onCommitKey({ kind: "bool", value: !curBool });
        }}
        className={`w-full ${hCls} px-2 rounded border ${fCls} font-mono text-left flex items-center justify-between transition-colors ${
          otherUsed
            ? "bg-[#232328] border-[#303038] text-[#8a8a96] cursor-not-allowed"
            : "bg-[#2a2a2f] border-[#36363e] hover:border-[#4b4b56] text-[#e4e4e7] cursor-pointer"
        }`}
      >
        <span className="truncate">{curBool ? "true" : "false"}</span>
        {otherUsed && <span className="text-[10px] text-[#63636e] shrink-0">{t("dict.uniqueBadge")}</span>}
      </button>
    );
  }

  // 3. STRING / STRINGNAME KEY — real-time uniqueness validation + clean Esc/blur revert + sheet-wide key autocomplete
  if (keyKind === "String" || keyKind === "StringName") {
    const makeKey = (s: string): TresValue =>
      keyKind === "StringName"
        ? { kind: "string_name", value: s }
        : { kind: "string", value: s };

    const handleChange = (nextStr: string) => {
      hasLocalEditRef.current = true;
      setHasLocalEdit(true);
      setIsFilteringByInput(true);
      setHighlightedIdx(-1);
      setTextDraft(nextStr);
      if (keySuggestions && keySuggestions.length > 0) {
        setIsSuggestOpen(true);
      }
      const candidate = makeKey(nextStr);
      if (hasDuplicateDictKey(entries, rowIdx, candidate, doc)) {
        setDupError(t("dict.dupKeyError"));
        return;
      }
      setDupError(null);
      onCommitKey(candidate);
    };

    const acceptSuggestion = (chosen: string) => {
      const candidate = makeKey(chosen);
      setIsSuggestOpen(false);
      setHighlightedIdx(-1);
      setIsFilteringByInput(false);
      if (hasDuplicateDictKey(entries, rowIdx, candidate, doc)) {
        setTextDraft(chosen);
        setDupError(t("dict.dupKeyError"));
        return;
      }
      setTextDraft(chosen);
      setDupError(null);
      hasLocalEditRef.current = false;
      setHasLocalEdit(false);
      onCommitKey(candidate);
    };

    const revertDraft = () => {
      hasLocalEditRef.current = false;
      setHasLocalEdit(false);
      setTextDraft(formatTextKey(currentKey));
      setDupError(null);
    };

    return (
      <div className="w-full min-w-0 flex flex-col gap-0.5">
        <input
          ref={textInputRef}
          type="text"
          data-dict-key-input="true"
          data-draft-clean={isTextDraftClean ? "true" : undefined}
          value={textDraft}
          placeholder={keyKind === "StringName" ? '&"key"' : t("dict.keyPlaceholder")}
          data-tooltip={dupError || undefined}
          onMouseDown={handleDeferMouseDown}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => {
            e.stopPropagation();
            if (document.activeElement !== e.currentTarget) {
              e.currentTarget.focus({ preventScroll: true });
            }
          }}
          onFocus={() => {
            skipNextBlurRef.current = false;
            setIsTextFocused(true);
            hasLocalEditRef.current = false;
            setHasLocalEdit(false);
            setIsFilteringByInput(false);
            setHighlightedIdx(-1);
            if (keySuggestions && keySuggestions.length > 0) {
              setIsSuggestOpen(true);
            }
            onFocusEdit?.();
          }}
          onCompositionStart={() => setIsComposing(true)}
          onCompositionEnd={() => setIsComposing(false)}
          onChange={(e) => handleChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "ArrowDown" && filteredSuggestions.length > 0) {
              e.preventDefault();
              e.stopPropagation();
              e.nativeEvent.stopImmediatePropagation();
              if (!showSuggestPopover) {
                setIsSuggestOpen(true);
                setHighlightedIdx(0);
              } else {
                setHighlightedIdx((prev) =>
                  prev < 0 || prev >= filteredSuggestions.length - 1 ? 0 : prev + 1
                );
              }
              return;
            }
            if (e.key === "ArrowUp" && filteredSuggestions.length > 0) {
              e.preventDefault();
              e.stopPropagation();
              e.nativeEvent.stopImmediatePropagation();
              if (!showSuggestPopover) {
                setIsSuggestOpen(true);
                setHighlightedIdx(filteredSuggestions.length - 1);
              } else {
                setHighlightedIdx((prev) =>
                  prev <= 0 ? filteredSuggestions.length - 1 : prev - 1
                );
              }
              return;
            }
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              e.nativeEvent.stopImmediatePropagation();
              if (showSuggestPopover) {
                setIsSuggestOpen(false);
                setHighlightedIdx(-1);
                return;
              }
              skipNextBlurRef.current = true;
              revertDraft();
              setIsTextFocused(false);
              setIsSuggestOpen(false);
              setIsFilteringByInput(false);
              setHighlightedIdx(-1);
              e.currentTarget.blur();
              onEditComplete?.("escape");
            } else if (e.key === "Enter") {
              if (
                showSuggestPopover &&
                highlightedIdx >= 0 &&
                highlightedIdx < filteredSuggestions.length
              ) {
                e.preventDefault();
                e.stopPropagation();
                e.nativeEvent.stopImmediatePropagation();
                acceptSuggestion(filteredSuggestions[highlightedIdx]);
                return;
              }
              // Unconditionally close suggestion popup on Enter so subsequent
              // sheet candidate refreshes cannot re-open it after commit.
              setIsSuggestOpen(false);
              setIsFilteringByInput(false);
              setHighlightedIdx(-1);
              if (compact) {
                e.preventDefault();
                e.stopPropagation();
                e.nativeEvent.stopImmediatePropagation();
                skipNextBlurRef.current = true;
                if (dupError) revertDraft();
                hasLocalEditRef.current = false;
                setHasLocalEdit(false);
                setIsTextFocused(false);
                e.currentTarget.blur();
                onEditComplete?.(e.shiftKey ? "shift-enter" : "enter");
              } else {
                if (dupError) revertDraft();
                hasLocalEditRef.current = false;
                setHasLocalEdit(false);
              }
            } else if (e.key === "Tab" && compact) {
              e.preventDefault();
              e.stopPropagation();
              e.nativeEvent.stopImmediatePropagation();
              skipNextBlurRef.current = true;
              if (dupError) revertDraft();
              hasLocalEditRef.current = false;
              setHasLocalEdit(false);
              setIsTextFocused(false);
              setIsSuggestOpen(false);
              setIsFilteringByInput(false);
              setHighlightedIdx(-1);
              if (!e.shiftKey && onTabNext) {
                onTabNext();
              } else {
                e.currentTarget.blur();
                onEditComplete?.(e.shiftKey ? "shift-tab" : "tab");
              }
            } else if (e.key === "Tab") {
              setIsSuggestOpen(false);
              setHighlightedIdx(-1);
            }
          }}
          onBlur={() => {
            setIsTextFocused(false);
            setIsComposing(false);
            setIsSuggestOpen(false);
            setIsFilteringByInput(false);
            setHighlightedIdx(-1);
            hasLocalEditRef.current = false;
            setHasLocalEdit(false);
            if (skipNextBlurRef.current) {
              skipNextBlurRef.current = false;
              return;
            }
            if (dupError) {
              revertDraft();
            }
            if (compact) {
              onEditComplete?.("blur");
            }
          }}
          className={`w-full ${compactBoxCls} rounded font-mono text-left text-[#e4e4e7] placeholder-[#63636e] transition-colors ${
            dupError
              ? "border-[#e58585] focus:border-[#e58585] bg-[#302022]"
              : compact
              ? "border-[#303038] focus:border-[#5c85d6]"
              : "border-[#36363e] focus:border-[#5c85d6]"
          }`}
        />
        {showSuggestPopover &&
          createPortal(
            <div
              ref={suggestPopRef}
              role="listbox"
              data-popover-open="true"
              data-dict-key-suggest="true"
              data-owner-popover={ownerPopoverId}
              style={{
                top: suggestLayout.top,
                bottom: suggestLayout.bottom,
                left: suggestLayout.left,
                width: suggestLayout.width,
                maxHeight: suggestLayout.maxHeight,
              }}
              onMouseDown={(e) => {
                // Keep input focused when clicking scrollbar/container inside the suggestion list
                e.preventDefault();
                e.stopPropagation();
              }}
              onClick={(e) => e.stopPropagation()}
              className="fixed z-[70] rounded-md border border-[#3a3a42] bg-[#1e1e21] shadow-xl shadow-black/65 py-1 overflow-y-auto ts-thin-scrollbar select-none"
            >
              {filteredSuggestions.map((sug, idx) => {
                const isActive = idx === highlightedIdx;
                return (
                  <div
                    key={sug}
                    role="option"
                    aria-selected={isActive}
                    data-suggest-idx={idx}
                    onMouseEnter={() => setHighlightedIdx(idx)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      acceptSuggestion(sug);
                    }}
                    className={`px-2 py-1 text-xs font-mono truncate cursor-pointer transition-colors ${
                      isActive
                        ? "bg-[#2b3447] text-[#eef2ff]"
                        : "text-[#d4d4d8] hover:bg-[#2a2a31]"
                    }`}
                  >
                    {sug}
                  </div>
                );
              })}
            </div>,
            document.body
          )}
        {dupError && !compact && (
          <span className="text-[10px] text-[#e58585] leading-tight px-0.5">
            {dupError}
          </span>
        )}
      </div>
    );
  }

  // 4. INT / FLAGS / FLOAT KEY — real-time numeric parsing & uniqueness validation + clean Esc/blur revert
  if (keyKind === "int" || keyKind === "flags" || keyKind === "float") {
    const isFloat = keyKind === "float";
    const parseNum = isFloat ? parseStrictFloat : parseStrictInt;

    const validateAndMaybeCommit = (raw: string, commitNow: boolean) => {
      const parsed = parseNum(raw);
      if (parsed === null) {
        if (commitNow) {
          setTextDraft(formatTextKey(currentKey));
          setDupError(null);
        }
        return;
      }
      const candidate: TresValue = isFloat
        ? { kind: "float", value: parsed }
        : { kind: "int", value: parsed };
      if (hasDuplicateDictKey(entries, rowIdx, candidate, doc)) {
        setDupError(t("dict.dupKeyError"));
        if (commitNow) {
          setTextDraft(formatTextKey(currentKey));
          setDupError(null);
        }
        return;
      }
      setDupError(null);
      if (commitNow && !areDictKeysEqual(currentKey, doc, candidate, doc)) {
        onCommitKey(candidate);
      }
    };

    return (
      <div className="w-full min-w-0 flex flex-col gap-0.5">
        <input
          type="text"
          data-dict-key-input="true"
          data-draft-clean={isTextDraftClean ? "true" : undefined}
          inputMode={isFloat ? "decimal" : "numeric"}
          value={textDraft}
          data-tooltip={dupError || undefined}
          onMouseDown={handleDeferMouseDown}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => {
            e.stopPropagation();
            if (document.activeElement !== e.currentTarget) {
              e.currentTarget.focus({ preventScroll: true });
            }
          }}
          onFocus={() => {
            skipNextBlurRef.current = false;
            setIsTextFocused(true);
            hasLocalEditRef.current = false;
            setHasLocalEdit(false);
            onFocusEdit?.();
          }}
          onCompositionStart={() => setIsComposing(true)}
          onCompositionEnd={() => setIsComposing(false)}
          onChange={(e) => {
            const v = e.target.value;
            hasLocalEditRef.current = true;
            setHasLocalEdit(true);
            setTextDraft(v);
            const parsed = parseNum(v);
            if (parsed !== null) {
              const candidate: TresValue = isFloat
                ? { kind: "float", value: parsed }
                : { kind: "int", value: parsed };
              if (hasDuplicateDictKey(entries, rowIdx, candidate, doc)) {
                setDupError(t("dict.dupKeyError"));
              } else {
                setDupError(null);
              }
            } else {
              setDupError(null);
            }
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              e.nativeEvent.stopImmediatePropagation();
              skipNextBlurRef.current = true;
              validateAndMaybeCommit(textDraft, true);
              hasLocalEditRef.current = false;
              setHasLocalEdit(false);
              setIsTextFocused(false);
              e.currentTarget.blur();
              if (compact) {
                onEditComplete?.(e.shiftKey ? "shift-enter" : "enter");
              }
            } else if (e.key === "Tab" && compact) {
              e.preventDefault();
              e.stopPropagation();
              e.nativeEvent.stopImmediatePropagation();
              skipNextBlurRef.current = true;
              validateAndMaybeCommit(textDraft, true);
              hasLocalEditRef.current = false;
              setHasLocalEdit(false);
              setIsTextFocused(false);
              if (!e.shiftKey && onTabNext) {
                onTabNext();
              } else {
                e.currentTarget.blur();
                onEditComplete?.(e.shiftKey ? "shift-tab" : "tab");
              }
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              e.nativeEvent.stopImmediatePropagation();
              skipNextBlurRef.current = true;
              setTextDraft(formatTextKey(currentKey));
              setDupError(null);
              hasLocalEditRef.current = false;
              setHasLocalEdit(false);
              setIsTextFocused(false);
              e.currentTarget.blur();
              onEditComplete?.("escape");
            }
          }}
          onBlur={() => {
            setIsTextFocused(false);
            setIsComposing(false);
            const hadLocalEdit = hasLocalEditRef.current;
            hasLocalEditRef.current = false;
            setHasLocalEdit(false);
            if (skipNextBlurRef.current) {
              skipNextBlurRef.current = false;
              return;
            }
            if (hadLocalEdit || dupError) {
              validateAndMaybeCommit(textDraft, true);
            }
            if (compact) {
              onEditComplete?.("blur");
            }
          }}
          className={`w-full ${compactBoxCls} rounded font-mono tabular-nums text-left text-[#e4e4e7] transition-colors ${
            dupError
              ? "border-[#e58585] focus:border-[#e58585] bg-[#302022]"
              : compact
              ? "border-[#303038] focus:border-[#5c85d6]"
              : "border-[#36363e] focus:border-[#5c85d6]"
          }`}
        />
        {dupError && !compact && (
          <span className="text-[10px] text-[#e58585] leading-tight px-0.5">
            {dupError}
          </span>
        )}
      </div>
    );
  }

  // 5. FILE KEY
  if (keyKind === "file") {
    const curPath = currentKey.kind === "string" ? currentKey.value : "";
    return (
      <div className="w-full min-w-0 flex flex-col gap-0.5">
        <div
          data-tooltip={dupError || undefined}
          className={dupError ? "rounded ring-1 ring-[#e58585]" : undefined}
        >
          <ExtResourcePicker
            projectRoot={projectRoot}
            currentPath={curPath}
            index={index}
            compact={compact}
            inlineCompact={compact}
            clearButtonMode={compact ? "hidden" : "always"}
            controlHeightClass={hCls}
            fontCls={fCls}
            ownerPopoverId={ownerPopoverId}
            deferOpenUntilSelected={deferFocusUntilSelected}
            onTriggerClick={onSelectCell}
            onSelect={(resPath) => {
              const candidate: TresValue = {
                kind: "string",
                value: resPath ?? "",
              };
              if (hasDuplicateDictKey(entries, rowIdx, candidate, doc)) {
                setDupError(t("dict.dupKeyError"));
                return;
              }
              setDupError(null);
              onCommitKey(candidate);
            }}
          />
        </div>
        {dupError && !compact && (
          <span className="text-[10px] text-[#e58585] leading-tight px-0.5">
            {dupError}
          </span>
        )}
      </div>
    );
  }

  // 6. EXT_RESOURCE / CUSTOM RESOURCE KEY (strict ExtResourcePicker only, NO inline SubResource creation,
  //    validate res:// path uniqueness BEFORE mutating doc or registering ext_resource!)
  if (keyKind === "ext_resource" || keyKind === "sub_resource") {
    // Preserve any existing inline sub_resource key loaded from external .tres losslessly
    if (currentKey.kind === "sub_resource") {
      const sub = doc.subResources.find((s) => s.id === currentKey.id);
      const info = sub
        ? summarizeSubResource(doc, sub, index)
        : { className: `SubResource(${currentKey.id})`, summary: "" };
      return (
        <div
          data-tooltip={t("dict.inlineSubKeyTooltip", { className: info.className })}
          className={`w-full ${hCls} px-1.5 rounded bg-[#232328] border border-[#32323a] ${fCls} text-[#a1a1aa] flex items-center truncate select-none`}
        >
          <span className="truncate">
            {info.summary ? `${info.className}: ${info.summary}` : info.className}
          </span>
        </div>
      );
    }

    const curPath =
      currentKey.kind === "ext_resource"
        ? doc.extResources.find((e) => e.id === currentKey.id)?.path ?? ""
        : "";

    return (
      <div className="w-full min-w-0 flex flex-col gap-0.5">
        <div
          data-tooltip={dupError || undefined}
          className={dupError ? "rounded ring-1 ring-[#e58585]" : undefined}
        >
          <ExtResourcePicker
            projectRoot={projectRoot}
            currentPath={curPath}
            resourceType={field.keyResourceType}
            index={index}
            compact={compact}
            inlineCompact={compact}
            clearButtonMode={compact ? "hidden" : "always"}
            controlHeightClass={hCls}
            fontCls={fCls}
            placeholder={
              compact
                ? `${field.keyResourceType ?? t("dict.resourceFallback")}…`
                : t("dict.selectKeyPlaceholder", {
                    type: field.keyResourceType ?? t("dict.resourceFallback"),
                  })
            }
            leadingIndicator={keyKind === "sub_resource" ? "dot" : "icon"}
            ownerPopoverId={ownerPopoverId}
            deferOpenUntilSelected={deferFocusUntilSelected}
            onTriggerClick={onSelectCell}
            onSelect={(resPath) => {
              if (!resPath) {
                const nullKey: TresValue = { kind: "null" };
                if (hasDuplicateDictKey(entries, rowIdx, nullKey, doc)) {
                  setDupError(t("dict.dupEmptyKeyError"));
                  return;
                }
                setDupError(null);
                onCommitKey(nullKey);
                return;
              }
              // Pre-check res:// path uniqueness BEFORE registering ext_resource in draftDoc!
              if (hasDuplicateExtResourceDictKey(entries, rowIdx, resPath, doc)) {
                setDupError(t("dict.dupResourceKeyError"));
                return;
              }
              setDupError(null);
              const resType = inferExtResourceType(
                resPath,
                keyKind === "sub_resource" ? "Resource" : field.keyResourceType
              );
              onCommitKeyWithDraft((draftDoc) => {
                const extId = ensureExtResource(draftDoc, resPath, resType, index);
                return { kind: "ext_resource", id: extId };
              });
            }}
          />
        </div>
        {dupError && !compact && (
          <span className="text-[10px] text-[#e58585] leading-tight px-0.5">
            {dupError}
          </span>
        )}
      </div>
    );
  }

  // 7. VECTOR2 / VECTOR2I KEY
  if (keyKind === "Vector2" || keyKind === "Vector2i") {
    const isInt = keyKind === "Vector2i";
    const x =
      currentKey.kind === "vector2" || currentKey.kind === "vector2i"
        ? currentKey.x
        : 0;
    const y =
      currentKey.kind === "vector2" || currentKey.kind === "vector2i"
        ? currentKey.y
        : 0;
    const commitVec = (nx: number, ny: number) => {
      const candidate: TresValue = isInt
        ? { kind: "vector2i", x: nx, y: ny }
        : { kind: "vector2", x: nx, y: ny };
      if (hasDuplicateDictKey(entries, rowIdx, candidate, doc)) {
        setDupError(t("dict.dupKeyError"));
        return;
      }
      setDupError(null);
      onCommitKey(candidate);
    };
    const cls = `w-1/2 ${hCls} ${
      compact ? "px-1 bg-[#232328]/70" : "px-1.5 bg-[#2a2a2f]"
    } border rounded ${fCls} font-mono tabular-nums text-left text-[#e4e4e7] ${
      dupError
        ? "border-[#e58585] focus:border-[#e58585]"
        : "border-[#36363e] focus:border-[#5c85d6]"
    }`;
    return (
      <div className="w-full min-w-0 flex flex-col gap-0.5">
        <div
          data-tooltip={dupError || undefined}
          className="flex items-center gap-0.5"
        >
          <DraftParsedInput
            value={x}
            format={String}
            parse={isInt ? parseStrictInt : parseStrictFloat}
            inputMode={isInt ? "numeric" : "decimal"}
            deferFocusUntilSelected={deferFocusUntilSelected}
            onDeferSelectCell={onSelectCell}
            onFocusEdit={onFocusEdit}
            onCommit={(nx) => commitVec(nx, y)}
            className={cls}
          />
          <DraftParsedInput
            value={y}
            format={String}
            parse={isInt ? parseStrictInt : parseStrictFloat}
            inputMode={isInt ? "numeric" : "decimal"}
            deferFocusUntilSelected={deferFocusUntilSelected}
            onDeferSelectCell={onSelectCell}
            onFocusEdit={onFocusEdit}
            interceptTab={compact}
            onEditComplete={
              compact
                ? (action) => {
                    if (action === "tab" && onTabNext) {
                      onTabNext();
                      return;
                    }
                    onEditComplete?.(action);
                  }
                : undefined
            }
            onCommit={(ny) => commitVec(x, ny)}
            className={cls}
          />
        </div>
        {dupError && !compact && (
          <span className="text-[10px] text-[#e58585] leading-tight px-0.5">
            {dupError}
          </span>
        )}
      </div>
    );
  }

  // 8. COLOR KEY
  if (keyKind === "Color") {
    const col =
      currentKey.kind === "color"
        ? currentKey
        : { kind: "color" as const, r: 0, g: 0, b: 0, a: 1 };
    const hex = rgbaToHex(col.r, col.g, col.b);
    const commitCol = (r: number, g: number, b: number, a: number) => {
      const candidate: TresValue = { kind: "color", r, g, b, a };
      if (hasDuplicateDictKey(entries, rowIdx, candidate, doc)) {
        setDupError(t("dict.dupKeyError"));
        return;
      }
      setDupError(null);
      onCommitKey(candidate);
    };
    return (
      <div className="w-full min-w-0 flex flex-col gap-0.5">
        <div
          data-tooltip={dupError || undefined}
          className="flex items-center gap-1"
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
                commitCol(r, g, b, col.a);
              }}
              className="absolute inset-0 opacity-0 cursor-pointer"
            />
          </label>
          <DraftParsedInput<[number, number, number]>
            value={[col.r, col.g, col.b]}
            format={([r, g, b]) => rgbaToHex(r, g, b).toUpperCase()}
            parse={parseStrictHexColor}
            isEqual={(a, b) =>
              rgbaToHex(a[0], a[1], a[2]) === rgbaToHex(b[0], b[1], b[2])
            }
            deferFocusUntilSelected={deferFocusUntilSelected}
            onDeferSelectCell={onSelectCell}
            onFocusEdit={onFocusEdit}
            interceptTab={compact}
            onEditComplete={
              compact
                ? (action) => {
                    if (action === "tab" && onTabNext) {
                      onTabNext();
                      return;
                    }
                    onEditComplete?.(action);
                  }
                : undefined
            }
            onCommit={([r, g, b]) => commitCol(r, g, b, col.a)}
            className={`flex-1 min-w-0 ${hCls} ${
              compact ? "px-1 bg-[#232328]/70" : "px-1.5 bg-[#2a2a2f]"
            } border rounded ${fCls} font-mono tabular-nums text-left text-[#e4e4e7] ${
              dupError
                ? "border-[#e58585]"
                : "border-[#36363e] focus:border-[#5c85d6]"
            }`}
          />
        </div>
        {dupError && !compact && (
          <span className="text-[10px] text-[#e58585] leading-tight px-0.5">
            {dupError}
          </span>
        )}
      </div>
    );
  }

  // Fallback read-only key display
  return (
    <div
      className={`w-full ${hCls} px-1.5 rounded bg-[#232328] border border-[#32323a] ${fCls} font-mono text-[#8a8a96] flex items-center truncate`}
    >
      <span className="truncate">{formatTresValue(currentKey)}</span>
    </div>
  );
};

// =========================================================================
// Simple Value Control inside Popover (12 single-cell editable value kinds)
// =========================================================================

interface TypedDictSimpleValueControlProps {
  projectRoot: string | null;
  field: GdFieldDef;
  value: TresValue;
  doc: TresDocument;
  index: GdProjectIndex;
  ownerPopoverId: string;
  onCommitVal: (nextVal: TresValue) => void;
  onCommitValWithDraft: (updater: (draftDoc: TresDocument) => TresValue) => void;
}

const TypedDictSimpleValueControl: React.FC<
  TypedDictSimpleValueControlProps
> = ({
  projectRoot,
  field,
  value,
  doc,
  index,
  ownerPopoverId,
  onCommitVal,
  onCommitValWithDraft,
}) => {
  const vk = field.valueKind;

  if (vk === "enum") {
    const opts = getDictValueEnumOptions(field, index);
    return (
      <div className="w-full min-w-0">
        <CompactEnumSelect
          options={opts}
          value={
            value.kind === "int" || value.kind === "float"
              ? Math.trunc(value.value)
              : opts[0]?.value ?? 0
          }
          isImplicitDefault={false}
          compact={false}
          controlH="h-7"
          fontCls="text-xs"
          ownerPopoverId={ownerPopoverId}
          onChange={(nextVal) => onCommitVal({ kind: "int", value: nextVal })}
        />
      </div>
    );
  }

  if (vk === "bool") {
    const checked = value.kind === "bool" ? value.value : false;
    return (
      <label className="flex items-center gap-2 w-full h-7 px-2 rounded bg-[#2a2a2f] border border-[#36363e] cursor-pointer text-xs text-[#e4e4e7] select-none">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) =>
            onCommitVal({ kind: "bool", value: e.target.checked })
          }
          className="w-3.5 h-3.5 rounded border-[#45454f] bg-[#2a2a2f] cursor-pointer accent-[#5c85d6]"
        />
        <span>{checked ? "true" : "false"}</span>
      </label>
    );
  }

  if (vk === "String" || vk === "StringName") {
    const str =
      value.kind === "string" || value.kind === "string_name"
        ? value.value
        : "";
    return (
      <input
        type="text"
        value={str}
        onChange={(e) =>
          onCommitVal(
            vk === "StringName"
              ? { kind: "string_name", value: e.target.value }
              : { kind: "string", value: e.target.value }
          )
        }
        className="w-full h-7 bg-[#2a2a2f] border border-[#36363e] focus:border-[#5c85d6] rounded px-2 text-xs text-left text-[#e4e4e7] font-mono"
      />
    );
  }

  if (vk === "file") {
    return (
      <div className="w-full min-w-0">
        <ExtResourcePicker
          projectRoot={projectRoot}
          currentPath={value.kind === "string" ? value.value : ""}
          index={index}
          compact={false}
          ownerPopoverId={ownerPopoverId}
          onSelect={(resPath) =>
            onCommitVal({ kind: "string", value: resPath ?? "" })
          }
        />
      </div>
    );
  }

  if (vk === "ext_resource") {
    const curPath =
      value.kind === "ext_resource"
        ? doc.extResources.find((e) => e.id === value.id)?.path ?? ""
        : "";
    return (
      <div className="w-full min-w-0">
        <ExtResourcePicker
          projectRoot={projectRoot}
          currentPath={curPath}
          resourceType={field.valueResourceType}
          index={index}
          compact={false}
          ownerPopoverId={ownerPopoverId}
          onSelect={(resPath) => {
            if (!resPath) {
              onCommitVal({ kind: "null" });
              return;
            }
            const resType = inferExtResourceType(
              resPath,
              field.valueResourceType
            );
            onCommitValWithDraft((draftDoc) => {
              const extId = ensureExtResource(draftDoc, resPath, resType, index);
              return { kind: "ext_resource", id: extId };
            });
          }}
        />
      </div>
    );
  }

  if (vk === "Vector2" || vk === "Vector2i") {
    const isInt = vk === "Vector2i";
    const x =
      value.kind === "vector2" || value.kind === "vector2i" ? value.x : 0;
    const y =
      value.kind === "vector2" || value.kind === "vector2i" ? value.y : 0;
    return (
      <div className="flex items-center gap-1 w-full min-w-0">
        <DraftParsedInput
          value={x}
          format={String}
          parse={isInt ? parseStrictInt : parseStrictFloat}
          inputMode={isInt ? "numeric" : "decimal"}
          onCommit={(nx) =>
            onCommitVal(
              isInt
                ? { kind: "vector2i", x: nx, y }
                : { kind: "vector2", x: nx, y }
            )
          }
          className="w-1/2 h-7 bg-[#2a2a2f] border border-[#36363e] focus:border-[#5c85d6] rounded px-1.5 text-xs font-mono tabular-nums text-left text-[#e4e4e7]"
        />
        <DraftParsedInput
          value={y}
          format={String}
          parse={isInt ? parseStrictInt : parseStrictFloat}
          inputMode={isInt ? "numeric" : "decimal"}
          onCommit={(ny) =>
            onCommitVal(
              isInt
                ? { kind: "vector2i", x, y: ny }
                : { kind: "vector2", x, y: ny }
            )
          }
          className="w-1/2 h-7 bg-[#2a2a2f] border border-[#36363e] focus:border-[#5c85d6] rounded px-1.5 text-xs font-mono tabular-nums text-left text-[#e4e4e7]"
        />
      </div>
    );
  }

  if (vk === "Color") {
    const col =
      value.kind === "color"
        ? value
        : { kind: "color" as const, r: 0, g: 0, b: 0, a: 1 };
    const hex = rgbaToHex(col.r, col.g, col.b);
    return (
      <div className="flex items-center gap-1 w-full min-w-0">
        <label className="relative w-5 h-5 rounded border border-[#45454f] shrink-0 cursor-pointer overflow-hidden">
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
              onCommitVal({ kind: "color", r, g, b, a: col.a });
            }}
            className="absolute inset-0 opacity-0 cursor-pointer"
          />
        </label>
        <DraftParsedInput<[number, number, number]>
          value={[col.r, col.g, col.b]}
          format={([r, g, b]) => rgbaToHex(r, g, b).toUpperCase()}
          parse={parseStrictHexColor}
          isEqual={(a, b) =>
            rgbaToHex(a[0], a[1], a[2]) === rgbaToHex(b[0], b[1], b[2])
          }
          onCommit={([r, g, b]) =>
            onCommitVal({ kind: "color", r, g, b, a: col.a })
          }
          className="flex-1 min-w-0 h-7 bg-[#2a2a2f] border border-[#36363e] focus:border-[#5c85d6] rounded px-1.5 text-xs font-mono tabular-nums text-left text-[#e4e4e7]"
        />
        <DraftParsedInput
          value={Number(col.a.toFixed(2))}
          format={String}
          parse={(raw) => parseStrictClampedFloat(raw, 0, 1)}
          isEqual={(a, b) => Math.abs(a - b) < 1e-6}
          inputMode="decimal"
          onCommit={(a) =>
            onCommitVal({ kind: "color", r: col.r, g: col.g, b: col.b, a })
          }
          className="w-11 shrink-0 h-7 bg-[#2a2a2f] border border-[#36363e] focus:border-[#5c85d6] rounded px-1 text-xs font-mono tabular-nums text-left text-[#e4e4e7]"
        />
      </div>
    );
  }

  // int / float / flags default numeric input
  const isFloat = vk === "float";
  const numVal =
    value.kind === "int" || value.kind === "float" ? value.value : 0;
  return (
    <DraftParsedInput
      value={numVal}
      format={() => numericText(value)}
      parse={isFloat ? parseStrictFloat : parseStrictInt}
      inputMode={isFloat ? "decimal" : "numeric"}
      onCommit={(v) =>
        onCommitVal(
          isFloat ? { kind: "float", value: v } : { kind: "int", value: v }
        )
      }
      className="w-full h-7 bg-[#2a2a2f] border border-[#36363e] focus:border-[#5c85d6] rounded px-2 text-xs font-mono tabular-nums text-left text-[#e4e4e7]"
    />
  );
};

// =========================================================================
// Main Table Cell Display + Anchored Popover Editor for Dictionary[K, V]
// =========================================================================

export interface TypedDictCellProps {
  projectRoot: string | null;
  field: GdFieldDef;
  entries: { key: TresValue; value: TresValue }[];
  doc: TresDocument;
  index: GdProjectIndex;
  /** Sheet-wide String / StringName key candidates sorted by frequency */
  keySuggestions?: readonly string[];
  compact: boolean;
  controlH: string;
  fontCls: string;
  readOnly?: boolean;
  isSelected?: boolean;
  isDefaultValue?: boolean;
  triggerOpenToken?: number;
  onTriggerClick?: () => void;
  onChange: (updater: CellValueUpdater) => void;
  onOpenSubResourceDrawer?: () => void;
  autoOpenOnMount?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export const TypedDictCell: React.FC<TypedDictCellProps> = ({
  projectRoot,
  field,
  entries,
  doc,
  index,
  keySuggestions,
  controlH,
  readOnly = false,
  isSelected = false,
  isDefaultValue = false,
  triggerOpenToken = 0,
  onTriggerClick,
  onChange,
  onOpenSubResourceDrawer,
  autoOpenOnMount = false,
  onOpenChange,
}) => {
  const { t, tPlural } = useI18n();
  const usesDrawer = isDrawerDictField(field);
  const popoverId = useId();
  const [open, setOpen] = useState(Boolean(autoOpenOnMount && !usesDrawer));
  const prevOpenRef = useRef(Boolean(autoOpenOnMount && !usesDrawer));
  const triggerRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const lastTriggerTokenRef = useRef(triggerOpenToken);
  const [pos, setPos] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    maxHeight: number;
  }>({ top: 0, left: 0, maxHeight: 380 });

  useEffect(() => {
    if (open !== prevOpenRef.current) {
      prevOpenRef.current = open;
      onOpenChange?.(open);
    }
  }, [open, onOpenChange]);

  useEffect(() => {
    if (triggerOpenToken !== lastTriggerTokenRef.current) {
      lastTriggerTokenRef.current = triggerOpenToken;
      if (triggerOpenToken > 0) {
        if (usesDrawer) {
          onOpenSubResourceDrawer?.();
        } else {
          setOpen(true);
        }
      }
    }
  }, [triggerOpenToken, usesDrawer, onOpenSubResourceDrawer]);

  const popWidth =
    field.keyKind === "ext_resource" ||
    field.keyKind === "sub_resource" ||
    field.valueKind === "ext_resource" ||
    field.valueKind === "Color" ||
    field.valueKind === "file"
      ? 430
      : 380;

  useLayoutEffect(() => {
    if (!open || usesDrawer) return;
    const updateLayout = () => {
      if (!triggerRef.current) return;
      const r = triggerRef.current.getBoundingClientRect();
      const viewportW =
        document.documentElement.clientWidth || window.innerWidth;
      const viewportH =
        document.documentElement.clientHeight || window.innerHeight;
      const layout = computeAnchoredPopoverLayout(
        { top: r.top, bottom: r.bottom, left: r.left, width: r.width },
        viewportW,
        viewportH,
        {
          width: popWidth,
          preferredHeight: Math.min(360, Math.max(180, entries.length * 36 + 96)),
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
    return () => window.removeEventListener("resize", updateLayout);
  }, [open, usesDrawer, popWidth, entries.length]);

  useEffect(() => {
    if (!open || usesDrawer) return;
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
        if (document.querySelector(`[data-owner-popover="${popoverId}"]`)) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open, usesDrawer, popoverId]);

  const keyEnumOpts = getDictKeyEnumOptions(field, index);
  const valEnumOpts = getDictValueEnumOptions(field, index);

  const commitEntries = (
    nextEntries: { key: TresValue; value: TresValue }[]
  ) => {
    onChange((draftDoc) =>
      buildTypedDictValue(draftDoc, field, nextEntries, index)
    );
  };

  const handleOpenEditor = () => {
    if (readOnly) return;
    if (usesDrawer) {
      onOpenSubResourceDrawer?.();
    } else {
      setOpen((v) => !v);
    }
  };

  const nextKeyCandidate = generateNextUniqueDictKey(field, entries, doc, index);
  const canAddEntry = nextKeyCandidate.key !== null;
  const missingEnumOpts =
    field.keyKind === "enum"
      ? getMissingEnumDictKeysInEntries(entries, field, doc, index)
      : [];

  const handleAddEntry = () => {
    if (!nextKeyCandidate.key) return;
    const defaultVal = getDictEntryDefaultValue(field, index);
    commitEntries([
      ...entries.map((e) => ({
        key: structuredClone(e.key),
        value: structuredClone(e.value),
      })),
      { key: nextKeyCandidate.key, value: defaultVal },
    ]);
  };

  const handleFillAllEnumKeys = () => {
    if (missingEnumOpts.length === 0) return;
    const next = entries.map((e) => ({
      key: structuredClone(e.key),
      value: structuredClone(e.value),
    }));
    for (const opt of missingEnumOpts) {
      next.push({
        key: { kind: "int", value: opt.value },
        value: structuredClone(getDictValueDefaultForKind(field, index)),
      });
    }
    commitEntries(next);
  };

  const dictPreviewTooltipAttrs =
    entries.length > 0
      ? {
          "data-tooltip-kind": "dict" as const,
          "data-tooltip-dict": JSON.stringify(
            buildDictPreviewData(field, entries, doc, index, 10, 50)
          ),
        }
      : {};

  const inlinePreviewEntries = entries.slice(0, 8);
  const summaryContent =
    entries.length === 0 ? (
      <span
        className={`${CELL_CHIP_FONT_CLS} font-mono text-[#63636e] select-none`}
      >
        {"{}"}
      </span>
    ) : (
      <div
        {...dictPreviewTooltipAttrs}
        className="flex items-center gap-1.5 overflow-hidden flex-1 min-w-0"
      >
        <span
          className={`px-1 py-[1px] rounded bg-[#2c2c33] ${CELL_AUX_FONT_CLS} leading-none font-mono tabular-nums text-[#a1a1aa] shrink-0`}
        >
          {entries.length}
        </span>
        <span
          className={`${CELL_CHIP_FONT_CLS} leading-tight truncate min-w-0 flex-1 ${
            isDefaultValue ? "text-[#71717a]" : "text-[#d4d4d8]"
          }`}
        >
          {inlinePreviewEntries.map((entry, idx) => {
            const kText = formatDictAtomChip(
              entry.key,
              field.keyKind,
              keyEnumOpts,
              doc,
              index,
              { shortSubResourceOnly: true }
            );
            const vText = formatDictAtomChip(
              entry.value,
              field.valueKind,
              valEnumOpts,
              doc,
              index,
              { shortSubResourceOnly: true }
            );
            return (
              <React.Fragment key={idx}>
                {idx > 0 && <span className="text-[#63636e]">, </span>}
                <span className="text-[#9f9fad]">{kText}</span>
                <span className="text-[#63636e]">: </span>
                <span>{vText}</span>
              </React.Fragment>
            );
          })}
          {entries.length > inlinePreviewEntries.length && (
            <span className="text-[#63636e]">, …</span>
          )}
        </span>
      </div>
    );

  if (readOnly) {
    return (
      <div
        onClick={(e) => {
          e.stopPropagation();
          onTriggerClick?.();
        }}
        className={`w-full flex items-center gap-1 px-1.5 rounded overflow-hidden text-left select-none cursor-default ${controlH}`}
      >
        {summaryContent}
      </div>
    );
  }

  return (
    <div
      ref={triggerRef}
      onClick={(e) => {
        e.stopPropagation();
        if (e.shiftKey || e.ctrlKey || e.metaKey) return;
        onTriggerClick?.();
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (e.shiftKey || e.ctrlKey || e.metaKey) return;
        onTriggerClick?.();
        if (usesDrawer) {
          onOpenSubResourceDrawer?.();
        } else {
          setOpen(true);
        }
      }}
      className="relative flex items-center w-full min-w-0 gap-1"
    >
      <div
        className={`flex-1 min-w-0 flex items-center gap-1 px-1 rounded overflow-hidden text-left select-none cursor-default ${controlH}`}
      >
        {summaryContent}
      </div>

      <button
        type="button"
        tabIndex={-1}
        data-no-cell-select="true"
        data-tooltip={
          usesDrawer ? t("dict.editInDrawer") : t("dict.editEntries")
        }
        aria-label={usesDrawer ? t("dict.editInDrawer") : t("dict.editEntries")}
        onClick={(e) => {
          e.stopPropagation();
          e.currentTarget.blur();
          onTriggerClick?.();
          handleOpenEditor();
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
        {usesDrawer ? (
          <ChevronRight className="w-3.5 h-3.5" />
        ) : entries.length === 0 ? (
          <Plus className="w-3 h-3" />
        ) : (
          <Pencil className="w-3 h-3" />
        )}
      </button>

      {open &&
        !usesDrawer &&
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
            <div className="flex items-center justify-between border-b border-[#303036] pb-1.5 gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="text-xs font-medium text-[#e4e4e7] font-mono truncate">
                  {field.name}
                </span>
                <span className="text-[10px] font-mono text-[#71717a] shrink-0">
                  {field.rawType} ({entries.length})
                </span>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="text-[#8a8a96] hover:text-[#e4e4e7] shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Key-Value Entries List */}
            {entries.length === 0 ? (
              <div className="py-3 text-center text-xs text-[#71717a] font-mono">
                {"{}"} {t("drawer.emptyDict")}
              </div>
            ) : (
              <div className="min-h-0 max-h-64 overflow-y-auto flex flex-col gap-1.5 pr-0.5 ts-thin-scrollbar">
                {entries.map((entry, idx) => (
                  <div
                    key={idx}
                    className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto] items-start gap-1.5"
                  >
                    <TypedDictKeyControl
                      projectRoot={projectRoot}
                      field={field}
                      entries={entries}
                      rowIdx={idx}
                      currentKey={entry.key}
                      doc={doc}
                      index={index}
                      ownerPopoverId={popoverId}
                      keySuggestions={keySuggestions}
                      onCommitKey={(nextKey) => {
                        const next = entries.map((e) => ({
                          key: structuredClone(e.key),
                          value: structuredClone(e.value),
                        }));
                        next[idx].key = nextKey;
                        commitEntries(next);
                      }}
                      onCommitKeyWithDraft={(updater) => {
                        onChange((draftDoc) => {
                          const next = entries.map((e) => ({
                            key: structuredClone(e.key),
                            value: structuredClone(e.value),
                          }));
                          next[idx].key = updater(draftDoc);
                          return buildTypedDictValue(
                            draftDoc,
                            field,
                            next,
                            index
                          );
                        });
                      }}
                    />

                    <span className="h-7 flex items-center text-xs font-mono text-[#63636e] select-none">
                      :
                    </span>

                    <TypedDictSimpleValueControl
                      projectRoot={projectRoot}
                      field={field}
                      value={entry.value}
                      doc={doc}
                      index={index}
                      ownerPopoverId={popoverId}
                      onCommitVal={(nextVal) => {
                        const next = entries.map((e) => ({
                          key: structuredClone(e.key),
                          value: structuredClone(e.value),
                        }));
                        next[idx].value = nextVal;
                        commitEntries(next);
                      }}
                      onCommitValWithDraft={(updater) => {
                        onChange((draftDoc) => {
                          const next = entries.map((e) => ({
                            key: structuredClone(e.key),
                            value: structuredClone(e.value),
                          }));
                          next[idx].value = updater(draftDoc);
                          return buildTypedDictValue(
                            draftDoc,
                            field,
                            next,
                            index
                          );
                        });
                      }}
                    />

                    <button
                      type="button"
                      data-tooltip={t("drawer.deleteEntry")}
                      onClick={() => {
                        const next = entries
                          .filter((_, i) => i !== idx)
                          .map((e) => ({
                            key: structuredClone(e.key),
                            value: structuredClone(e.value),
                          }));
                        commitEntries(next);
                      }}
                      className="h-7 px-1 text-[#71717a] hover:text-[#e58585] rounded flex items-center justify-center shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Add Key-Value Footer */}
            <div className="flex items-center gap-1.5 pt-0.5 border-t border-[#303036]">
              <button
                type="button"
                disabled={!canAddEntry}
                data-tooltip={
                  !canAddEntry ? nextKeyCandidate.exhaustedReason : undefined
                }
                onClick={handleAddEntry}
                className={`flex-1 min-w-0 flex items-center justify-center gap-1.5 h-7 rounded border text-xs font-medium transition-colors ${
                  canAddEntry
                    ? "bg-[#2a2a2f] border-[#3a3a42] text-[#d4d4d8] hover:bg-[#32323a] cursor-pointer"
                    : "bg-[#222227] border-[#2e2e36] text-[#63636e] cursor-not-allowed"
                }`}
              >
                <Plus className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">
                  {canAddEntry
                    ? t("drawer.addEntry")
                    : nextKeyCandidate.exhaustedReason ?? t("common.cannotAddMore")}
                </span>
              </button>
              {field.keyKind === "enum" && missingEnumOpts.length > 0 && (
                <button
                  type="button"
                  data-tooltip={tPlural(
                    missingEnumOpts.length,
                    "drawer.fillMissingEnumTooltipOne",
                    "drawer.fillMissingEnumTooltip"
                  )}
                  onClick={handleFillAllEnumKeys}
                  className="shrink-0 h-7 px-2.5 rounded border border-[#3a3a42] bg-[#24242a] hover:bg-[#2f2f38] text-xs font-medium text-[#b4b4c0] hover:text-[#e4e4e7] flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <ListPlus className="w-3.5 h-3.5 shrink-0" />
                  <span>{t("drawer.fillAll")}</span>
                </button>
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};

// =========================================================================
// Mode B Flattened Dictionary Entry Cell: `[Key Control] : [Value Control]`
// =========================================================================

function getEntryCellHeightClass(rowDensity: RowDensity): string {
  switch (rowDensity) {
    case "compact":
      return "h-[22px]";
    case "relaxed":
      return "h-[30px]";
    default:
      return "h-[26px]";
  }
}

function getFocusableElements(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'input:not([type="hidden"]):not([type="color"]):not([disabled]), button:not([disabled]), select:not([disabled])'
    )
  );
}

function focusElementCleanly(
  el: HTMLElement | undefined,
  selectText = false
): boolean {
  if (!el) return false;
  el.focus({ preventScroll: true });
  if (el instanceof HTMLInputElement && el.type === "text") {
    try {
      if (selectText) {
        el.select();
      } else {
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }
    } catch {
      // Ignore selection errors on unsupported input types
    }
  }
  return true;
}

export interface FlattenedDictAppendButtonProps {
  parentDictField: GdFieldDef;
  entries: readonly { key: TresValue; value: TresValue }[];
  doc: TresDocument;
  index: GdProjectIndex;
  alwaysVisible?: boolean;
  tooltip?: string;
  onAppendEntry: () => void;
}

export const FlattenedDictAppendButton: React.FC<
  FlattenedDictAppendButtonProps
> = ({
  parentDictField,
  entries,
  doc,
  index,
  alwaysVisible = false,
  tooltip,
  onAppendEntry,
}) => {
  const { t } = useI18n();
  const effectiveTooltip = tooltip ?? t("dict.newEntry");
  const nextCandidate = generateNextUniqueDictKey(
    parentDictField,
    entries,
    doc,
    index
  );
  const canAdd = nextCandidate.key !== null;
  const isFiniteKeyExhausted =
    !canAdd &&
    (parentDictField.keyKind === "enum" || parentDictField.keyKind === "bool");
  if (isFiniteKeyExhausted) {
    return null;
  }
  return (
    <button
      type="button"
      tabIndex={-1}
      disabled={!canAdd}
      data-no-cell-select="true"
      data-tooltip={
        canAdd ? effectiveTooltip : nextCandidate.exhaustedReason ?? t("common.cannotAddMore")
      }
      aria-label={t("dict.newEntry")}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        if (!canAdd) return;
        onAppendEntry();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      className={`inline-flex items-center justify-center w-6 h-[18px] rounded border transition-opacity ${
        canAdd
          ? "border-[#363640] bg-[#24242b] text-[#8a8a96] hover:text-[#e4e4e7] hover:border-[#4c556a] hover:bg-[#2a2e3b] cursor-pointer"
          : "border-[#2c2c34] bg-[#202026] text-[#52525c] cursor-not-allowed"
      } ${
        alwaysVisible
          ? "opacity-100"
          : "opacity-0 group-hover/cell:opacity-100 focus:opacity-100"
      }`}
    >
      <Plus className="w-3 h-3" />
    </button>
  );
};

export interface FlattenedDictEntryCellProps {
  projectRoot: string | null;
  parentDictField: GdFieldDef;
  entries: readonly { key: TresValue; value: TresValue }[];
  slotIndex: number;
  doc: TresDocument;
  index: GdProjectIndex;
  /** Sheet-wide String / StringName key candidates sorted by frequency */
  keySuggestions?: readonly string[];
  rowDensity: RowDensity;
  isSelected: boolean;
  isEditing: boolean;
  editRequest: CellEditRequest | null;
  pendingKeyFocusToken?: number;
  onPendingKeyFocusConsumed?: () => void;
  onSelectCell: () => void;
  onRequestEdit: (mode?: "edit" | "replace" | "trigger") => void;
  onEditComplete: (action: CellEditCompleteAction) => void;
  onCommitKey: (nextKey: TresValue) => void;
  onCommitKeyWithDraft: (updater: (draftDoc: TresDocument) => TresValue) => void;
  onCommitValue: (updater: CellValueUpdater) => void;
  onAppendEntry: () => void;
  onOpenEntryDrawer: () => void;
  /** Optional localization context applied strictly to Value side (never Dictionary Key side) */
  localization?: CellLocalizationContext;
}

export const FlattenedDictEntryCell: React.FC<FlattenedDictEntryCellProps> = ({
  projectRoot,
  parentDictField,
  entries,
  slotIndex,
  doc,
  index,
  keySuggestions,
  rowDensity,
  isSelected,
  editRequest,
  pendingKeyFocusToken = 0,
  onPendingKeyFocusConsumed,
  onSelectCell,
  onRequestEdit,
  onEditComplete,
  onCommitKey,
  onCommitKeyWithDraft,
  onCommitValue,
  onAppendEntry,
  onOpenEntryDrawer,
  localization,
}) => {
  const { t, tPlural } = useI18n();
  const controlH = getEntryCellHeightClass(rowDensity);
  const fontCls = "text-[length:var(--ts-font-size,12px)]";
  const keyContainerRef = useRef<HTMLDivElement>(null);
  const valContainerRef = useRef<HTMLDivElement>(null);
  const lastHandledEditTokenRef = useRef(0);
  const lastHandledPendingFocusTokenRef = useRef(0);
  const onPendingKeyFocusConsumedRef = useRef(onPendingKeyFocusConsumed);
  onPendingKeyFocusConsumedRef.current = onPendingKeyFocusConsumed;

  const entry = slotIndex < entries.length ? entries[slotIndex] : undefined;
  const hasEntry = Boolean(entry);
  const compositeDefer = !isSelected;

  // Relay focus precisely to the newly created entry's Key control after append render settles.
  // Keep deps minimal (`[hasEntry, pendingKeyFocusToken]`) so parent selection updates do not cancel the rAF.
  useEffect(() => {
    if (
      !hasEntry ||
      pendingKeyFocusToken <= 0 ||
      pendingKeyFocusToken === lastHandledPendingFocusTokenRef.current
    ) {
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      const focusables = getFocusableElements(keyContainerRef.current);
      if (focusables.length > 0) {
        lastHandledPendingFocusTokenRef.current = pendingKeyFocusToken;
        focusElementCleanly(focusables[0], true);
        onPendingKeyFocusConsumedRef.current?.();
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [hasEntry, pendingKeyFocusToken]);

  // Focus Key control when F2 / edit mode is explicitly requested on a populated slot
  useEffect(() => {
    if (!hasEntry || !editRequest || editRequest.mode !== "edit") return;
    if (editRequest.token === lastHandledEditTokenRef.current) return;
    lastHandledEditTokenRef.current = editRequest.token;
    if (
      document.activeElement instanceof Node &&
      keyContainerRef.current?.contains(document.activeElement)
    ) {
      return;
    }
    const focusables = getFocusableElements(keyContainerRef.current);
    focusElementCleanly(focusables[0], false);
  }, [hasEntry, editRequest]);

  // 1. Any blank slot (`slotIndex >= entries.length`): lightweight `+` on hover or single-selected.
  //    For finite key spaces (Enum / bool), hide `+` completely once all keys are exhausted.
  if (!entry) {
    return (
      <div className={`w-full ${controlH} flex items-center justify-center`}>
        <FlattenedDictAppendButton
          parentDictField={parentDictField}
          entries={entries}
          doc={doc}
          index={index}
          alwaysVisible={isSelected}
          tooltip={t("dict.newEntry")}
          onAppendEntry={onAppendEntry}
        />
      </div>
    );
  }

  // 3. Populated entry slot (`slotIndex < entries.length`): dynamic type-weighted `[Key Control] : [Value Control]`
  const valueField = createDictValueFieldDef(
    parentDictField,
    `${parentDictField.name}#${slotIndex + 1}`
  );
  const isSimpleVal = isSimpleDictValueKind(parentDictField.valueKind);
  const isSimpleNestedArray =
    parentDictField.valueKind === "array" &&
    isFlattenableSimpleArrayField(valueField);
  const [keyTrack, valueTrack] = computeDictEntryColumnTracks(
    parentDictField.keyKind,
    parentDictField.valueKind
  );

  const focusValueFirst = () => {
    const focusables = getFocusableElements(valContainerRef.current);
    focusElementCleanly(focusables[0], false);
  };

  const focusKeyLast = () => {
    const focusables = getFocusableElements(keyContainerRef.current);
    focusElementCleanly(focusables[focusables.length - 1], false);
  };

  const renderComplexValueControl = () => {
    const entryVal = entry.value;
    const vk = parentDictField.valueKind;

    if (vk === "sub_resource") {
      // Inline SubResource (purple dot) -> compact button opening single-entry drawer
      if (entryVal.kind === "sub_resource") {
        const sub = doc.subResources.find((s) => s.id === entryVal.id);
        const info = sub
          ? summarizeSubResource(doc, sub, index)
          : { className: `Sub(${entryVal.id})`, summary: "" };
        const shortCls = shortenClassNameForChip(info.className);
        return (
          <button
            type="button"
            data-tooltip={
              info.summary
                ? `${info.className} · ${info.summary}\n${t("dict.clickToEditInDrawer")}`
                : `${info.className}\n${t("dict.clickToEditInDrawer")}`
            }
            onClick={(e) => {
              e.stopPropagation();
              onOpenEntryDrawer();
            }}
            className={`w-full min-w-0 ${controlH} px-1 rounded bg-[#24242b] hover:bg-[#2c2c35] border border-[#34343e] hover:border-[#4a4a58] ${CELL_CHIP_FONT_CLS} text-[#e4e4e7] flex items-center gap-1 text-left transition-colors cursor-pointer`}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-[#9a86c8] shrink-0" />
            <span className="truncate flex-1 min-w-0">{shortCls}</span>
            <ChevronRight className="w-3 h-3 text-[#71717a] shrink-0" />
          </button>
        );
      }

      // null or external .tres ExtResource (green dot) -> direct strictly-filtered inline ExtResourcePicker
      let curPath = "";
      let missingExtPlaceholder = "";
      if (entryVal.kind === "ext_resource") {
        const ext = doc.extResources.find((e) => e.id === entryVal.id);
        if (ext) {
          curPath = ext.path;
        } else {
          missingExtPlaceholder = `Ext(${entryVal.id})`;
        }
      }
      const subChoices = getSubResourceClassChoices(
        parentDictField.valueResourceType,
        index
      );

      return (
        <ExtResourcePicker
          projectRoot={projectRoot}
          currentPath={curPath}
          resourceType={parentDictField.valueResourceType}
          index={index}
          compact
          inlineCompact
          clearButtonMode="hover"
          controlHeightClass={controlH}
          fontCls={fontCls}
          placeholder={
            missingExtPlaceholder ||
            `${parentDictField.valueResourceType ?? t("dict.resourceFallback")}…`
          }
          leadingIndicator="dot"
          inlineSubResourceChoices={subChoices}
          deferOpenUntilSelected={compositeDefer}
          isSelected={isSelected}
          onTriggerClick={onSelectCell}
          onCreateSubResource={(className) => {
            onCommitValue((draftDoc) => {
              const created = createSubResourceForClass(
                draftDoc,
                className,
                index
              );
              return { kind: "sub_resource", id: created.id };
            });
            onOpenEntryDrawer();
          }}
          onSelect={(resPath) => {
            if (!resPath) {
              onCommitValue({ kind: "null" });
              return;
            }
            const resType = inferExtResourceType(resPath, "Resource");
            onCommitValue((draftDoc) => {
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

    if (isSimpleNestedArray) {
      return (
        <CellEditor
          projectRoot={projectRoot}
          field={valueField}
          value={entryVal}
          doc={doc}
          index={index}
          compact
          inlinePair
          rowDensity={rowDensity}
          onSelectCell={onSelectCell}
          onChange={onCommitValue}
        />
      );
    }

    if (vk === "array") {
      const count =
        entryVal.kind === "array" || entryVal.kind === "typed_array"
          ? entryVal.items.length
          : 0;
      return (
        <button
          type="button"
          data-tooltip={t("dict.clickToEditArrayInDrawer")}
          onClick={(e) => {
            e.stopPropagation();
            onSelectCell();
            onOpenEntryDrawer();
          }}
          className={`w-full min-w-0 ${controlH} px-1.5 rounded bg-[#24242b] hover:bg-[#2c2c35] border border-[#34343e] hover:border-[#4a4a58] ${CELL_CHIP_FONT_CLS} font-mono text-[#d4d4d8] flex items-center justify-between gap-1 text-left transition-colors cursor-pointer`}
        >
          <span className="truncate">
            {count > 0
              ? `[${tPlural(count, "dict.itemsCountOne", "dict.itemsCount")}]`
              : "[]"}
          </span>
          <ChevronRight className="w-3 h-3 text-[#71717a] shrink-0" />
        </button>
      );
    }

    if (vk === "dictionary") {
      const count =
        entryVal.kind === "dict" || entryVal.kind === "typed_dict"
          ? entryVal.entries.length
          : 0;
      return (
        <button
          type="button"
          data-tooltip={t("dict.clickToEditNestedDictInDrawer")}
          onClick={(e) => {
            e.stopPropagation();
            onSelectCell();
            onOpenEntryDrawer();
          }}
          className={`w-full min-w-0 ${controlH} px-1.5 rounded bg-[#24242b] hover:bg-[#2c2c35] border border-[#34343e] hover:border-[#4a4a58] ${CELL_CHIP_FONT_CLS} font-mono text-[#d4d4d8] flex items-center justify-between gap-1 text-left transition-colors cursor-pointer`}
        >
          <span className="truncate">
            {count > 0
              ? `{${tPlural(count, "dict.itemsCountOne", "dict.itemsCount")}}`
              : "{}"}
          </span>
          <ChevronRight className="w-3 h-3 text-[#71717a] shrink-0" />
        </button>
      );
    }

    // Readonly complex value (e.g. untyped Array / Dictionary / Vector3)
    let label = formatTresValue(entryVal);
    if (entryVal.kind === "array" || entryVal.kind === "typed_array") {
      label =
        entryVal.items.length > 0
          ? `[${tPlural(entryVal.items.length, "dict.itemsCountOne", "dict.itemsCount")}]`
          : "[]";
    } else if (entryVal.kind === "dict" || entryVal.kind === "typed_dict") {
      label =
        entryVal.entries.length > 0
          ? `{${tPlural(entryVal.entries.length, "dict.itemsCountOne", "dict.itemsCount")}}`
          : "{}";
    }
    return (
      <div
        data-tooltip={label}
        onClick={(e) => {
          e.stopPropagation();
          onSelectCell();
        }}
        className={`w-full min-w-0 ${controlH} px-1.5 rounded bg-[#222228] border border-[#2f2f37] ${CELL_CHIP_FONT_CLS} font-mono text-[#8a8a96] flex items-center truncate select-none`}
      >
        <span className="truncate">{label}</span>
      </div>
    );
  };

  return (
    <div
      style={{ gridTemplateColumns: `${keyTrack} auto ${valueTrack}` }}
      className="grid items-center gap-0.5 w-full min-w-0"
    >
      {/* Left: Key Control */}
      <div
        ref={keyContainerRef}
        className={
          parentDictField.keyKind === "bool"
            ? "shrink-0 flex items-center"
            : "min-w-0 w-full"
        }
        onKeyDownCapture={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Tab") {
            const active = document.activeElement as HTMLElement | null;
            // Text inputs & DraftParsedInput handle Tab directly via onTabNext / onEditComplete
            if (
              active?.dataset?.dictKeyInput === "true" ||
              active?.dataset?.draftInput === "true"
            ) {
              return;
            }
            const focusables = getFocusableElements(keyContainerRef.current);
            if (
              !e.shiftKey &&
              (focusables.length === 0 ||
                active === focusables[focusables.length - 1])
            ) {
              e.preventDefault();
              e.stopPropagation();
              focusValueFirst();
            } else if (
              e.shiftKey &&
              (focusables.length === 0 || active === focusables[0])
            ) {
              e.preventDefault();
              e.stopPropagation();
              active?.blur();
              onEditComplete("shift-tab");
            }
          }
        }}
      >
        <TypedDictKeyControl
          projectRoot={projectRoot}
          field={parentDictField}
          entries={entries}
          rowIdx={slotIndex}
          currentKey={entry.key}
          doc={doc}
          index={index}
          keySuggestions={keySuggestions}
          compact
          controlH={controlH}
          fontCls={fontCls}
          deferFocusUntilSelected={compositeDefer}
          onSelectCell={onSelectCell}
          onFocusEdit={() => {
            onSelectCell();
            onRequestEdit("edit");
          }}
          onTabNext={focusValueFirst}
          onEditComplete={onEditComplete}
          onCommitKey={onCommitKey}
          onCommitKeyWithDraft={onCommitKeyWithDraft}
        />
      </div>

      {/* Middle Separator */}
      <span className="text-[#63636e] font-mono text-[0.85em] leading-none shrink-0 select-none">
        :
      </span>

      {/* Right: Value Control */}
      <div
        ref={valContainerRef}
        className={
          parentDictField.valueKind === "bool"
            ? "shrink-0 flex items-center"
            : "min-w-0 w-full"
        }
        onKeyDownCapture={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Tab") {
            const active = document.activeElement as HTMLElement | null;
            const focusables = getFocusableElements(valContainerRef.current);
            if (
              e.shiftKey &&
              (focusables.length === 0 || active === focusables[0])
            ) {
              e.preventDefault();
              e.stopPropagation();
              focusKeyLast();
            } else if (
              !e.shiftKey &&
              (focusables.length === 0 ||
                active === focusables[focusables.length - 1])
            ) {
              e.preventDefault();
              e.stopPropagation();
              active?.blur();
              onEditComplete("tab");
            }
          } else if (e.key === "Escape") {
            if (
              document.querySelector(
                '[role="listbox"], [role="menu"], [data-popover-open="true"]'
              )
            ) {
              return;
            }
            const active = document.activeElement as HTMLElement | null;
            if (active && active.dataset?.draftInput !== "true") {
              e.preventDefault();
              e.stopPropagation();
              active.blur();
              onEditComplete("escape");
            }
          }
        }}
      >
        {parentDictField.valueKind === "bool" ? (
          <div
            data-tooltip={
              entry.value.kind === "bool" && entry.value.value
                ? "true"
                : "false"
            }
            onClick={(e) => {
              e.stopPropagation();
              onSelectCell();
            }}
            className={`inline-flex items-center justify-center shrink-0 px-0.5 ${controlH}`}
          >
            <input
              type="checkbox"
              data-bool-checkbox="true"
              tabIndex={-1}
              checked={entry.value.kind === "bool" ? entry.value.value : false}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => {
                onSelectCell();
                onCommitValue({ kind: "bool", value: e.target.checked });
                e.currentTarget.blur();
              }}
              className="w-3.5 h-3.5 rounded border-[#45454f] bg-[#2a2a2f] cursor-pointer accent-[#5c85d6] shrink-0"
            />
          </div>
        ) : isSimpleVal ? (
          <CellEditor
            projectRoot={projectRoot}
            field={valueField}
            value={entry.value}
            doc={doc}
            index={index}
            compact
            inlinePair
            rowDensity={rowDensity}
            deferSubEdit={compositeDefer}
            isSelected={isSelected}
            onSelectCell={onSelectCell}
            onChange={onCommitValue}
            localization={localization}
          />
        ) : (
          renderComplexValueControl()
        )}
      </div>
    </div>
  );
};
