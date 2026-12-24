import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, Languages, Plus, X } from "lucide-react";
import { LocalizationEntry } from "../godot/localizationCsv";
import { LoadedLocalizationCsv } from "../types/workspace";
import {
  CellUpdateHistoryOptions,
  CoalescedEditFinishMode,
} from "../utils/editHistory";
import { computeAnchoredPopoverLayout } from "../utils/pickerLayout";
import { useI18n } from "../i18n";

export interface LocalizationPopoverAnchorRect {
  top: number;
  bottom: number;
  left: number;
  width: number;
}

export interface LocalizationPopoverTarget {
  rawKey: string;
  isMultiline: boolean;
  anchorRect: LocalizationPopoverAnchorRect;
}

interface LocalizationPopoverProps {
  target: LocalizationPopoverTarget;
  activeLocale: string | null;
  entry: LocalizationEntry | null;
  dirtyLocales: readonly string[];
  csvList: readonly LoadedLocalizationCsv[];
  defaultTargetCsvResPath?: string | null;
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
  onAppendRow: (
    csvResPath: string,
    key: string,
    translations: Record<string, string>
  ) => void;
  onClose: () => void;
  onNotify?: (msg: string) => void;
}

export const LocalizationPopover: React.FC<LocalizationPopoverProps> = ({
  target,
  activeLocale,
  entry,
  dirtyLocales,
  csvList,
  defaultTargetCsvResPath,
  onUpdateTranslation,
  onFinishTranslationEdit,
  onAppendRow,
  onClose,
  onNotify,
}) => {
  const { t } = useI18n();
  const popRef = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);

  // Target CSV selection when adding an unmatched key
  const initialTargetCsv = useMemo(() => {
    if (
      defaultTargetCsvResPath &&
      csvList.some((c) => c.resPath === defaultTargetCsvResPath)
    ) {
      return defaultTargetCsvResPath;
    }
    return csvList[0]?.resPath ?? "";
  }, [csvList, defaultTargetCsvResPath]);

  const [selectedCsvPath, setSelectedCsvPath] = useState<string>(initialTargetCsv);
  const [newDrafts, setNewDrafts] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!csvList.some((c) => c.resPath === selectedCsvPath)) {
      setSelectedCsvPath(csvList[0]?.resPath ?? "");
    }
  }, [csvList, selectedCsvPath]);

  // Active coalesced edit session per focused locale input (prevents merging across focus sessions)
  const sessionSeqRef = useRef(0);
  const activeSessionRef = useRef<{
    mergeKey: string;
    locale: string;
    initialValue: string;
  } | null>(null);
  const entryRef = useRef(entry);
  entryRef.current = entry;
  const onFinishRef = useRef(onFinishTranslationEdit);
  onFinishRef.current = onFinishTranslationEdit;

  const finalizeActiveSession = () => {
    const sess = activeSessionRef.current;
    if (!sess) return;
    activeSessionRef.current = null;
    const latestVal = entryRef.current?.locales[sess.locale] ?? "";
    const mode: CoalescedEditFinishMode =
      latestVal === sess.initialValue ? "discard_noop" : "seal";
    onFinishRef.current(sess.mergeKey, mode);
  };

  // Ensure any active edit session is finalized on unmount
  useEffect(() => {
    return () => {
      finalizeActiveSession();
    };
  }, []);

  const [pos, setPos] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    maxHeight: number;
  }>({ top: 64, left: 64, maxHeight: 420 });

  const popWidth = 400;

  useLayoutEffect(() => {
    const updateLayout = () => {
      const viewportW =
        document.documentElement.clientWidth || window.innerWidth;
      const viewportH =
        document.documentElement.clientHeight || window.innerHeight;
      const rowCount = entry
        ? entry.csvLocales.length
        : csvList.find((c) => c.resPath === selectedCsvPath)?.doc.localeColumns
            .length ?? 2;
      const preferredH = Math.min(440, 120 + rowCount * (target.isMultiline ? 76 : 42));
      const layout = computeAnchoredPopoverLayout(
        target.anchorRect,
        viewportW,
        viewportH,
        {
          width: popWidth,
          preferredHeight: preferredH,
          maxHeight: 460,
          minHeight: 160,
          viewportMargin: 10,
          gap: 6,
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
  }, [target, entry, csvList, selectedCsvPath]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (popRef.current && !popRef.current.contains(e.target as Node)) {
        finalizeActiveSession();
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (e.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        finalizeActiveSession();
        onClose();
      }
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [onClose]);

  const handleCopyKey = async () => {
    try {
      await navigator.clipboard.writeText(target.rawKey);
      setCopied(true);
      onNotify?.(t("loc.copiedKey", { key: target.rawKey }));
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      onNotify?.(t("loc.copyKeyFailed"));
    }
  };

  const dirtyLocaleSet = useMemo(() => new Set(dirtyLocales), [dirtyLocales]);

  const selectedCsvObj = useMemo(
    () => csvList.find((c) => c.resPath === selectedCsvPath) ?? csvList[0],
    [csvList, selectedCsvPath]
  );

  const handleSubmitNewRow = () => {
    if (!selectedCsvObj) return;
    const trimmedKey = target.rawKey;
    if (!trimmedKey.trim()) return;
    const translations: Record<string, string> = {};
    for (const col of selectedCsvObj.doc.localeColumns) {
      translations[col.locale] = newDrafts[col.locale] ?? "";
    }
    onAppendRow(selectedCsvObj.resPath, trimmedKey, translations);
    onClose();
  };

  return createPortal(
    <div
      ref={popRef}
      role="dialog"
      aria-label={t("loc.dialogLabel")}
      data-popover-open="true"
      style={{
        top: pos.top,
        bottom: pos.bottom,
        left: pos.left,
        width: popWidth,
        maxHeight: pos.maxHeight,
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      className="fixed z-[65] rounded-md border border-[#3a3a44] bg-[#1e1e22] shadow-2xl shadow-black/75 flex flex-col overflow-hidden select-none"
    >
      {/* Header */}
      <div className="px-3 py-2 border-b border-[#303036] bg-[#232328] flex items-start justify-between gap-2 shrink-0">
        <div className="min-w-0 flex-1 flex flex-col gap-0.5">
          <div className="flex items-center gap-1.5 min-w-0">
            <Languages className="w-3.5 h-3.5 text-[#7ea1e8] shrink-0" />
            <span
              className="font-mono text-xs font-medium text-[#f4f4f5] truncate select-text"
              data-tooltip={target.rawKey}
            >
              {target.rawKey}
            </span>
            <button
              type="button"
              onClick={handleCopyKey}
              data-tooltip={t("loc.copyRawKey")}
              aria-label={t("loc.copyRawKey")}
              className="p-0.5 rounded text-[#8a8a96] hover:text-[#f4f4f5] hover:bg-[#32323a] shrink-0 transition-colors"
            >
              {copied ? (
                <Check className="w-3 h-3 text-[#6ba587]" />
              ) : (
                <Copy className="w-3 h-3" />
              )}
            </button>
            {!entry && (
              <span className="px-1.5 py-[1px] rounded bg-[#2c2720] border border-[#5a4a2e] text-[10px] text-[#d9b372] shrink-0 whitespace-nowrap">
                {t("loc.notAdded")}
              </span>
            )}
          </div>
          <div className="text-[10.5px] font-mono text-[#71717a] truncate pl-5">
            {entry
              ? entry.csvResPath.replace(/^res:\/\//, "")
              : t("loc.notAddedHint")}
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            finalizeActiveSession();
            onClose();
          }}
          aria-label={t("common.close")}
          className="p-1 rounded text-[#8a8a96] hover:text-[#e4e4e7] hover:bg-[#32323a] shrink-0 transition-colors"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Body */}
      {entry ? (
        <div className="flex-1 min-h-0 overflow-y-auto p-3 flex flex-col gap-2 ts-thin-scrollbar">
          {entry.csvLocales.map((loc) => {
            const val = entry.locales[loc] ?? "";
            const isActive = loc === activeLocale;
            const isLocDirty = dirtyLocaleSet.has(loc);
            const useTextarea = target.isMultiline || /[\r\n]/.test(val);

            const handleFocus = () => {
              if (activeSessionRef.current?.locale === loc) return;
              finalizeActiveSession();
              activeSessionRef.current = {
                mergeKey: `loc-pop:${entry.csvResPath}:${entry.rowIndex}:${loc}:${++sessionSeqRef.current}`,
                locale: loc,
                initialValue: val,
              };
            };

            const handleChange = (nextVal: string) => {
              if (!activeSessionRef.current || activeSessionRef.current.locale !== loc) {
                finalizeActiveSession();
                activeSessionRef.current = {
                  mergeKey: `loc-pop:${entry.csvResPath}:${entry.rowIndex}:${loc}:${++sessionSeqRef.current}`,
                  locale: loc,
                  initialValue: val,
                };
              }
              onUpdateTranslation(
                entry.csvResPath,
                entry.rowIndex,
                loc,
                nextVal,
                { historyMergeKey: activeSessionRef.current.mergeKey }
              );
            };

            const handleBlur = () => {
              if (activeSessionRef.current?.locale === loc) {
                finalizeActiveSession();
              }
            };

            return (
              <div key={loc} className="flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`font-mono text-[11px] px-1.5 py-[1px] rounded ${
                        isActive
                          ? "bg-[#2a3347] text-[#a5c4ff] border border-[#5c85d6]/50 font-medium"
                          : "bg-[#26262d] text-[#a1a1aa] border border-[#32323c]"
                      }`}
                    >
                      {loc}
                    </span>
                    {isLocDirty && (
                      <span
                        data-tooltip={t("loc.unsavedChanges")}
                        className="w-1.5 h-1.5 rounded-full bg-[#d99b43]"
                      />
                    )}
                  </div>
                  {!val && (
                    <span className="text-[10px] text-[#63636e] italic">
                      {t("loc.untranslated")}
                    </span>
                  )}
                </div>
                {useTextarea ? (
                  <textarea
                    value={val}
                    rows={Math.min(5, Math.max(2, val.split(/\r?\n/).length))}
                    autoFocus={isActive}
                    placeholder={t("loc.enterTranslationPlaceholder", { locale: loc })}
                    onFocus={handleFocus}
                    onBlur={handleBlur}
                    onChange={(e) => handleChange(e.target.value)}
                    className="w-full rounded bg-[#27272d] border border-[#383842] focus:border-[#5c85d6] px-2 py-1.5 text-xs text-[#e4e4e7] placeholder-[#63636e] leading-relaxed resize-y outline-none ts-thin-scrollbar select-text"
                  />
                ) : (
                  <input
                    type="text"
                    value={val}
                    autoFocus={isActive}
                    placeholder={t("loc.enterTranslationPlaceholder", { locale: loc })}
                    onFocus={handleFocus}
                    onBlur={handleBlur}
                    onChange={(e) => handleChange(e.target.value)}
                    className="w-full h-7 rounded bg-[#27272d] border border-[#383842] focus:border-[#5c85d6] px-2 text-xs text-[#e4e4e7] placeholder-[#63636e] outline-none select-text"
                  />
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <>
          <div className="flex-1 min-h-0 overflow-y-auto p-3 flex flex-col gap-2.5 ts-thin-scrollbar">
            {/* Target CSV picker */}
            <div className="flex flex-col gap-1">
              <span className="text-[11px] text-[#a1a1aa]">{t("loc.targetCsv")}</span>
              {csvList.length > 1 ? (
                <select
                  value={selectedCsvObj?.resPath ?? ""}
                  onChange={(e) => setSelectedCsvPath(e.target.value)}
                  className="w-full h-7 rounded bg-[#27272d] border border-[#383842] focus:border-[#5c85d6] px-2 text-xs font-mono text-[#e4e4e7] outline-none cursor-pointer"
                >
                  {csvList.map((c) => (
                    <option
                      key={c.resPath}
                      value={c.resPath}
                      className="bg-[#242428] text-[#e4e4e7]"
                    >
                      {c.resPath.replace(/^res:\/\//, "")}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="h-7 px-2 rounded bg-[#24242a] border border-[#303038] flex items-center text-xs font-mono text-[#c4c4cc] truncate">
                  {selectedCsvObj?.resPath.replace(/^res:\/\//, "") ?? t("loc.noCsvAvailable")}
                </div>
              )}
            </div>

            {/* Initial translations for each locale in target CSV */}
            {selectedCsvObj && (
              <div className="flex flex-col gap-2 pt-0.5">
                {selectedCsvObj.doc.localeColumns.map((col, idx) => {
                  const val = newDrafts[col.locale] ?? "";
                  const isActive = col.locale === activeLocale;
                  const shouldAutoFocus =
                    isActive ||
                    (!selectedCsvObj.doc.localeColumns.some(
                      (c) => c.locale === activeLocale
                    ) &&
                      idx === 0);
                  return (
                    <div key={col.locale} className="flex flex-col gap-1">
                      <span
                        className={`self-start font-mono text-[11px] px-1.5 py-[1px] rounded ${
                          isActive
                            ? "bg-[#2a3347] text-[#a5c4ff] border border-[#5c85d6]/50 font-medium"
                            : "bg-[#26262d] text-[#a1a1aa] border border-[#32323c]"
                        }`}
                      >
                        {col.locale}
                      </span>
                      {target.isMultiline ? (
                        <textarea
                          value={val}
                          rows={2}
                          autoFocus={shouldAutoFocus}
                          placeholder={t("loc.enterInitialTranslationPlaceholder", {
                            locale: col.locale,
                          })}
                          onChange={(e) =>
                            setNewDrafts((prev) => ({
                              ...prev,
                              [col.locale]: e.target.value,
                            }))
                          }
                          className="w-full rounded bg-[#27272d] border border-[#383842] focus:border-[#5c85d6] px-2 py-1.5 text-xs text-[#e4e4e7] placeholder-[#63636e] leading-relaxed resize-y outline-none ts-thin-scrollbar select-text"
                        />
                      ) : (
                        <input
                          type="text"
                          value={val}
                          autoFocus={shouldAutoFocus}
                          placeholder={t("loc.enterInitialTranslationPlaceholder", {
                            locale: col.locale,
                          })}
                          onChange={(e) =>
                            setNewDrafts((prev) => ({
                              ...prev,
                              [col.locale]: e.target.value,
                            }))
                          }
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                              e.preventDefault();
                              handleSubmitNewRow();
                            }
                          }}
                          className="w-full h-7 rounded bg-[#27272d] border border-[#383842] focus:border-[#5c85d6] px-2 text-xs text-[#e4e4e7] placeholder-[#63636e] outline-none select-text"
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="px-3 py-2 border-t border-[#303036] bg-[#232328] flex items-center justify-end gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="h-7 px-2.5 rounded bg-[#2a2a30] border border-[#383842] hover:bg-[#32323a] text-xs text-[#d4d4d8] transition-colors whitespace-nowrap"
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              disabled={!selectedCsvObj}
              onClick={handleSubmitNewRow}
              className="h-7 px-3 rounded bg-[#5c85d6] hover:bg-[#6b91dd] text-xs font-medium text-white flex items-center gap-1 disabled:opacity-40 transition-colors whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              {t("loc.addToCsv")}
            </button>
          </div>
        </>
      )}
    </div>,
    document.body
  );
};
