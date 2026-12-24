import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  ClipboardCopy,
  FilePlus2,
  FileText,
  Languages,
  Save,
  X,
} from "lucide-react";
import { computeLineDiff } from "../godot/diffUtils";
import { serializeLocalizationCsv } from "../godot/localizationCsv";
import { serializeTres } from "../godot/tresSerializer";
import { checkFileMtimes } from "../services/tauriApi";
import {
  ConflictEntry,
  LoadedLocalizationCsv,
  LoadedTresRow,
} from "../types/workspace";
import { useI18n } from "../i18n";

export interface BatchSaveFilePayload {
  kind: "tres" | "csv";
  resPath: string;
  absPath: string;
  content: string;
  expectedMtimeMs: number | null;
}

interface DiffSaveModalProps {
  dirtyRows: LoadedTresRow[];
  dirtyCsvs?: LoadedLocalizationCsv[];
  onClose: () => void;
  onConfirmSave: (
    files: BatchSaveFilePayload[],
    forceOverwrite: boolean
  ) => Promise<boolean | void>;
  onNotify: (msg: string) => void;
}

export const DiffSaveModal: React.FC<DiffSaveModalProps> = ({
  dirtyRows,
  dirtyCsvs = [],
  onClose,
  onConfirmSave,
  onNotify,
}) => {
  const { t } = useI18n();
  const [selectedPath, setSelectedPath] = useState<string>(
    dirtyRows[0]?.resPath ?? dirtyCsvs[0]?.resPath ?? ""
  );
  const [conflicts, setConflicts] = useState<ConflictEntry[]>([]);
  const [saving, setSaving] = useState(false);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  const fileDiffs = useMemo(() => {
    const tresItems = dirtyRows.map((row) => {
      const nextContent = serializeTres(row.doc);
      const lines = computeLineDiff(row.originalContent, nextContent);
      let added = 0;
      let removed = 0;
      for (const l of lines) {
        if (l.type === "add") added++;
        else if (l.type === "remove") removed++;
      }
      return {
        kind: "tres" as const,
        resPath: row.resPath,
        absPath: row.absPath,
        fileName: row.fileName,
        subtitle: row.relToDir,
        isNew: Boolean(row.isNew),
        expectedMtimeMs: row.isNew ? null : row.mtimeMs,
        nextContent,
        lines,
        added,
        removed,
      };
    });

    const csvItems = dirtyCsvs.map((csv) => {
      const nextContent = serializeLocalizationCsv(csv.doc);
      const lines = computeLineDiff(csv.originalContent, nextContent);
      let added = 0;
      let removed = 0;
      for (const l of lines) {
        if (l.type === "add") added++;
        else if (l.type === "remove") removed++;
      }
      return {
        kind: "csv" as const,
        resPath: csv.resPath,
        absPath: csv.absPath,
        fileName: csv.fileName,
        subtitle: csv.resPath.replace(/^res:\/\//, ""),
        isNew: false,
        expectedMtimeMs: csv.mtimeMs,
        nextContent,
        lines,
        added,
        removed,
      };
    });

    return [...tresItems, ...csvItems];
  }, [dirtyRows, dirtyCsvs]);

  useEffect(() => {
    const items: { absPath: string; expectedMtimeMs: number }[] = [];
    for (const r of dirtyRows) {
      if (!r.isNew && r.mtimeMs !== null) {
        items.push({ absPath: r.absPath, expectedMtimeMs: r.mtimeMs });
      }
    }
    for (const c of dirtyCsvs) {
      items.push({ absPath: c.absPath, expectedMtimeMs: c.mtimeMs });
    }
    if (items.length === 0) return;
    checkFileMtimes(items)
      .then((res) => setConflicts(res))
      .catch(() => {});
  }, [dirtyRows, dirtyCsvs]);

  const active =
    fileDiffs.find((d) => d.resPath === selectedPath) ?? fileDiffs[0];
  const conflictSet = new Set(conflicts.map((c) => c.absPath));

  const handleCopyText = async (
    resPath: string,
    kind: "tres" | "csv",
    text: string
  ) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedPath(resPath);
      onNotify(kind === "csv" ? t("modal.diff.copiedCsv") : t("modal.diff.copiedTres"));
      setTimeout(() => setCopiedPath(null), 1600);
    } catch {
      onNotify(t("modal.diff.copyFailed"));
    }
  };

  const handleSave = async (force: boolean) => {
    setSaving(true);
    try {
      await onConfirmSave(
        fileDiffs.map((d) => ({
          kind: d.kind,
          resPath: d.resPath,
          absPath: d.absPath,
          content: d.nextContent,
          expectedMtimeMs: d.expectedMtimeMs,
        })),
        force
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-5">
      <div className="w-full max-w-6xl h-[86vh] rounded-lg border border-[#3a3a42] bg-[#1e1e21] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3 border-b border-[#303036] bg-[#242428] flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#e4e4e7]">
            {t("modal.diff.title", { count: fileDiffs.length })}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded text-[#8a8a96] hover:text-[#e4e4e7] hover:bg-[#303038]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Conflict Warning */}
        {conflicts.length > 0 && (
          <div className="px-5 py-2 bg-[#2c251c] border-b border-[#5e4a2d] flex items-center gap-2.5 text-xs text-[#e3c28d]">
            <AlertTriangle className="w-4 h-4 text-[#d99b43] shrink-0" />
            <div className="flex-1">
              {t("modal.diff.conflictBannerBefore")}{" "}
              <span className="font-semibold">{conflicts.length}</span>{" "}
              {conflicts.length === 1
                ? t("modal.diff.conflictBannerAfterOne")
                : t("modal.diff.conflictBannerAfter")}
            </div>
          </div>
        )}

        {/* Split Body */}
        <div className="flex-1 flex min-h-0">
          {/* Left File List */}
          <div className="w-68 border-r border-[#303036] bg-[#1b1b1e] overflow-y-auto shrink-0 p-2 flex flex-col gap-0.5">
            {fileDiffs.map((item) => {
              const isSelected = active?.resPath === item.resPath;
              const hasConflict = conflictSet.has(item.absPath);
              return (
                <button
                  key={item.resPath}
                  type="button"
                  onClick={() => setSelectedPath(item.resPath)}
                  className={`relative w-full pl-3 pr-2.5 py-2 rounded text-left transition-colors flex flex-col gap-1 ${
                    isSelected
                      ? "bg-[#28282e] text-[#f4f4f5]"
                      : "hover:bg-[#232328] text-[#c4c4cc]"
                  }`}
                >
                  {isSelected && (
                    <span className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-r bg-[#5c85d6]" />
                  )}
                  <div className="flex items-center gap-1.5">
                    {item.kind === "csv" ? (
                      <Languages className="w-3.5 h-3.5 text-[#7ea1e8] shrink-0" />
                    ) : item.isNew ? (
                      <FilePlus2 className="w-3.5 h-3.5 text-[#6ba587] shrink-0" />
                    ) : (
                      <FileText className="w-3.5 h-3.5 text-[#8a8a96] shrink-0" />
                    )}
                    <span className="text-xs font-medium truncate flex-1">
                      {item.fileName}
                    </span>
                    {item.kind === "csv" && (
                      <span className="px-1 py-[0.5px] rounded bg-[#262d3d] border border-[#5c85d6]/40 text-[9.5px] font-mono text-[#9ec0ff] shrink-0">
                        CSV
                      </span>
                    )}
                    {hasConflict && (
                      <span data-tooltip={t("modal.diff.conflictTooltip")} className="shrink-0">
                        <AlertTriangle className="w-3.5 h-3.5 text-[#d99b43]" />
                      </span>
                    )}
                  </div>
                  <div className="flex items-center justify-between text-[10px] font-mono tabular-nums">
                    <span className="text-[#71717a] truncate max-w-[145px]">
                      {item.subtitle}
                    </span>
                    <span className="flex items-center gap-1.5 shrink-0">
                      <span className="text-[#6ba587]">+{item.added}</span>
                      <span className="text-[#d67b7b]">-{item.removed}</span>
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right Diff Viewer */}
          <div className="flex-1 flex flex-col min-w-0 bg-[#18181b]">
            {active ? (
              <>
                <div className="px-4 py-2 border-b border-[#303036] bg-[#202024] flex items-center justify-between gap-2">
                  <div className="text-xs font-mono text-[#a1a1aa] truncate">
                    {active.resPath}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopyText(
                        active.resPath,
                        active.kind,
                        active.nextContent
                      )
                    }
                    className="px-2.5 py-1 rounded bg-[#2a2a2f] hover:bg-[#33333b] text-xs text-[#d4d4d8] flex items-center gap-1.5 shrink-0 border border-[#383842]"
                  >
                    {copiedPath === active.resPath ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[#6ba587]" />
                        {t("common.copied")}
                      </>
                    ) : (
                      <>
                        <ClipboardCopy className="w-3.5 h-3.5" />
                        {active.kind === "csv"
                          ? t("modal.diff.copyFullCsv")
                          : t("modal.diff.copyFullTres")}
                      </>
                    )}
                  </button>
                </div>

                <div className="flex-1 overflow-auto font-mono text-[12px] leading-5 py-2 tabular-nums">
                  {active.lines.map((line, idx) => (
                    <div
                      key={idx}
                      className={`flex px-3 whitespace-pre ${
                        line.type === "add"
                          ? "bg-[#1d2d25] text-[#b4dec4]"
                          : line.type === "remove"
                          ? "bg-[#2e1e20] text-[#e6b3b6]"
                          : "text-[#8a8a96]"
                      }`}
                    >
                      <span className="w-9 text-left pr-2 text-[#5a5a64] select-none shrink-0">
                        {line.oldLineNo ?? ""}
                      </span>
                      <span className="w-9 text-left pr-2 text-[#5a5a64] select-none shrink-0 border-r border-[#2b2b32] mr-2">
                        {line.newLineNo ?? ""}
                      </span>
                      <span className="w-4 select-none shrink-0 font-bold">
                        {line.type === "add"
                          ? "+"
                          : line.type === "remove"
                          ? "-"
                          : " "}
                      </span>
                      <span className="flex-1">{line.text}</span>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <div className="flex-1 flex items-center justify-center text-[#71717a] text-xs">
                {t("modal.diff.empty")}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-[#303036] bg-[#242428] flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="px-3.5 py-1.5 rounded bg-[#2a2a2f] border border-[#383842] hover:bg-[#32323a] text-xs text-[#d4d4d8] whitespace-nowrap"
            >
              {t("common.cancel")}
            </button>
            {conflicts.length > 0 ? (
              <button
                type="button"
                disabled={saving}
                onClick={() => handleSave(true)}
                className="px-3.5 py-1.5 rounded bg-[#b88235] hover:bg-[#c99040] text-xs font-medium text-white flex items-center gap-1.5 disabled:opacity-50 whitespace-nowrap"
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                {saving ? t("modal.diff.writing") : t("modal.diff.forceOverwrite")}
              </button>
            ) : (
              <button
                type="button"
                disabled={saving || fileDiffs.length === 0}
                onClick={() => handleSave(false)}
                className="px-3.5 py-1.5 rounded bg-[#5c85d6] hover:bg-[#6b91dd] text-xs font-medium text-white flex items-center gap-1.5 disabled:opacity-50 whitespace-nowrap"
              >
                <Save className="w-3.5 h-3.5" />
                {saving
                  ? t("common.saving")
                  : t("modal.diff.saveCount", { count: fileDiffs.length })}
              </button>
            )}
        </div>
      </div>
    </div>
  );
};
