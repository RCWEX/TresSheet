import React, { useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  GripVertical,
  Layers,
  ListPlus,
  Pin,
  PinOff,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { usePointerListReorder } from "../hooks/usePointerListReorder";
import { useI18n } from "../i18n";
import { fieldTooltipAttrs } from "../utils/tooltipAttrs";
import {
  GdFieldDef,
  GdProjectIndex,
  TresDocument,
  TresProperty,
  TresSubResource,
  TresValue,
} from "../godot/types";
import {
  buildTypedArrayValue,
  buildTypedDictValue,
  cloneTresDocument,
  createSubResourceForClass,
  duplicateSubResourceInDoc,
  ensureExtResource,
  getSubResourceClassChoices,
  inferExtResourceType,
  resolveSubResourceClass,
  setPropertyInList,
} from "../godot/subResourceOps";
import {
  collectSubResourceRefsInValue,
  gcAndTopoSortSubResources,
} from "../godot/tresSerializer";
import {
  collectSheetStringDictKeys,
  createDictValueFieldDef,
  generateNextUniqueDictKey,
  getDictEntryDefaultValue,
  getDictKeyEnumOptions,
  getDictValueDefaultForKind,
  getEffectiveDictEntries,
  getMissingEnumDictKeysInEntries,
  updateFlattenedDictEntryValue,
} from "../godot/typedDictOps";
import { CellEditor, CellValueUpdater, summarizeSubResource } from "./CellEditor";
import { ExtResourcePicker, ResourceJumpContext } from "./ExtResourcePicker";
import { formatDictAtomChip, TypedDictKeyControl } from "./TypedDictEditor";
import {
  resolveJumpableTresSheet,
  type ResourceJumpController,
} from "../utils/sheetNavigation";

import { AliasDisplayMode, LoadedTresRow, SheetConfig } from "../types/workspace";

interface SubResourceDrawerProps {
  projectRoot: string | null;
  context: {
    rowResPath?: string;
    fileName: string;
    field: GdFieldDef;
    doc: TresDocument;
    /** When set on a `Dictionary[K, V]` field, edits ONLY this single 0-based entry's value directly */
    dictEntryIndex?: number;
  } | null;
  index: GdProjectIndex;
  /** Loaded documents in the active sheet (used for sheet-wide String/StringName dict key autocomplete) */
  sheetDocs?: readonly TresDocument[];
  /** Optional sheet navigation dependencies so external `.tres` pickers inside the drawer can jump to their owning sheet */
  sheets?: readonly SheetConfig[];
  rowsBySheet?: Record<string, LoadedTresRow[]>;
  externalTresCache?: Record<string, TresDocument | null>;
  onNavigateToExternalResource?: (sheetId: string, resPath: string) => void;
  fieldAliases: Record<string, Record<string, string>>;
  aliasDisplayMode: AliasDisplayMode;
  width: number;
  pinned: boolean;
  onResizeWidth: (nextWidth: number) => void;
  onTogglePin: () => void;
  onUpdateDoc: (nextDoc: TresDocument, dirtyFieldName: string) => void;
  onClose: () => void;
}

function getPolymorphicChoices(
  baseClassName: string | undefined,
  index: GdProjectIndex
): string[] {
  if (!baseClassName) return [];
  if (baseClassName === "Resource") {
    return Object.values(index.classes)
      .filter((c) => c.isResource)
      .map((c) => c.className)
      .sort((a, b) => a.localeCompare(b));
  }
  const base = index.classes[baseClassName];
  if (!base) return [baseClassName];
  return [base.className, ...base.subclasses];
}

interface SubResourceCardEditorProps {
  projectRoot: string | null;
  sub: TresSubResource;
  doc: TresDocument;
  index: GdProjectIndex;
  fieldAliases: Record<string, Record<string, string>>;
  aliasDisplayMode: AliasDisplayMode;
  depth: number;
  onMutateDoc: (mutator: (draft: TresDocument) => void) => void;
}

const SubResourceCardEditor: React.FC<SubResourceCardEditorProps> = ({
  projectRoot,
  sub,
  doc,
  index,
  fieldAliases,
  aliasDisplayMode,
  depth,
  onMutateDoc,
}) => {
  const { t } = useI18n();
  const cls = resolveSubResourceClass(doc, sub, index);
  const [expandedNested, setExpandedNested] = useState<Record<string, boolean>>({});

  if (!cls) {
    return (
      <div className="text-xs text-[#8a8a96] py-1">
        {t("drawer.scriptNotFound", { type: sub.type, id: sub.id })}
      </div>
    );
  }

  if (cls.allFields.length === 0) {
    return (
      <div className="text-xs text-[#71717a] py-1">
        {t("drawer.noExportFields", { className: cls.className })}
      </div>
    );
  }

  const updateSubProp = (propKey: string, updater: CellValueUpdater) => {
    onMutateDoc((draft) => {
      const targetSub = draft.subResources.find((s) => s.id === sub.id);
      if (!targetSub) return;
      const nextVal = typeof updater === "function" ? updater(draft) : updater;
      setPropertyInList(targetSub.properties, propKey, nextVal);
    });
  };

  const updateSubExtProp = (
    propKey: string,
    resPath: string | null,
    hintType?: string
  ) => {
    onMutateDoc((draft) => {
      const targetSub = draft.subResources.find((s) => s.id === sub.id);
      if (!targetSub) return;
      if (!resPath) {
        setPropertyInList(targetSub.properties, propKey, { kind: "null" });
        return;
      }
      const extId = ensureExtResource(
        draft,
        resPath,
        inferExtResourceType(resPath, hintType),
        index
      );
      setPropertyInList(targetSub.properties, propKey, {
        kind: "ext_resource",
        id: extId,
      });
    });
  };

  return (
    <div className="flex flex-col gap-2">
      {cls.allFields.map((f) => {
        const prop = sub.properties.find((p) => p.key === f.name);
        const isNestedSub =
          f.kind === "sub_resource" ||
          (f.kind === "array" && f.elementKind === "sub_resource") ||
          (f.kind === "dictionary" && f.valueKind === "sub_resource");

        if (isNestedSub) {
          const isExpanded = expandedNested[f.name] ?? true;
          const items =
            f.kind === "array"
              ? prop?.value.kind === "typed_array" || prop?.value.kind === "array"
                ? prop.value.items
                : []
              : f.kind === "dictionary"
              ? prop?.value.kind === "typed_dict" || prop?.value.kind === "dict"
                ? prop.value.entries
                : []
              : prop?.value && prop.value.kind !== "null"
              ? [prop.value]
              : [];

          return (
            <div
              key={f.name}
              className="rounded border border-[#303036] bg-[#1a1a1e] overflow-hidden mt-0.5"
            >
              <button
                type="button"
                onClick={() =>
                  setExpandedNested((prev) => ({
                    ...prev,
                    [f.name]: !isExpanded,
                  }))
                }
                className="w-full px-2.5 py-1.5 flex items-center justify-between bg-[#242428] hover:bg-[#2a2a30] text-xs transition-colors"
              >
                <span className="flex items-center gap-1.5 font-medium text-[#d4d4d8] min-w-0">
                  {isExpanded ? (
                    <ChevronDown className="w-3.5 h-3.5 text-[#8a8a96] shrink-0" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 text-[#8a8a96] shrink-0" />
                  )}
                  <span className="font-mono text-[11px] truncate">{f.name}</span>
                  <span className="text-[10px] font-mono text-[#71717a] truncate">
                    {f.rawType}
                  </span>
                </span>
                <span className="text-[10px] px-1.5 py-0.2 rounded bg-[#2d2d34] text-[#a1a1aa] font-mono tabular-nums shrink-0">
                  {items.length}
                </span>
              </button>

              {isExpanded && (
                <div className="p-2.5 border-t border-[#303036]">
                  <SubResourceFieldBody
                    key={`${sub.id}::${f.name}`}
                    projectRoot={projectRoot}
                    field={f}
                    ownerProps={sub.properties}
                    ownerSubId={sub.id}
                    doc={doc}
                    index={index}
                    fieldAliases={fieldAliases}
                    aliasDisplayMode={aliasDisplayMode}
                    depth={depth + 1}
                    onMutateDoc={onMutateDoc}
                  />
                </div>
              )}
            </div>
          );
        }

        const alias = fieldAliases[f.definedIn]?.[f.name];

        // Unified left-aligned grid form row: fixed label col + uniform bordered input control
        return (
          <div
            key={f.name}
            className="grid grid-cols-[124px_1fr] items-center gap-2.5 min-w-0"
          >
            <div
              className="text-left text-[length:var(--ts-font-size,12px)] text-[#a1a1aa] overflow-hidden select-none flex items-center gap-1 min-w-0"
              {...fieldTooltipAttrs(f)}
            >
              {alias ? (
                <>
                  <span className="text-[#d4d4d8] shrink-0 max-w-full truncate">
                    {alias}
                  </span>
                  {aliasDisplayMode === "alias_with_raw" && (
                    <span className="font-mono text-[10px] text-[#6b6b76] truncate min-w-0 flex-1">
                      {f.name}
                    </span>
                  )}
                </>
              ) : (
                <span className="font-mono truncate">{f.name}</span>
              )}
            </div>
            <div className="min-w-0 flex items-center justify-start">
              {f.kind === "ext_resource" ? (
                <ExtResourcePicker
                  projectRoot={projectRoot}
                  currentPath={(() => {
                    if (prop?.value.kind !== "ext_resource") return "";
                    const extId = prop.value.id;
                    return (
                      doc.extResources.find((e) => e.id === extId)?.path ?? ""
                    );
                  })()}
                  resourceType={f.resourceType}
                  index={index}
                  compact={false}
                  onSelect={(resPath) =>
                    updateSubExtProp(f.name, resPath, f.resourceType)
                  }
                />
              ) : (
                <CellEditor
                  projectRoot={projectRoot}
                  field={f}
                  value={prop?.value}
                  doc={doc}
                  index={index}
                  compact={false}
                  onChange={(updater) => updateSubProp(f.name, updater)}
                />
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};

interface SubResourceFieldBodyProps {
  projectRoot: string | null;
  field: GdFieldDef;
  ownerProps: TresProperty[];
  ownerSubId?: string;
  doc: TresDocument;
  index: GdProjectIndex;
  /** Sheet-wide String/StringName dictionary key candidates (for top-level sheet dict fields) */
  dictKeySuggestions?: readonly string[];
  fieldAliases: Record<string, Record<string, string>>;
  aliasDisplayMode: AliasDisplayMode;
  depth: number;
  onMutateDoc: (mutator: (draft: TresDocument) => void) => void;
}

function getDrawerTargetProps(
  draft: TresDocument,
  ownerSubId?: string
): TresProperty[] | undefined {
  if (!ownerSubId) return draft.resource.properties;
  return draft.subResources.find((s) => s.id === ownerSubId)?.properties;
}

const DictFieldDrawerBody: React.FC<SubResourceFieldBodyProps> = ({
  projectRoot,
  field,
  ownerProps,
  ownerSubId,
  doc,
  index,
  dictKeySuggestions,
  fieldAliases,
  aliasDisplayMode,
  depth,
  onMutateDoc,
}) => {
  const { t, tPlural } = useI18n();
  const [collapsedCards, setCollapsedCards] = useState<Record<number, boolean>>({});

  const prop = ownerProps.find((p) => p.key === field.name);
  const getTargetProps = (draft: TresDocument) =>
    getDrawerTargetProps(draft, ownerSubId);

  const entries: { key: TresValue; value: TresValue }[] =
    prop?.value.kind === "typed_dict" || prop?.value.kind === "dict"
      ? prop.value.entries
      : field.defaultValue?.kind === "typed_dict" ||
        field.defaultValue?.kind === "dict"
      ? field.defaultValue.entries
      : [];
  const valueField = createDictValueFieldDef(field);
  const valSubChoices =
    field.valueKind === "sub_resource"
      ? getSubResourceClassChoices(field.valueResourceType, index)
      : [];
  const nextKeyCandidate = generateNextUniqueDictKey(field, entries, doc, index);
  const canAddEntry = nextKeyCandidate.key !== null;
  const missingEnumOpts =
    field.keyKind === "enum"
      ? getMissingEnumDictKeysInEntries(entries, field, doc, index)
      : [];

  const getCurEntriesInDraft = (
    draft: TresDocument
  ): { key: TresValue; value: TresValue }[] => {
    const curProp = getTargetProps(draft)?.find((p) => p.key === field.name);
    const val = curProp?.value ?? field.defaultValue;
    if (val && (val.kind === "typed_dict" || val.kind === "dict")) {
      return val.entries.map((e) => ({
        key: structuredClone(e.key),
        value: structuredClone(e.value),
      }));
    }
    return [];
  };

  const setDictEntries = (
    draft: TresDocument,
    nextEntries: { key: TresValue; value: TresValue }[],
    gcSubResources = false
  ) => {
    const tp = getTargetProps(draft);
    if (!tp) return;
    const typedVal = buildTypedDictValue(draft, field, nextEntries, index);
    setPropertyInList(tp, field.name, typedVal);
    if (gcSubResources) {
      draft.subResources = gcAndTopoSortSubResources(draft);
    }
  };

  const gcIfRemovedHasSubRefs = (
    draft: TresDocument,
    removedVals: TresValue[]
  ) => {
    const refs = new Set<string>();
    for (const rv of removedVals) {
      collectSubResourceRefsInValue(rv, refs);
    }
    if (refs.size > 0) {
      draft.subResources = gcAndTopoSortSubResources(draft);
    }
  };

  const handleAddDictEntry = () => {
    if (!nextKeyCandidate.key) return;
    onMutateDoc((draft) => {
      const cur = getCurEntriesInDraft(draft);
      cur.push({
        key: structuredClone(nextKeyCandidate.key!),
        value: getDictEntryDefaultValue(field, index),
      });
      setDictEntries(draft, cur);
    });
  };

  const handleFillAllEnumDictKeys = () => {
    if (missingEnumOpts.length === 0) return;
    onMutateDoc((draft) => {
      const cur = getCurEntriesInDraft(draft);
      const missing = getMissingEnumDictKeysInEntries(cur, field, draft, index);
      if (missing.length === 0) return;
      for (const opt of missing) {
        cur.push({
          key: { kind: "int", value: opt.value },
          value: structuredClone(getDictValueDefaultForKind(field, index)),
        });
      }
      setDictEntries(draft, cur);
    });
  };

  const handleDeleteDictEntry = (idx: number) => {
    onMutateDoc((draft) => {
      const cur = getCurEntriesInDraft(draft);
      if (idx < 0 || idx >= cur.length) return;
      const [removed] = cur.splice(idx, 1);
      setDictEntries(draft, cur);
      gcIfRemovedHasSubRefs(draft, [removed.key, removed.value]);
    });
  };

  return (
      <div className="flex flex-col gap-2.5">
        {entries.length === 0 && (
          <div className="rounded-md border border-[#303036] bg-[#1a1a1e] py-5 text-center text-xs text-[#71717a] font-mono">
            {"{}"} {t("drawer.emptyDict")}
          </div>
        )}

        {entries.map((entry, idx) => {
          const isCollapsed = !!collapsedCards[idx];
          const isSubValue = field.valueKind === "sub_resource";
          const entryVal = entry.value;
          const sub =
            isSubValue && entryVal.kind === "sub_resource"
              ? doc.subResources.find((s) => s.id === entryVal.id)
              : undefined;
          const ext =
            isSubValue && entryVal.kind === "ext_resource"
              ? doc.extResources.find((e) => e.id === entryVal.id)
              : undefined;
          const subInfo = sub
            ? summarizeSubResource(doc, sub, index)
            : undefined;

          return (
            <div
              key={idx}
              className="rounded-md border border-[#32323a] bg-[#212126] overflow-hidden"
            >
              {/* Entry Card Header: Key control | : | summary | delete */}
              <div className="px-2.5 py-2 bg-[#26262c] border-b border-[#303036] flex items-center gap-1.5">
                {isSubValue && (
                  <button
                    type="button"
                    onClick={() =>
                      setCollapsedCards((p) => ({ ...p, [idx]: !p[idx] }))
                    }
                    className="text-[#8a8a96] hover:text-[#e4e4e7] shrink-0"
                  >
                    {isCollapsed ? (
                      <ChevronRight className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </button>
                )}

                <div className="w-[46%] min-w-0">
                  <TypedDictKeyControl
                    projectRoot={projectRoot}
                    field={field}
                    entries={entries}
                    rowIdx={idx}
                    currentKey={entry.key}
                    doc={doc}
                    index={index}
                    keySuggestions={!ownerSubId ? dictKeySuggestions : undefined}
                    onCommitKey={(nextKey) => {
                      onMutateDoc((draft) => {
                        const cur = getCurEntriesInDraft(draft);
                        if (!cur[idx]) return;
                        cur[idx].key = nextKey;
                        setDictEntries(draft, cur);
                      });
                    }}
                    onCommitKeyWithDraft={(updater) => {
                      onMutateDoc((draft) => {
                        const cur = getCurEntriesInDraft(draft);
                        if (!cur[idx]) return;
                        cur[idx].key = updater(draft);
                        setDictEntries(draft, cur);
                      });
                    }}
                  />
                </div>

                <span className="text-xs font-mono text-[#63636e] shrink-0 select-none">
                  :
                </span>

                <div className="flex-1 min-w-0 flex items-center gap-1.5 overflow-hidden">
                  {isSubValue ? (
                    sub ? (
                      <span className="text-xs font-medium text-[#d4d4d8] truncate">
                        {subInfo?.className}
                        {subInfo?.summary ? (
                          <span className="text-[#8a8a96] font-normal">
                            {" "}
                            · {subInfo.summary}
                          </span>
                        ) : null}
                      </span>
                    ) : ext ? (
                      <span className="text-xs text-[#a1a1aa] truncate">
                        {ext.path.split("/").pop() || ext.path}
                      </span>
                    ) : (
                      <span className="text-xs font-mono text-[#63636e]">
                        null
                      </span>
                    )
                  ) : (
                    <span className="text-[11px] font-mono text-[#71717a] truncate">
                      {field.valueRawType}
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  data-tooltip={t("drawer.deleteEntry")}
                  onClick={() => handleDeleteDictEntry(idx)}
                  className="p-1 rounded text-[#8a8a96] hover:text-[#e58585] hover:bg-[#32323a] shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Entry Card Value Body */}
              {(!isSubValue || !isCollapsed) && (
                <div className="p-3">
                  {isSubValue ? (
                    sub ? (
                      <div className="flex flex-col gap-2">
                        <div className="flex items-center justify-between text-[11px] text-[#71717a] pb-1.5 border-b border-[#2e2e36]">
                          <span className="font-mono truncate">{sub.id}</span>
                          <button
                            type="button"
                            onClick={() =>
                              onMutateDoc((draft) => {
                                const cur = getCurEntriesInDraft(draft);
                                if (!cur[idx]) return;
                                const prevVal = cur[idx].value;
                                cur[idx].value = { kind: "null" };
                                setDictEntries(draft, cur);
                                gcIfRemovedHasSubRefs(draft, [prevVal]);
                              })
                            }
                            className="text-[#8a8a96] hover:text-[#e58585] transition-colors shrink-0"
                          >
                            {t("drawer.clearToNull")}
                          </button>
                        </div>
                        <SubResourceCardEditor
                          projectRoot={projectRoot}
                          sub={sub}
                          doc={doc}
                          index={index}
                          fieldAliases={fieldAliases}
                          aliasDisplayMode={aliasDisplayMode}
                          depth={depth + 1}
                          onMutateDoc={onMutateDoc}
                        />
                      </div>
                    ) : ext ? (
                      <div className="flex flex-col gap-2">
                        <div className="text-xs text-[#a1a1aa] font-medium flex items-center gap-1.5">
                          <FileCode2 className="w-3.5 h-3.5" />
                          {t("drawer.extResourceHeading")}
                        </div>
                        <ExtResourcePicker
                          projectRoot={projectRoot}
                          currentPath={ext.path}
                          resourceType={field.valueResourceType}
                          index={index}
                          compact={false}
                          onSelect={(resPath) =>
                            onMutateDoc((draft) => {
                              const cur = getCurEntriesInDraft(draft);
                              if (!cur[idx]) return;
                              const prevVal = cur[idx].value;
                              if (!resPath) {
                                cur[idx].value = { kind: "null" };
                              } else {
                                const extId = ensureExtResource(
                                  draft,
                                  resPath,
                                  inferExtResourceType(resPath, "Resource"),
                                  index
                                );
                                cur[idx].value = {
                                  kind: "ext_resource",
                                  id: extId,
                                };
                              }
                              setDictEntries(draft, cur);
                              gcIfRemovedHasSubRefs(draft, [prevVal]);
                            })
                          }
                        />
                      </div>
                    ) : (
                      <div className="flex flex-col gap-2">
                        <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto">
                          {valSubChoices.map((clsName) => (
                            <button
                              key={clsName}
                              type="button"
                              onClick={() =>
                                onMutateDoc((draft) => {
                                  const created = createSubResourceForClass(
                                    draft,
                                    clsName,
                                    index
                                  );
                                  const cur = getCurEntriesInDraft(draft);
                                  if (!cur[idx]) return;
                                  cur[idx].value = {
                                    kind: "sub_resource",
                                    id: created.id,
                                  };
                                  setDictEntries(draft, cur);
                                })
                              }
                              className="px-2.5 py-1 rounded bg-[#2a2a2f] border border-[#3a3a44] text-[#e4e4e7] hover:bg-[#32323a] text-xs flex items-center gap-1"
                            >
                              <Plus className="w-3 h-3" />
                              {clsName}
                            </button>
                          ))}
                        </div>
                        <div className="pt-2 border-t border-[#303036]">
                          <ExtResourcePicker
                            projectRoot={projectRoot}
                            currentPath=""
                            resourceType={field.valueResourceType}
                            index={index}
                            compact={false}
                            placeholder={t("drawer.extTresPlaceholder")}
                            onSelect={(resPath) => {
                              if (!resPath) return;
                              onMutateDoc((draft) => {
                                const extId = ensureExtResource(
                                  draft,
                                  resPath,
                                  inferExtResourceType(resPath, "Resource"),
                                  index
                                );
                                const cur = getCurEntriesInDraft(draft);
                                if (!cur[idx]) return;
                                cur[idx].value = {
                                  kind: "ext_resource",
                                  id: extId,
                                };
                                setDictEntries(draft, cur);
                              });
                            }}
                          />
                        </div>
                      </div>
                    )
                  ) : (
                    <CellEditor
                      projectRoot={projectRoot}
                      field={valueField}
                      value={entry.value}
                      doc={doc}
                      index={index}
                      compact={false}
                      onChange={(updater) =>
                        onMutateDoc((draft) => {
                          const cur = getCurEntriesInDraft(draft);
                          if (!cur[idx]) return;
                          const prevVal = cur[idx].value;
                          const nextVal =
                            typeof updater === "function"
                              ? updater(draft)
                              : updater;
                          cur[idx].value = nextVal;
                          setDictEntries(draft, cur);
                          gcIfRemovedHasSubRefs(draft, [prevVal]);
                        })
                      }
                    />
                  )}
                </div>
              )}
            </div>
          );
        })}

        {/* Add Key-Value Footer */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={!canAddEntry}
            data-tooltip={
              !canAddEntry ? nextKeyCandidate.exhaustedReason : undefined
            }
            onClick={handleAddDictEntry}
            className={`flex-1 min-w-0 h-8 rounded-md border text-xs font-medium flex items-center justify-center gap-1.5 transition-colors ${
              canAddEntry
                ? "bg-[#2a2a2f] border-[#3a3a44] text-[#e4e4e7] hover:bg-[#32323a] cursor-pointer"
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
              onClick={handleFillAllEnumDictKeys}
              className="shrink-0 h-8 px-2.5 rounded-md border border-[#3a3a44] bg-[#24242a] hover:bg-[#2f2f38] text-xs font-medium text-[#b4b4c0] hover:text-[#e4e4e7] flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
            >
              <ListPlus className="w-3.5 h-3.5 shrink-0" />
              <span>{t("drawer.fillAll")}</span>
            </button>
          )}
        </div>
      </div>
    );
};

const SingleSubResourceDrawerBody: React.FC<SubResourceFieldBodyProps> = ({
  projectRoot,
  field,
  ownerProps,
  ownerSubId,
  doc,
  index,
  fieldAliases,
  aliasDisplayMode,
  depth,
  onMutateDoc,
}) => {
  const { t } = useI18n();
  const [classFilter, setClassFilter] = useState("");

  const choices = getPolymorphicChoices(field.resourceType, index);
  const filteredChoices = classFilter.trim()
    ? choices.filter((c) =>
        c.toLowerCase().includes(classFilter.trim().toLowerCase())
      )
    : choices;
  const prop = ownerProps.find((p) => p.key === field.name);
  const getTargetProps = (draft: TresDocument) =>
    getDrawerTargetProps(draft, ownerSubId);

  const val = prop?.value;
  const sub =
    val?.kind === "sub_resource"
      ? doc.subResources.find((s) => s.id === val.id)
      : undefined;
  const ext =
    val?.kind === "ext_resource"
      ? doc.extResources.find((e) => e.id === val.id)
      : undefined;

  return (
      <div className="flex flex-col gap-3">
        {sub ? (
          <div className="rounded-md border border-[#32323a] bg-[#212126] overflow-hidden">
            <div className="px-3 py-2 bg-[#26262c] border-b border-[#32323a] flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="text-xs font-medium text-[#e4e4e7] truncate">
                  {summarizeSubResource(doc, sub, index).className}
                </span>
                <span className="text-[10px] font-mono text-[#71717a] truncate">
                  {sub.id}
                </span>
              </div>
              <button
                type="button"
                data-tooltip={t("drawer.clearToNull")}
                onClick={() =>
                  onMutateDoc((draft) => {
                    const tp = getTargetProps(draft);
                    if (tp) setPropertyInList(tp, field.name, { kind: "null" });
                  })
                }
                className="p-1 text-[#8a8a96] hover:text-[#e58585] rounded hover:bg-[#303038] shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="p-3">
              <SubResourceCardEditor
                projectRoot={projectRoot}
                sub={sub}
                doc={doc}
                index={index}
                fieldAliases={fieldAliases}
                aliasDisplayMode={aliasDisplayMode}
                depth={depth}
                onMutateDoc={onMutateDoc}
              />
            </div>
          </div>
        ) : ext ? (
          <div className="rounded-md border border-[#32323a] bg-[#212126] p-3 flex flex-col gap-2">
            <div className="text-xs text-[#a1a1aa] font-medium flex items-center gap-1.5">
              <FileCode2 className="w-3.5 h-3.5" />
              {t("drawer.extResourceHeading")}
            </div>
            <ExtResourcePicker
              projectRoot={projectRoot}
              currentPath={ext.path}
              resourceType={field.resourceType}
              index={index}
              compact={false}
              onSelect={(resPath) =>
                onMutateDoc((draft) => {
                  const tp = getTargetProps(draft);
                  if (!tp) return;
                  if (!resPath) {
                    setPropertyInList(tp, field.name, { kind: "null" });
                    return;
                  }
                  const extId = ensureExtResource(
                    draft,
                    resPath,
                    inferExtResourceType(resPath, "Resource"),
                    index
                  );
                  setPropertyInList(tp, field.name, {
                    kind: "ext_resource",
                    id: extId,
                  });
                })
              }
            />
          </div>
        ) : (
          <div className="rounded-md border border-[#303036] bg-[#1a1a1e] p-3 flex flex-col gap-2.5">
            {choices.length > 6 && (
              <div className="flex items-center gap-1.5 bg-[#242428] border border-[#34343c] rounded px-2 h-7">
                <Search className="w-3 h-3 text-[#71717a] shrink-0" />
                <input
                  value={classFilter}
                  onChange={(e) => setClassFilter(e.target.value)}
                  placeholder={t("drawer.searchResourceClass")}
                  className="w-full bg-transparent text-xs text-[#e4e4e7] placeholder-[#71717a] text-left"
                />
              </div>
            )}
            <div className="flex flex-wrap gap-1.5 max-h-48 overflow-y-auto">
              {filteredChoices.map((clsName) => (
                <button
                  key={clsName}
                  type="button"
                  onClick={() =>
                    onMutateDoc((draft) => {
                      const tp = getTargetProps(draft);
                      if (!tp) return;
                      const created = createSubResourceForClass(
                        draft,
                        clsName,
                        index
                      );
                      setPropertyInList(tp, field.name, {
                        kind: "sub_resource",
                        id: created.id,
                      });
                    })
                  }
                  className="px-2.5 py-1 rounded bg-[#2a2a2f] border border-[#3a3a44] text-[#e4e4e7] hover:bg-[#32323a] text-xs flex items-center gap-1"
                >
                  <Plus className="w-3 h-3" />
                  {clsName}
                </button>
              ))}
            </div>
            <div className="w-full pt-2 border-t border-[#303036]">
              <ExtResourcePicker
                projectRoot={projectRoot}
                currentPath=""
                resourceType={field.resourceType}
                index={index}
                compact={false}
                placeholder={t("drawer.extTresPlaceholder")}
                onSelect={(resPath) => {
                  if (!resPath) return;
                  onMutateDoc((draft) => {
                    const tp = getTargetProps(draft);
                    if (!tp) return;
                    const extId = ensureExtResource(
                      draft,
                      resPath,
                      inferExtResourceType(resPath, "Resource"),
                      index
                    );
                    setPropertyInList(tp, field.name, {
                      kind: "ext_resource",
                      id: extId,
                    });
                  });
                }}
              />
            </div>
          </div>
        )}
      </div>
    );
};

const ArraySubResourceDrawerBody: React.FC<SubResourceFieldBodyProps> = ({
  projectRoot,
  field,
  ownerProps,
  ownerSubId,
  doc,
  index,
  fieldAliases,
  aliasDisplayMode,
  depth,
  onMutateDoc,
}) => {
  const { t } = useI18n();
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [classFilter, setClassFilter] = useState("");
  const [collapsedCards, setCollapsedCards] = useState<Record<number, boolean>>({});

  const choices = getPolymorphicChoices(field.resourceType, index);
  const filteredChoices = classFilter.trim()
    ? choices.filter((c) =>
        c.toLowerCase().includes(classFilter.trim().toLowerCase())
      )
    : choices;
  const prop = ownerProps.find((p) => p.key === field.name);
  const getTargetProps = (draft: TresDocument) =>
    getDrawerTargetProps(draft, ownerSubId);

  const items: TresValue[] =
    prop?.value.kind === "typed_array" || prop?.value.kind === "array"
      ? prop.value.items
      : [];

  const setArrayItems = (draft: TresDocument, nextItems: TresValue[]) => {
    const tp = getTargetProps(draft);
    if (!tp) return;
    const typedVal = buildTypedArrayValue(draft, field, nextItems, index);
    setPropertyInList(tp, field.name, typedVal);
  };

  const handleReorder = (fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0) return;
    onMutateDoc((draft) => {
      const curProp = getTargetProps(draft)?.find((p) => p.key === field.name);
      const curItems =
        curProp?.value.kind === "typed_array" || curProp?.value.kind === "array"
          ? [...curProp.value.items]
          : [];
      if (fromIdx >= curItems.length || toIdx >= curItems.length) return;
      const [moved] = curItems.splice(fromIdx, 1);
      curItems.splice(toIdx, 0, moved);
      setArrayItems(draft, curItems);
    });
  };

  const drawerReorder = usePointerListReorder(items.length, handleReorder);

  const handleAddSub = (clsName: string) => {
    onMutateDoc((draft) => {
      const created = createSubResourceForClass(draft, clsName, index);
      const curProp = getTargetProps(draft)?.find((p) => p.key === field.name);
      const curItems =
        curProp?.value.kind === "typed_array" || curProp?.value.kind === "array"
          ? [...curProp.value.items]
          : [];
      curItems.push({ kind: "sub_resource", id: created.id });
      setArrayItems(draft, curItems);
    });
    setAddMenuOpen(false);
  };

  const handleAddExt = (resPath: string | null) => {
    if (!resPath) return;
    onMutateDoc((draft) => {
      const extId = ensureExtResource(
        draft,
        resPath,
        inferExtResourceType(resPath, "Resource"),
        index
      );
      const curProp = getTargetProps(draft)?.find((p) => p.key === field.name);
      const curItems =
        curProp?.value.kind === "typed_array" || curProp?.value.kind === "array"
          ? [...curProp.value.items]
          : [];
      curItems.push({ kind: "ext_resource", id: extId });
      setArrayItems(draft, curItems);
    });
  };

  const handleMove = (idx: number, delta: -1 | 1) => {
    const targetIdx = idx + delta;
    if (targetIdx < 0 || targetIdx >= items.length) return;
    handleReorder(idx, targetIdx);
  };

  const handleDuplicate = (idx: number) => {
    onMutateDoc((draft) => {
      const curProp = getTargetProps(draft)?.find((p) => p.key === field.name);
      const curItems =
        curProp?.value.kind === "typed_array" || curProp?.value.kind === "array"
          ? [...curProp.value.items]
          : [];
      const item = curItems[idx];
      if (!item) return;
      if (item.kind === "sub_resource") {
        const clonedId = duplicateSubResourceInDoc(draft, item.id, index);
        if (clonedId) {
          curItems.splice(idx + 1, 0, { kind: "sub_resource", id: clonedId });
        }
      } else {
        curItems.splice(idx + 1, 0, structuredClone(item));
      }
      setArrayItems(draft, curItems);
    });
  };

  const handleDelete = (idx: number) => {
    onMutateDoc((draft) => {
      const curProp = getTargetProps(draft)?.find((p) => p.key === field.name);
      const curItems =
        curProp?.value.kind === "typed_array" || curProp?.value.kind === "array"
          ? curProp.value.items.filter((_, i) => i !== idx)
          : [];
      setArrayItems(draft, curItems);
    });
  };

  return (
    <div className="flex flex-col gap-2.5">
      {items.map((item, idx) => {
        const isCollapsed = !!collapsedCards[idx];
        const isDragging = drawerReorder.draggingIdx === idx;
        const isDropAbove =
          drawerReorder.draggingIdx !== null &&
          drawerReorder.overIdx === idx &&
          drawerReorder.draggingIdx > idx;
        const isDropBelow =
          drawerReorder.draggingIdx !== null &&
          drawerReorder.overIdx === idx &&
          drawerReorder.draggingIdx < idx;

        if (item.kind === "sub_resource") {
          const sub = doc.subResources.find((s) => s.id === item.id);
          const info = sub
            ? summarizeSubResource(doc, sub, index)
            : { className: "Missing", summary: item.id };

          return (
            <div
              key={`${item.id}_${idx}`}
              ref={drawerReorder.setItemRef(idx)}
              className={`rounded-md border border-[#32323a] bg-[#212126] overflow-hidden transition-opacity ${
                isDragging ? "opacity-50" : ""
              } ${
                isDropAbove
                  ? "ring-t-2 shadow-[0_-2px_0_#5c85d6]"
                  : isDropBelow
                  ? "shadow-[0_2px_0_#5c85d6]"
                  : ""
              }`}
            >
              <div className="px-2 py-1.5 bg-[#26262c] border-b border-[#303036] flex items-center gap-1.5">
                {items.length > 1 && (
                  <span
                    onPointerDown={(e) => drawerReorder.startDrag(idx, e)}
                    data-tooltip={t("common.dragToReorder")}
                    className="text-[#63636e] hover:text-[#b4b4be] cursor-grab active:cursor-grabbing shrink-0 touch-none"
                  >
                    <GripVertical className="w-3.5 h-3.5" />
                  </span>
                )}
                <button
                  type="button"
                  onClick={() =>
                    setCollapsedCards((p) => ({ ...p, [idx]: !p[idx] }))
                  }
                  className="text-[#8a8a96] hover:text-[#e4e4e7]"
                >
                  {isCollapsed ? (
                    <ChevronRight className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                </button>
                <span className="text-[10px] font-mono tabular-nums px-1.5 py-0.2 rounded bg-[#1b1b20] text-[#8a8a96]">
                  #{idx + 1}
                </span>
                <span className="text-xs font-medium text-[#e4e4e7] truncate">
                  {info.className}
                </span>
                {info.summary && (
                  <span className="text-[11px] text-[#8a8a96] truncate flex-1">
                    · {info.summary}
                  </span>
                )}
                <div className="flex items-center gap-0.5 ml-auto shrink-0">
                  <button
                    type="button"
                    data-tooltip={t("drawer.moveUp")}
                    disabled={idx === 0}
                    onClick={() => handleMove(idx, -1)}
                    className="p-1 rounded text-[#8a8a96] hover:text-[#e4e4e7] hover:bg-[#32323a] disabled:opacity-30"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    data-tooltip={t("drawer.moveDown")}
                    disabled={idx === items.length - 1}
                    onClick={() => handleMove(idx, 1)}
                    className="p-1 rounded text-[#8a8a96] hover:text-[#e4e4e7] hover:bg-[#32323a] disabled:opacity-30"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    data-tooltip={t("drawer.duplicateItem")}
                    onClick={() => handleDuplicate(idx)}
                    className="p-1 rounded text-[#8a8a96] hover:text-[#e4e4e7] hover:bg-[#32323a]"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    data-tooltip={t("drawer.deleteItem")}
                    onClick={() => handleDelete(idx)}
                    className="p-1 rounded text-[#8a8a96] hover:text-[#e58585] hover:bg-[#32323a]"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {!isCollapsed && sub && (
                <div className="p-3">
                  <SubResourceCardEditor
                    projectRoot={projectRoot}
                    sub={sub}
                    doc={doc}
                    index={index}
                    fieldAliases={fieldAliases}
                    aliasDisplayMode={aliasDisplayMode}
                    depth={depth}
                    onMutateDoc={onMutateDoc}
                  />
                </div>
              )}
            </div>
          );
        }

        if (item.kind === "ext_resource") {
          const ext = doc.extResources.find((e) => e.id === item.id);
          return (
            <div
              key={`ext_${item.id}_${idx}`}
              ref={drawerReorder.setItemRef(idx)}
              className={`rounded-md border border-[#32323a] bg-[#212126] px-2.5 py-2 flex items-center gap-2 ${
                isDragging ? "opacity-50" : ""
              } ${
                isDropAbove
                  ? "shadow-[0_-2px_0_#5c85d6]"
                  : isDropBelow
                  ? "shadow-[0_2px_0_#5c85d6]"
                  : ""
              }`}
            >
              {items.length > 1 && (
                <span
                  onPointerDown={(e) => drawerReorder.startDrag(idx, e)}
                  data-tooltip={t("common.dragToReorder")}
                  className="text-[#63636e] hover:text-[#b4b4be] cursor-grab active:cursor-grabbing shrink-0 touch-none"
                >
                  <GripVertical className="w-3.5 h-3.5" />
                </span>
              )}
              <span className="text-[10px] font-mono tabular-nums px-1.5 py-0.2 rounded bg-[#1b1b20] text-[#8a8a96]">
                #{idx + 1}
              </span>
              <div className="flex-1 min-w-0">
                <ExtResourcePicker
                  projectRoot={projectRoot}
                  currentPath={ext?.path ?? ""}
                  resourceType={field.resourceType}
                  index={index}
                  compact={false}
                  onSelect={(resPath) => {
                    if (!resPath) {
                      handleDelete(idx);
                      return;
                    }
                    onMutateDoc((draft) => {
                      const newExtId = ensureExtResource(
                        draft,
                        resPath,
                        inferExtResourceType(resPath, "Resource"),
                        index
                      );
                      const curProp = getTargetProps(draft)?.find(
                        (p) => p.key === field.name
                      );
                      const curItems =
                        curProp?.value.kind === "typed_array" ||
                        curProp?.value.kind === "array"
                          ? [...curProp.value.items]
                          : [];
                      curItems[idx] = { kind: "ext_resource", id: newExtId };
                      setArrayItems(draft, curItems);
                    });
                  }}
                />
              </div>
              <button
                type="button"
                onClick={() => handleDelete(idx)}
                className="p-1 text-[#8a8a96] hover:text-[#e58585]"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        }

        return null;
      })}

      {/* Add polymorphic SubResource or External .tres */}
      <div className="relative flex flex-col gap-2 pt-1">
        {choices.length <= 1 ? (
          <button
            type="button"
            onClick={() =>
              handleAddSub(choices[0] ?? field.resourceType ?? "Resource")
            }
            className="w-full h-8 rounded-md bg-[#2a2a2f] border border-[#3a3a44] text-[#e4e4e7] hover:bg-[#32323a] text-xs font-medium flex items-center justify-center gap-1.5 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            {t("drawer.addClass", {
              className: choices[0] ?? field.resourceType ?? "Resource",
            })}
          </button>
        ) : (
          <div className="flex flex-col gap-1.5">
            <button
              type="button"
              onClick={() => {
                setAddMenuOpen((v) => !v);
                setClassFilter("");
              }}
              className="w-full h-8 rounded-md bg-[#2a2a2f] border border-[#3a3a44] text-[#e4e4e7] hover:bg-[#32323a] text-xs font-medium flex items-center justify-center gap-1.5 transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              {t("drawer.addSubResource")}
            </button>
            {addMenuOpen && (
              <div className="rounded-md border border-[#383842] bg-[#1a1a1e] p-1.5 flex flex-col gap-1">
                {choices.length > 6 && (
                  <div className="flex items-center gap-1.5 bg-[#242428] border border-[#34343c] rounded px-2 h-7 mb-0.5">
                    <Search className="w-3 h-3 text-[#71717a] shrink-0" />
                    <input
                      autoFocus
                      value={classFilter}
                      onChange={(e) => setClassFilter(e.target.value)}
                      placeholder={t("drawer.searchClassName")}
                      className="w-full bg-transparent text-xs text-[#e4e4e7] placeholder-[#71717a] text-left"
                    />
                  </div>
                )}
                <div className="flex flex-col gap-0.5 max-h-56 overflow-y-auto">
                  {filteredChoices.length === 0 ? (
                    <div className="px-2.5 py-2 text-xs text-[#71717a] text-center">
                      {t("drawer.noMatchingClass")}
                    </div>
                  ) : (
                    filteredChoices.map((clsName) => {
                      const isBase = clsName === field.resourceType;
                      return (
                        <button
                          key={clsName}
                          type="button"
                          onClick={() => handleAddSub(clsName)}
                          className="w-full px-2.5 py-1.5 rounded text-left text-xs hover:bg-[#2a2a31] text-[#d4d4d8] flex items-center justify-between"
                        >
                          <span className="font-medium font-mono truncate">
                            {clsName}
                          </span>
                          {field.resourceType !== "Resource" && (
                            <span className="text-[10px] text-[#71717a] shrink-0 ml-2">
                              {isBase ? t("drawer.baseClass") : t("drawer.subClass")}
                            </span>
                          )}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {field.resourceType &&
          Object.values(index.tresScriptClasses).includes(field.resourceType) && (
            <div className="pt-1.5 border-t border-[#303036]">
              <ExtResourcePicker
                projectRoot={projectRoot}
                currentPath=""
                resourceType={field.resourceType}
                index={index}
                compact={false}
                placeholder={t("drawer.addExternalPlaceholder", {
                  type: field.resourceType,
                })}
                onSelect={handleAddExt}
              />
            </div>
          )}
      </div>
    </div>
  );
};

const SubResourceFieldBody: React.FC<SubResourceFieldBodyProps> = (props) => {
  if (props.field.kind === "dictionary") {
    return <DictFieldDrawerBody {...props} />;
  }
  if (props.field.kind === "sub_resource") {
    return <SingleSubResourceDrawerBody {...props} />;
  }
  return <ArraySubResourceDrawerBody {...props} />;
};

interface SingleDictEntryDrawerBodyProps {
  projectRoot: string | null;
  parentDictField: GdFieldDef;
  entryIndex: number;
  doc: TresDocument;
  index: GdProjectIndex;
  fieldAliases: Record<string, Record<string, string>>;
  aliasDisplayMode: AliasDisplayMode;
  onMutateDoc: (mutator: (draft: TresDocument) => void) => void;
}

const SingleDictEntryDrawerBody: React.FC<SingleDictEntryDrawerBodyProps> = ({
  projectRoot,
  parentDictField,
  entryIndex,
  doc,
  index,
  fieldAliases,
  aliasDisplayMode,
  onMutateDoc,
}) => {
  const { t } = useI18n();
  const entries = getEffectiveDictEntries(doc, parentDictField);
  const entry = entries[entryIndex];
  if (!entry) {
    return (
      <div className="rounded-md border border-[#303036] bg-[#1a1a1e] py-5 text-center text-xs text-[#71717a]">
        {t("drawer.dictEntryMissing")}
      </div>
    );
  }

  const valueField = createDictValueFieldDef(
    parentDictField,
    `${parentDictField.name}[#${entryIndex + 1}]`
  );

  // Case 1: Dictionary[K, SubResource] — direct single SubResource editor
  if (parentDictField.valueKind === "sub_resource") {
    const valSubChoices = getSubResourceClassChoices(
      parentDictField.valueResourceType,
      index
    );
    const entryVal = entry.value;
    const sub =
      entryVal.kind === "sub_resource"
        ? doc.subResources.find((s) => s.id === entryVal.id)
        : undefined;
    const ext =
      entryVal.kind === "ext_resource"
        ? doc.extResources.find((e) => e.id === entryVal.id)
        : undefined;

    if (sub) {
      return (
        <div className="rounded-md border border-[#32323a] bg-[#212126] overflow-hidden">
          <div className="px-3 py-2 bg-[#26262c] border-b border-[#32323a] flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-xs font-medium text-[#e4e4e7] truncate">
                {summarizeSubResource(doc, sub, index).className}
              </span>
              <span className="text-[10px] font-mono text-[#71717a] truncate">
                {sub.id}
              </span>
            </div>
            <button
              type="button"
              data-tooltip={t("drawer.clearToNull")}
              onClick={() =>
                onMutateDoc((draft) => {
                  updateFlattenedDictEntryValue(
                    draft,
                    parentDictField,
                    entryIndex,
                    { kind: "null" },
                    index
                  );
                })
              }
              className="p-1 text-[#8a8a96] hover:text-[#e58585] rounded hover:bg-[#303038] shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="p-3">
            <SubResourceCardEditor
              projectRoot={projectRoot}
              sub={sub}
              doc={doc}
              index={index}
              fieldAliases={fieldAliases}
              aliasDisplayMode={aliasDisplayMode}
              depth={0}
              onMutateDoc={onMutateDoc}
            />
          </div>
        </div>
      );
    }

    if (ext) {
      return (
        <div className="rounded-md border border-[#32323a] bg-[#212126] p-3 flex flex-col gap-2">
          <div className="text-xs text-[#a1a1aa] font-medium flex items-center gap-1.5">
            <FileCode2 className="w-3.5 h-3.5" />
            {t("drawer.extResourceHeading")}
          </div>
          <ExtResourcePicker
            projectRoot={projectRoot}
            currentPath={ext.path}
            resourceType={parentDictField.valueResourceType}
            index={index}
            compact={false}
            onSelect={(resPath) =>
              onMutateDoc((draft) => {
                if (!resPath) {
                  updateFlattenedDictEntryValue(
                    draft,
                    parentDictField,
                    entryIndex,
                    { kind: "null" },
                    index
                  );
                  return;
                }
                const extId = ensureExtResource(
                  draft,
                  resPath,
                  inferExtResourceType(resPath, "Resource"),
                  index
                );
                updateFlattenedDictEntryValue(
                  draft,
                  parentDictField,
                  entryIndex,
                  { kind: "ext_resource", id: extId },
                  index
                );
              })
            }
          />
        </div>
      );
    }

    return (
      <div className="rounded-md border border-[#303036] bg-[#1a1a1e] p-3 flex flex-col gap-2.5">
        <div className="flex flex-wrap gap-1.5 max-h-48 overflow-y-auto">
          {valSubChoices.map((clsName) => (
            <button
              key={clsName}
              type="button"
              onClick={() =>
                onMutateDoc((draft) => {
                  const created = createSubResourceForClass(
                    draft,
                    clsName,
                    index
                  );
                  updateFlattenedDictEntryValue(
                    draft,
                    parentDictField,
                    entryIndex,
                    { kind: "sub_resource", id: created.id },
                    index
                  );
                })
              }
              className="px-2.5 py-1 rounded bg-[#2a2a2f] border border-[#3a3a44] text-[#e4e4e7] hover:bg-[#32323a] text-xs flex items-center gap-1"
            >
              <Plus className="w-3 h-3" />
              {clsName}
            </button>
          ))}
        </div>
        <div className="w-full pt-2 border-t border-[#303036]">
          <ExtResourcePicker
            projectRoot={projectRoot}
            currentPath=""
            resourceType={parentDictField.valueResourceType}
            index={index}
            compact={false}
            placeholder={t("drawer.extTresPlaceholder")}
            onSelect={(resPath) => {
              if (!resPath) return;
              onMutateDoc((draft) => {
                const extId = ensureExtResource(
                  draft,
                  resPath,
                  inferExtResourceType(resPath, "Resource"),
                  index
                );
                updateFlattenedDictEntryValue(
                  draft,
                  parentDictField,
                  entryIndex,
                  { kind: "ext_resource", id: extId },
                  index
                );
              });
            }}
          />
        </div>
      </div>
    );
  }

  // Case 2: Dictionary[K, Array[SubResource]] ONLY — reuse SubResourceFieldBody list editor
  if (
    parentDictField.valueKind === "array" &&
    parentDictField.valueElementKind === "sub_resource"
  ) {
    const virtualPropKey = "__dict_entry_array__";
    const virtualArrayField: GdFieldDef = {
      ...valueField,
      name: virtualPropKey,
    };
    const virtualOwnerProps: TresProperty[] = [
      { key: virtualPropKey, value: entry.value },
    ];
    return (
      <SubResourceFieldBody
        projectRoot={projectRoot}
        field={virtualArrayField}
        ownerProps={virtualOwnerProps}
        doc={doc}
        index={index}
        fieldAliases={fieldAliases}
        aliasDisplayMode={aliasDisplayMode}
        depth={0}
        onMutateDoc={(innerMutator) => {
          onMutateDoc((draft) => {
            const curEntries = getEffectiveDictEntries(draft, parentDictField);
            const curEntry = curEntries[entryIndex];
            if (!curEntry) return;
            // Temporarily mount entry value on draft.resource.properties under synthetic key
            const prevPropCount = draft.resource.properties.length;
            draft.resource.properties.push({
              key: virtualPropKey,
              value: structuredClone(curEntry.value),
            });
            try {
              innerMutator(draft);
              const updatedProp = draft.resource.properties.find(
                (p) => p.key === virtualPropKey
              );
              draft.resource.properties = draft.resource.properties.filter(
                (p) => p.key !== virtualPropKey
              );
              if (updatedProp) {
                updateFlattenedDictEntryValue(
                  draft,
                  parentDictField,
                  entryIndex,
                  updatedProp.value,
                  index
                );
              }
            } catch (err) {
              if (draft.resource.properties.length > prevPropCount) {
                draft.resource.properties = draft.resource.properties.filter(
                  (p) => p.key !== virtualPropKey
                );
              }
              throw err;
            }
          });
        }}
      />
    );
  }

  // Case 3: Simple nested arrays (e.g. Dictionary[String, Array[int]]) or any other value kind -> CellEditor
  return (
    <div className="rounded-md border border-[#32323a] bg-[#212126] p-3">
      <CellEditor
        projectRoot={projectRoot}
        field={valueField}
        value={entry.value}
        doc={doc}
        index={index}
        compact={false}
        onChange={(updater) =>
          onMutateDoc((draft) => {
            const nextVal =
              typeof updater === "function" ? updater(draft) : updater;
            updateFlattenedDictEntryValue(
              draft,
              parentDictField,
              entryIndex,
              nextVal,
              index
            );
          })
        }
      />
    </div>
  );
};

export const SubResourceDrawer: React.FC<SubResourceDrawerProps> = ({
  projectRoot,
  context,
  index,
  sheetDocs,
  sheets,
  rowsBySheet,
  externalTresCache,
  onNavigateToExternalResource,
  fieldAliases,
  aliasDisplayMode,
  width,
  pinned,
  onResizeWidth,
  onTogglePin,
  onUpdateDoc,
  onClose,
}) => {
  const { t } = useI18n();
  const resourceJump = useMemo<ResourceJumpController | null>(() => {
    if (!sheets || !rowsBySheet || !onNavigateToExternalResource) {
      return null;
    }
    return {
      resolveSheet: (resPath: string) =>
        resolveJumpableTresSheet(
          resPath,
          sheets,
          rowsBySheet,
          index,
          externalTresCache
        ),
      onJump: onNavigateToExternalResource,
    };
  }, [
    sheets,
    rowsBySheet,
    index,
    externalTresCache,
    onNavigateToExternalResource,
  ]);
  const handleStartResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = width;
    const onMove = (me: MouseEvent) => {
      const next = Math.max(
        320,
        Math.min(640, startWidth + (startX - me.clientX))
      );
      onResizeWidth(next);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const handleMutate = (mutator: (draft: TresDocument) => void) => {
    if (!context) return;
    const draft = cloneTresDocument(context.doc);
    mutator(draft);
    onUpdateDoc(draft, context.field.name);
  };

  const drawerDictKeySuggestions = useMemo(() => {
    if (!context || !sheetDocs || context.field.kind !== "dictionary") {
      return undefined;
    }
    if (
      context.field.keyKind !== "String" &&
      context.field.keyKind !== "StringName"
    ) {
      return undefined;
    }
    return collectSheetStringDictKeys(sheetDocs, context.field);
  }, [context, sheetDocs]);

  const singleDictEntryInfo =
    context &&
    context.field.kind === "dictionary" &&
    context.dictEntryIndex !== undefined
      ? (() => {
          const entries = getEffectiveDictEntries(context.doc, context.field);
          const entry = entries[context.dictEntryIndex];
          if (!entry) return null;
          const keyOpts = getDictKeyEnumOptions(context.field, index);
          const keyText = formatDictAtomChip(
            entry.key,
            context.field.keyKind,
            keyOpts,
            context.doc,
            index,
            { shortSubResourceOnly: true }
          );
          return {
            entryIndex: context.dictEntryIndex,
            keyText,
          };
        })()
      : null;

  return (
    <aside
      style={{
        width,
        minWidth: "min(320px, 45vw)",
        maxWidth: "min(640px, 55vw)",
      }}
      className="relative h-full border-l border-[#303036] bg-[#1e1e21] flex flex-col shrink-0 overflow-hidden"
      onClick={(e) => e.stopPropagation()}
    >
      {/* Left Drag Splitter Handle */}
      <div
        onMouseDown={handleStartResize}
        className="absolute top-0 left-0 w-1.5 h-full cursor-col-resize hover:bg-[#5c85d6]/50 transition-colors z-20"
      />

      {/* Drawer Header */}
      <div className="px-4 py-2.5 border-b border-[#303036] bg-[#222226] flex items-center justify-between gap-2 shrink-0 min-h-[44px]">
        <div className="min-w-0 flex-1">
          {context && (
            <>
              <div className="flex items-center gap-2 min-w-0">
                <Layers className="w-3.5 h-3.5 text-[#a1a1aa] shrink-0" />
                <h3 className="text-xs font-semibold text-[#e4e4e7] font-mono truncate">
                  {singleDictEntryInfo
                    ? `${context.field.name} › ${singleDictEntryInfo.keyText}`
                    : context.field.name}
                </h3>
                <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-[#2c2c33] text-[#a1a1aa] border border-[#383840] shrink-0">
                  {singleDictEntryInfo
                    ? context.field.valueRawType ?? context.field.rawType
                    : context.field.rawType}
                </span>
              </div>
              <div className="text-[11px] text-[#71717a] truncate mt-0.5">
                {singleDictEntryInfo
                  ? `${context.fileName} · #${singleDictEntryInfo.entryIndex + 1}`
                  : context.fileName}
              </div>
            </>
          )}
        </div>

        {/* Pin & Close Controls */}
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={onTogglePin}
            data-tooltip={pinned ? t("drawer.unpin") : t("drawer.pin")}
            className={`p-1.5 rounded transition-colors ${
              pinned
                ? "bg-[#2c3140] text-[#7ea1e8]"
                : "text-[#8a8a96] hover:text-[#e4e4e7] hover:bg-[#2d2d34]"
            }`}
          >
            {pinned ? (
              <Pin className="w-3.5 h-3.5" />
            ) : (
              <PinOff className="w-3.5 h-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={onClose}
            data-tooltip={t("common.close")}
            className="p-1.5 rounded text-[#8a8a96] hover:text-[#e4e4e7] hover:bg-[#2d2d34] transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Drawer Body — completely clean blank when unselected */}
      <ResourceJumpContext.Provider value={resourceJump}>
        <div className="flex-1 overflow-y-auto p-3.5">
          {context &&
            (() => {
              const bodyKey = `${context.rowResPath ?? context.fileName}::${context.field.name}::${context.dictEntryIndex ?? ""}`;
              return singleDictEntryInfo ? (
                <SingleDictEntryDrawerBody
                  key={bodyKey}
                  projectRoot={projectRoot}
                  parentDictField={context.field}
                  entryIndex={singleDictEntryInfo.entryIndex}
                  doc={context.doc}
                  index={index}
                  fieldAliases={fieldAliases}
                  aliasDisplayMode={aliasDisplayMode}
                  onMutateDoc={handleMutate}
                />
              ) : (
                <SubResourceFieldBody
                  key={bodyKey}
                  projectRoot={projectRoot}
                  field={context.field}
                  ownerProps={context.doc.resource.properties}
                  doc={context.doc}
                  index={index}
                  dictKeySuggestions={drawerDictKeySuggestions}
                  fieldAliases={fieldAliases}
                  aliasDisplayMode={aliasDisplayMode}
                  depth={0}
                  onMutateDoc={handleMutate}
                />
              );
            })()}
        </div>
      </ResourceJumpContext.Provider>
    </aside>
  );
};
