import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, Pencil, Plus, Trash2, X } from "lucide-react";
import {
  GdEnumOption,
  GdFieldDef,
  GdFieldKind,
  GdProjectIndex,
  TresDocument,
  TresValue,
} from "../godot/types";
import { formatTresValue } from "../godot/tresSerializer";
import {
  buildTypedDictValue,
  ensureExtResource,
  inferExtResourceType,
} from "../godot/subResourceOps";
import {
  generateNextUniqueDictKey,
  getDictEntryDefaultValue,
  getDictKeyEnumOptions,
  getDictValueEnumOptions,
  hasDuplicateDictKey,
  hasDuplicateExtResourceDictKey,
  isDrawerDictField,
} from "../godot/typedDictOps";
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
import { DraftParsedInput } from "./DraftParsedInput";
import { ExtResourcePicker } from "./ExtResourcePicker";
import {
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
 * Formats a dictionary key or value atom for compact chip previews in table cells.
 */
export function formatDictAtomChip(
  val: TresValue,
  kind: GdFieldKind | undefined,
  enumOpts: GdEnumOption[],
  doc: TresDocument,
  index: GdProjectIndex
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
  if (val.kind === "int" || val.kind === "float") return String(val.value);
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
  onCommitKey,
  onCommitKeyWithDraft,
}) => {
  const keyKind = field.keyKind;
  const [dupError, setDupError] = useState<string | null>(null);

  // Local text draft for String / StringName / int / float / flags keys
  const formatTextKey = (k: TresValue): string => {
    if (k.kind === "string" || k.kind === "string_name") return k.value;
    if (k.kind === "int" || k.kind === "float") return String(k.value);
    return "";
  };
  const [textDraft, setTextDraft] = useState<string>(() =>
    formatTextKey(currentKey)
  );
  const [isTextFocused, setIsTextFocused] = useState(false);

  // Sync external key updates when not actively editing text
  useEffect(() => {
    if (!isTextFocused) {
      setTextDraft(formatTextKey(currentKey));
      setDupError(null);
    }
  }, [currentKey, isTextFocused]);

  // Clear transient resource/composite duplicate error when entries change
  useEffect(() => {
    setDupError(null);
  }, [entries.length, rowIdx]);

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
          compact={false}
          controlH="h-7"
          fontCls="text-xs"
          ownerPopoverId={ownerPopoverId}
          disabledValues={disabledValues}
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
    return (
      <button
        type="button"
        disabled={otherUsed}
        data-tooltip={otherUsed ? "另一布尔值已存在" : "点击切换 true / false"}
        onClick={() => {
          if (otherUsed) return;
          onCommitKey({ kind: "bool", value: !curBool });
        }}
        className={`w-full h-7 px-2 rounded border text-xs font-mono text-left flex items-center justify-between transition-colors ${
          otherUsed
            ? "bg-[#232328] border-[#303038] text-[#8a8a96] cursor-not-allowed"
            : "bg-[#2a2a2f] border-[#36363e] hover:border-[#4b4b56] text-[#e4e4e7] cursor-pointer"
        }`}
      >
        <span>{curBool ? "true" : "false"}</span>
        {otherUsed && (
          <span className="text-[10px] text-[#63636e]">唯一</span>
        )}
      </button>
    );
  }

  // 3. STRING / STRINGNAME KEY — real-time uniqueness validation
  if (keyKind === "String" || keyKind === "StringName") {
    const makeKey = (s: string): TresValue =>
      keyKind === "StringName"
        ? { kind: "string_name", value: s }
        : { kind: "string", value: s };

    const handleChange = (nextStr: string) => {
      setTextDraft(nextStr);
      const candidate = makeKey(nextStr);
      if (hasDuplicateDictKey(entries, rowIdx, candidate, doc)) {
        setDupError("键已存在，不能重复");
        return;
      }
      setDupError(null);
      onCommitKey(candidate);
    };

    return (
      <div className="w-full min-w-0 flex flex-col gap-0.5">
        <input
          type="text"
          value={textDraft}
          placeholder={keyKind === "StringName" ? '&"key"' : "键名…"}
          data-tooltip={dupError || undefined}
          onFocus={() => setIsTextFocused(true)}
          onChange={(e) => handleChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setTextDraft(formatTextKey(currentKey));
              setDupError(null);
              e.currentTarget.blur();
            }
          }}
          onBlur={() => {
            setIsTextFocused(false);
            if (dupError) {
              setTextDraft(formatTextKey(currentKey));
              setDupError(null);
            }
          }}
          className={`w-full h-7 bg-[#2a2a2f] border rounded px-2 text-xs font-mono text-left text-[#e4e4e7] placeholder-[#63636e] transition-colors ${
            dupError
              ? "border-[#e58585] focus:border-[#e58585] bg-[#302022]"
              : "border-[#36363e] focus:border-[#5c85d6]"
          }`}
        />
        {dupError && (
          <span className="text-[10px] text-[#e58585] leading-tight px-0.5">
            {dupError}
          </span>
        )}
      </div>
    );
  }

  // 4. INT / FLAGS / FLOAT KEY — real-time numeric parsing & uniqueness validation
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
        setDupError("键已存在，不能重复");
        if (commitNow) {
          setTextDraft(formatTextKey(currentKey));
          setDupError(null);
        }
        return;
      }
      setDupError(null);
      if (commitNow) {
        onCommitKey(candidate);
      }
    };

    return (
      <div className="w-full min-w-0 flex flex-col gap-0.5">
        <input
          type="text"
          inputMode={isFloat ? "decimal" : "numeric"}
          value={textDraft}
          data-tooltip={dupError || undefined}
          onFocus={() => setIsTextFocused(true)}
          onChange={(e) => {
            const v = e.target.value;
            setTextDraft(v);
            const parsed = parseNum(v);
            if (parsed !== null) {
              const candidate: TresValue = isFloat
                ? { kind: "float", value: parsed }
                : { kind: "int", value: parsed };
              if (hasDuplicateDictKey(entries, rowIdx, candidate, doc)) {
                setDupError("键已存在，不能重复");
              } else {
                setDupError(null);
              }
            } else {
              setDupError(null);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              if (!dupError) {
                validateAndMaybeCommit(textDraft, true);
                e.currentTarget.blur();
              }
            } else if (e.key === "Escape") {
              e.stopPropagation();
              setTextDraft(formatTextKey(currentKey));
              setDupError(null);
              e.currentTarget.blur();
            }
          }}
          onBlur={() => {
            setIsTextFocused(false);
            validateAndMaybeCommit(textDraft, true);
          }}
          className={`w-full h-7 bg-[#2a2a2f] border rounded px-2 text-xs font-mono tabular-nums text-left text-[#e4e4e7] transition-colors ${
            dupError
              ? "border-[#e58585] focus:border-[#e58585] bg-[#302022]"
              : "border-[#36363e] focus:border-[#5c85d6]"
          }`}
        />
        {dupError && (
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
        <div className={dupError ? "rounded ring-1 ring-[#e58585]" : undefined}>
          <ExtResourcePicker
            projectRoot={projectRoot}
            currentPath={curPath}
            index={index}
            compact={false}
            ownerPopoverId={ownerPopoverId}
            onSelect={(resPath) => {
              const candidate: TresValue = {
                kind: "string",
                value: resPath ?? "",
              };
              if (hasDuplicateDictKey(entries, rowIdx, candidate, doc)) {
                setDupError("键已存在，不能重复");
                return;
              }
              setDupError(null);
              onCommitKey(candidate);
            }}
          />
        </div>
        {dupError && (
          <span className="text-[10px] text-[#e58585] leading-tight px-0.5">
            {dupError}
          </span>
        )}
      </div>
    );
  }

  // 6. EXT_RESOURCE / CUSTOM RESOURCE KEY (Edge Case #2: strict ExtResourcePicker only, NO inline SubResource creation,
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
          data-tooltip={`已有内联子资源键：${info.className}`}
          className="w-full h-7 px-2 rounded bg-[#232328] border border-[#32323a] text-xs text-[#a1a1aa] flex items-center truncate select-none"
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
        <div className={dupError ? "rounded ring-1 ring-[#e58585]" : undefined}>
          <ExtResourcePicker
            projectRoot={projectRoot}
            currentPath={curPath}
            resourceType={field.keyResourceType}
            index={index}
            compact={false}
            placeholder={`选择 ${field.keyResourceType ?? "资源"} 键…`}
            leadingIndicator={keyKind === "sub_resource" ? "dot" : "icon"}
            ownerPopoverId={ownerPopoverId}
            onSelect={(resPath) => {
              if (!resPath) {
                const nullKey: TresValue = { kind: "null" };
                if (hasDuplicateDictKey(entries, rowIdx, nullKey, doc)) {
                  setDupError("已存在空键，不能重复");
                  return;
                }
                setDupError(null);
                onCommitKey(nullKey);
                return;
              }
              // Pre-check res:// path uniqueness BEFORE registering ext_resource in draftDoc!
              if (hasDuplicateExtResourceDictKey(entries, rowIdx, resPath, doc)) {
                setDupError("该资源键已存在，不能重复");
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
        {dupError && (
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
        setDupError("键已存在，不能重复");
        return;
      }
      setDupError(null);
      onCommitKey(candidate);
    };
    const cls = `w-1/2 h-7 bg-[#2a2a2f] border rounded px-1.5 text-xs font-mono tabular-nums text-left text-[#e4e4e7] ${
      dupError
        ? "border-[#e58585] focus:border-[#e58585]"
        : "border-[#36363e] focus:border-[#5c85d6]"
    }`;
    return (
      <div className="w-full min-w-0 flex flex-col gap-0.5">
        <div className="flex items-center gap-1">
          <DraftParsedInput
            value={x}
            format={String}
            parse={isInt ? parseStrictInt : parseStrictFloat}
            inputMode={isInt ? "numeric" : "decimal"}
            onCommit={(nx) => commitVec(nx, y)}
            className={cls}
          />
          <DraftParsedInput
            value={y}
            format={String}
            parse={isInt ? parseStrictInt : parseStrictFloat}
            inputMode={isInt ? "numeric" : "decimal"}
            onCommit={(ny) => commitVec(x, ny)}
            className={cls}
          />
        </div>
        {dupError && (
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
        setDupError("键已存在，不能重复");
        return;
      }
      setDupError(null);
      onCommitKey(candidate);
    };
    return (
      <div className="w-full min-w-0 flex flex-col gap-0.5">
        <div className="flex items-center gap-1">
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
            onCommit={([r, g, b]) => commitCol(r, g, b, col.a)}
            className={`flex-1 min-w-0 h-7 bg-[#2a2a2f] border rounded px-1.5 text-xs font-mono tabular-nums text-left text-[#e4e4e7] ${
              dupError
                ? "border-[#e58585]"
                : "border-[#36363e] focus:border-[#5c85d6]"
            }`}
          />
        </div>
        {dupError && (
          <span className="text-[10px] text-[#e58585] leading-tight px-0.5">
            {dupError}
          </span>
        )}
      </div>
    );
  }

  // Fallback read-only key display
  return (
    <div className="w-full h-7 px-2 rounded bg-[#232328] border border-[#32323a] text-xs font-mono text-[#8a8a96] flex items-center truncate">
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
      format={String}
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

  const summaryContent =
    entries.length === 0 ? (
      <span
        className={`${CELL_CHIP_FONT_CLS} font-mono text-[#63636e] select-none`}
      >
        {"{}"}
      </span>
    ) : (
      <div className="flex items-center gap-1 overflow-hidden flex-1 min-w-0">
        <span
          className={`px-1 py-0.2 rounded bg-[#2c2c33] ${CELL_AUX_FONT_CLS} leading-none font-mono tabular-nums text-[#a1a1aa] shrink-0`}
        >
          {entries.length}
        </span>
        {entries.slice(0, 2).map((entry, idx) => {
          const kText = formatDictAtomChip(
            entry.key,
            field.keyKind,
            keyEnumOpts,
            doc,
            index
          );
          const vText = formatDictAtomChip(
            entry.value,
            field.valueKind,
            valEnumOpts,
            doc,
            index
          );
          return (
            <span
              key={idx}
              data-tooltip={`${kText}: ${vText}`}
              className={`px-1.5 py-0.2 rounded bg-[#25252b] border border-[#34343c] ${
                isDefaultValue ? "text-[#71717a]" : "text-[#d4d4d8]"
              } ${CELL_CHIP_FONT_CLS} leading-tight truncate min-w-0 max-w-[140px]`}
            >
              <span className="text-[#a1a1aa]">{kText}</span>
              <span className="text-[#63636e] mx-0.5">:</span>
              <span>{vText}</span>
            </span>
          );
        })}
        {entries.length > 2 && (
          <span
            className={`${CELL_AUX_FONT_CLS} leading-none font-mono tabular-nums text-[#71717a] shrink-0`}
          >
            +{entries.length - 2}
          </span>
        )}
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
          usesDrawer ? "在右侧抽屉编辑字典" : "编辑字典键值对"
        }
        aria-label={usesDrawer ? "在右侧抽屉编辑字典" : "编辑字典键值对"}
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
                {"{}"}（空字典）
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
                      data-tooltip="删除键值对"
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
            <div className="flex flex-col gap-1 pt-0.5 border-t border-[#303036]">
              <button
                type="button"
                disabled={!canAddEntry}
                data-tooltip={
                  !canAddEntry ? nextKeyCandidate.exhaustedReason : undefined
                }
                onClick={handleAddEntry}
                className={`w-full flex items-center justify-center gap-1.5 h-7 rounded border text-xs font-medium transition-colors ${
                  canAddEntry
                    ? "bg-[#2a2a2f] border-[#3a3a42] text-[#d4d4d8] hover:bg-[#32323a] cursor-pointer"
                    : "bg-[#222227] border-[#2e2e36] text-[#63636e] cursor-not-allowed"
                }`}
              >
                <Plus className="w-3.5 h-3.5" />
                <span>
                  {canAddEntry
                    ? "添加键值对"
                    : nextKeyCandidate.exhaustedReason ?? "无法继续添加"}
                </span>
              </button>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
