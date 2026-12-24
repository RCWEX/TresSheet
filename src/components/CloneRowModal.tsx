import React, { useState } from "react";
import { CopyPlus, X } from "lucide-react";
import { useBackdropDismiss } from "../hooks/useBackdropDismiss";
import { LoadedTresRow } from "../types/workspace";
import { useI18n } from "../i18n";

interface CloneRowModalProps {
  sourceRow: LoadedTresRow;
  existingPaths: Set<string>;
  onConfirm: (newFileName: string) => void;
  onClose: () => void;
}

export const CloneRowModal: React.FC<CloneRowModalProps> = ({
  sourceRow,
  existingPaths,
  onConfirm,
  onClose,
}) => {
  const { t } = useI18n();
  const baseName = sourceRow.fileName.replace(/\.tres$/i, "");
  const [name, setName] = useState(`${baseName}_copy.tres`);
  const [error, setError] = useState<string | null>(null);
  const backdropDismiss = useBackdropDismiss(onClose);

  const dirPrefix = sourceRow.resPath.slice(
    0,
    sourceRow.resPath.lastIndexOf("/") + 1
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    let cleaned = name.trim().replace(/\\/g, "/").replace(/^\/+/, "");
    if (!cleaned) {
      setError(t("modal.clone.errorInvalidName"));
      return;
    }
    if (!cleaned.toLowerCase().endsWith(".tres")) {
      cleaned += ".tres";
    }
    const candidateResPath = `${dirPrefix}${cleaned}`;
    if (existingPaths.has(candidateResPath)) {
      setError(t("modal.clone.errorFileExists", { path: candidateResPath }));
      return;
    }
    onConfirm(cleaned);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4"
      {...backdropDismiss}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-lg border border-[#3a3a42] bg-[#1e1e21] shadow-2xl overflow-hidden"
      >
        <div className="px-4 py-3 border-b border-[#303036] bg-[#242428] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CopyPlus className="w-4 h-4 text-[#a1a1aa]" />
            <h3 className="text-sm font-semibold text-[#e4e4e7]">
              {t("modal.clone.title")}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-[#8a8a96] hover:text-[#e4e4e7] rounded"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 flex flex-col gap-3">
          <div className="text-xs text-[#8a8a96]">
            {t("modal.clone.sourceFile")}
            <span className="font-mono text-[#d4d4d8]">{sourceRow.resPath}</span>
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-[#d4d4d8]">
              {t("modal.clone.newFileName")}
            </label>
            <input
              autoFocus
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setError(null);
              }}
              className="w-full h-8 bg-[#2a2a2f] border border-[#36363e] rounded px-2.5 text-xs font-mono text-[#e4e4e7] text-left focus:border-[#5c85d6]"
            />
            <div className="text-[11px] font-mono text-[#71717a] truncate">
              {t("modal.clone.targetPath")}
              {dirPrefix}
              {name.trim()
                ? name.trim().endsWith(".tres")
                  ? name.trim()
                  : `${name.trim()}.tres`
                : "…"}
            </div>
            {error && <div className="text-xs text-[#e58585]">{error}</div>}
          </div>
        </div>

        <div className="px-4 py-3 border-t border-[#303036] bg-[#242428] flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded bg-[#2a2a2f] border border-[#383842] hover:bg-[#32323a] text-xs text-[#d4d4d8] whitespace-nowrap"
          >
            {t("common.cancel")}
          </button>
          <button
            type="submit"
            className="px-4 py-1.5 rounded bg-[#5c85d6] hover:bg-[#6b91dd] text-xs font-medium text-white whitespace-nowrap"
          >
            {t("modal.clone.confirm")}
          </button>
        </div>
      </form>
    </div>
  );
};
