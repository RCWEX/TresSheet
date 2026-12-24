import React, { useEffect, useState } from "react";
import { useBackdropDismiss } from "../hooks/useBackdropDismiss";
import { useI18n } from "../i18n";

interface CloseConfirmModalProps {
  dirtyCount: number;
  tresDirtyCount?: number;
  csvDirtyCount?: number;
  onSaveAndClose: () => Promise<void>;
  onDiscardAndClose: () => Promise<void>;
  onCancel: () => void;
}

export const CloseConfirmModal: React.FC<CloseConfirmModalProps> = ({
  dirtyCount,
  tresDirtyCount = 0,
  csvDirtyCount = 0,
  onSaveAndClose,
  onDiscardAndClose,
  onCancel,
}) => {
  const { t, tPlural } = useI18n();
  const [busy, setBusy] = useState<"save" | "discard" | null>(null);
  const backdropDismiss = useBackdropDismiss(onCancel, busy === null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!busy) onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [busy, onCancel]);

  const handleSave = async () => {
    if (busy) return;
    setBusy("save");
    try {
      await onSaveAndClose();
    } finally {
      setBusy(null);
    }
  };

  const handleDiscard = async () => {
    if (busy) return;
    setBusy("discard");
    try {
      await onDiscardAndClose();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-4"
      {...backdropDismiss}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[384px] rounded-md border border-white/[0.08] bg-[#1e1e21] shadow-[0_18px_48px_rgba(0,0,0,0.58)] p-5 flex flex-col gap-5 select-none"
      >
        <div className="flex flex-col gap-1">
          <p className="text-[14px] font-medium text-[#e4e4e7] text-left leading-snug">
            {t("modal.close.promptPrefix")}{" "}
            <span className="tabular-nums">{dirtyCount}</span>{" "}
            {dirtyCount === 1
              ? t("modal.close.promptSuffixOne")
              : t("modal.close.promptSuffix")}
          </p>
          {csvDirtyCount > 0 && (
            <p className="text-[11.5px] text-[#9a9aa6] tabular-nums">
              {tresDirtyCount > 0
                ? t("modal.close.detailBoth", {
                    tresCount: tresDirtyCount,
                    csvCount: csvDirtyCount,
                  })
                : tPlural(
                    csvDirtyCount,
                    "modal.close.detailCsvOne",
                    "modal.close.detailCsv",
                    { csvCount: csvDirtyCount }
                  )}
            </p>
          )}
        </div>

        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            disabled={busy !== null}
            onClick={handleDiscard}
            className="h-7 px-3 rounded text-xs font-medium whitespace-nowrap bg-transparent border border-[#d67b7b]/25 text-[#c58a8a] hover:bg-[#3a2326] hover:border-[#8f4a51]/70 hover:text-[#f2b5b5] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {t("modal.close.dontSave")}
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy !== null}
              onClick={onCancel}
              className="h-7 px-3 rounded text-xs whitespace-nowrap bg-[#27272d] border border-white/[0.08] text-[#c8c8d2] hover:bg-[#313139] hover:text-[#f4f4f5] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              autoFocus
              disabled={busy !== null}
              onClick={handleSave}
              className="h-7 px-3.5 rounded text-xs font-medium whitespace-nowrap bg-[#4f73ba] hover:bg-[#5b80c9] border border-[#7297df]/25 text-[#f4f7ff] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {busy === "save" ? t("common.saving") : t("common.save")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
