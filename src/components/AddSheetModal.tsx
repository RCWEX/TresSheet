import React, { useMemo, useRef, useState } from "react";
import { FolderOpen, Search, X } from "lucide-react";
import { GdProjectIndex } from "../godot/types";
import { isSubclassOrSame } from "../godot/gdParser";
import { pickDirectoryDialog } from "../services/tauriApi";
import { useBackdropDismiss } from "../hooks/useBackdropDismiss";
import { SheetConfig } from "../types/workspace";
import { useI18n } from "../i18n";

interface AddSheetModalProps {
  projectRoot: string;
  index: GdProjectIndex;
  subdirs: string[];
  initialSheet?: SheetConfig | null;
  onSave: (sheet: SheetConfig) => void;
  onClose: () => void;
}

export const AddSheetModal: React.FC<AddSheetModalProps> = ({
  projectRoot,
  index,
  subdirs,
  initialSheet,
  onSave,
  onClose,
}) => {
  const { t, tPlural } = useI18n();
  const [classQuery, setClassQuery] = useState("");
  const [selectedClass, setSelectedClass] = useState(
    initialSheet?.className ?? ""
  );
  const [dirRelPath, setDirRelPath] = useState(initialSheet?.dirRelPath ?? "data");
  const [sheetName, setSheetName] = useState(initialSheet?.name ?? "");
  const [dragOver, setDragOver] = useState(false);
  const dirInputRef = useRef<HTMLInputElement>(null);
  const sheetNameInputRef = useRef<HTMLInputElement>(null);
  const backdropDismiss = useBackdropDismiss(onClose);

  const allResourceClasses = useMemo(() => {
    return Object.values(index.classes)
      .filter((c) => c.isResource)
      .map((c) => {
        let tresCount = 0;
        for (const sc of Object.values(index.tresScriptClasses)) {
          if (isSubclassOrSame(index, sc, c.className)) tresCount++;
        }
        return { cls: c, tresCount };
      })
      .sort((a, b) => {
        if (b.tresCount !== a.tresCount) return b.tresCount - a.tresCount;
        return a.cls.className.localeCompare(b.cls.className);
      });
  }, [index]);

  const resourceClasses = useMemo(() => {
    const q = classQuery.trim().toLowerCase();
    if (!q) return allResourceClasses;
    return allResourceClasses.filter(
      ({ cls }) =>
        cls.className.toLowerCase().includes(q) ||
        cls.resPath.toLowerCase().includes(q)
    );
  }, [allResourceClasses, classQuery]);

  const suggestDirForClass = (clsName: string): string | undefined => {
    const dirs: string[] = [];
    for (const [resPath, sc] of Object.entries(index.tresScriptClasses)) {
      if (isSubclassOrSame(index, sc, clsName)) {
        const clean = resPath.replace(/^res:\/\//, "");
        const lastSlash = clean.lastIndexOf("/");
        dirs.push(lastSlash === -1 ? "" : clean.slice(0, lastSlash));
      }
    }
    if (dirs.length === 0) return undefined;
    let common = dirs[0].split("/").filter(Boolean);
    for (const d of dirs.slice(1)) {
      const parts = d.split("/").filter(Boolean);
      let i = 0;
      while (i < common.length && i < parts.length && common[i] === parts[i]) {
        i++;
      }
      common = common.slice(0, i);
    }
    return common.join("/");
  };

  const handleChooseClass = (clsName: string) => {
    setSelectedClass(clsName);
    if (!initialSheet) {
      setSheetName(clsName);
      const suggested = suggestDirForClass(clsName);
      if (suggested !== undefined) {
        setDirRelPath(suggested);
      } else {
        setDirRelPath("");
      }
    }
  };

  const handleDoubleClickClass = (clsName: string) => {
    setSelectedClass(clsName);
    const suggested = suggestDirForClass(clsName);
    const finalName = initialSheet
      ? sheetName.trim() || initialSheet.name || clsName
      : clsName;

    if (suggested !== undefined) {
      const cleanDir = suggested
        .trim()
        .replace(/^res:\/\//, "")
        .replace(/^\/+|\/+$/g, "");
      onSave({
        id: initialSheet?.id ?? `sheet_${Date.now().toString(36)}`,
        name: finalName,
        className: clsName,
        dirRelPath: cleanDir,
      });
    } else {
      if (!initialSheet) setSheetName(clsName);
      setDirRelPath("");
      setTimeout(() => {
        dirInputRef.current?.focus();
        dirInputRef.current?.select();
      }, 0);
    }
  };

  const handleDropGd = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    const nameLower = file.name.toLowerCase();
    if (!nameLower.endsWith(".gd")) return;
    const hit = Object.values(index.classes).find(
      (c) => c.isResource && c.resPath.toLowerCase().endsWith(`/${nameLower}`)
    );
    if (hit) {
      handleChooseClass(hit.className);
    }
  };

  const handleBrowseFolder = async () => {
    const picked = await pickDirectoryDialog(
      t("modal.addSheet.pickDirTitle"),
      projectRoot
    );
    if (!picked) return;
    const normRoot = projectRoot.replace(/\\/g, "/").replace(/\/$/, "").toLowerCase();
    const normPicked = picked.replace(/\\/g, "/").replace(/\/$/, "");
    if (normPicked.toLowerCase().startsWith(normRoot)) {
      const rel = normPicked.slice(normRoot.length).replace(/^\//, "");
      setDirRelPath(rel);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedClass) return;
    onSave({
      id: initialSheet?.id ?? `sheet_${Date.now().toString(36)}`,
      name: sheetName.trim() || selectedClass,
      className: selectedClass,
      dirRelPath: dirRelPath
        .trim()
        .replace(/^res:\/\//, "")
        .replace(/^\/+|\/+$/g, ""),
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4"
      {...backdropDismiss}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl rounded-lg border border-[#3a3a42] bg-[#1e1e21] shadow-2xl overflow-hidden flex flex-col"
      >
        <div className="px-5 py-3 border-b border-[#303036] bg-[#242428] flex items-center justify-between">
          <h3 className="text-sm font-semibold text-[#e4e4e7]">
            {initialSheet ? t("modal.addSheet.editTitle") : t("modal.addSheet.newTitle")}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-[#8a8a96] hover:text-[#e4e4e7] rounded"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 flex flex-col gap-4">
          {/* 1. Resource Class */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleDropGd}
            className={`flex flex-col gap-2 rounded-md p-3 border transition-colors ${
              dragOver
                ? "border-[#5c85d6] bg-[#252834]"
                : "border-[#303036] bg-[#18181b]"
            }`}
          >
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-[#d4d4d8]">
                {t("modal.addSheet.resourceClass")}
              </label>
              {selectedClass && (
                <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-[#272a34] text-[#c5d4f5] border border-[#5c85d6]/40">
                  {selectedClass}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 bg-[#242428] border border-[#34343c] rounded px-2.5 h-8 focus-within:border-[#5c85d6]">
              <Search className="w-3.5 h-3.5 text-[#71717a] shrink-0" />
              <input
                value={classQuery}
                onChange={(e) => setClassQuery(e.target.value)}
                placeholder={t("modal.addSheet.searchClassPlaceholder")}
                className="w-full bg-transparent text-xs text-[#e4e4e7] placeholder-[#71717a] text-left"
              />
            </div>

            <div className="max-h-48 overflow-y-auto flex flex-col gap-0.5 pr-1">
              {resourceClasses.length === 0 ? (
                <div className="px-3 py-3 text-center text-xs text-[#71717a] select-none">
                  {allResourceClasses.length === 0
                    ? t("modal.addSheet.noResourceScripts")
                    : t("modal.addSheet.noMatchingClass")}
                </div>
              ) : (
                resourceClasses.map(({ cls, tresCount }) => {
                  const active = cls.className === selectedClass;
                  return (
                    <button
                      key={cls.className}
                      type="button"
                      onClick={() => handleChooseClass(cls.className)}
                      onDoubleClick={() => handleDoubleClickClass(cls.className)}
                      className={`relative w-full pl-3 pr-2.5 py-1.5 rounded text-left flex items-center justify-between gap-2 transition-colors ${
                        active
                          ? "bg-[#282b36] text-[#f4f4f5]"
                          : "hover:bg-[#242429] text-[#d4d4d8]"
                      }`}
                    >
                      {active && (
                        <span className="absolute left-0 top-1 bottom-1 w-[2px] rounded-r bg-[#5c85d6]" />
                      )}
                      <div className="min-w-0">
                        <div className="text-xs font-medium font-mono truncate">
                          {cls.className}
                          {cls.extendsName !== "Resource" && (
                            <span className="text-[10px] text-[#71717a] font-normal ml-1.5">
                              extends {cls.extendsName}
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-[#71717a] truncate font-mono">
                          {cls.resPath}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 text-[10px] font-mono tabular-nums text-[#8a8a96]">
                        <span>
                          {tPlural(
                            cls.allFields.length,
                            "modal.addSheet.fieldCountOne",
                            "modal.addSheet.fieldCount"
                          )}
                        </span>
                        {tresCount > 0 && (
                          <span className="text-[#a8c0ee]">{tresCount} .tres</span>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* 2. Scan Dir */}
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-[#d4d4d8]">
              {t("modal.addSheet.scanDir")}
            </label>
            <div className="flex items-center gap-2">
              <div className="flex-1 flex items-center h-8 bg-[#2a2a2f] border border-[#36363e] rounded overflow-hidden focus-within:border-[#5c85d6]">
                <span className="px-2.5 h-full flex items-center text-xs font-mono text-[#71717a] bg-[#242428] border-r border-[#36363e]">
                  res://
                </span>
                <input
                  ref={dirInputRef}
                  list="project-subdirs-list"
                  value={dirRelPath}
                  onChange={(e) => setDirRelPath(e.target.value)}
                  placeholder={t("modal.addSheet.scanDirPlaceholder")}
                  className="flex-1 bg-transparent px-2.5 text-xs font-mono text-[#e4e4e7] text-left"
                />
                <datalist id="project-subdirs-list">
                  {subdirs.map((d) => (
                    <option key={d} value={d} />
                  ))}
                </datalist>
              </div>
              <button
                type="button"
                onClick={handleBrowseFolder}
                className="h-8 px-2.5 rounded bg-[#2a2a2f] hover:bg-[#32323a] border border-[#383842] text-xs text-[#d4d4d8] flex items-center gap-1 shrink-0 whitespace-nowrap"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                {t("modal.addSheet.browse")}
              </button>
            </div>
          </div>

          {/* 3. Sheet Name */}
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-[#d4d4d8]">
              {t("modal.addSheet.displayName")}
            </label>
            <div className="flex items-center h-8 bg-[#2a2a2f] border border-[#36363e] rounded px-2.5 gap-1.5 focus-within:border-[#5c85d6] transition-colors">
              <input
                ref={sheetNameInputRef}
                value={sheetName}
                onChange={(e) => setSheetName(e.target.value)}
                placeholder={selectedClass || t("modal.addSheet.selectClassFirst")}
                className="flex-1 min-w-0 bg-transparent text-xs text-[#e4e4e7] placeholder-[#71717a] text-left outline-none"
              />
              {sheetName && (
                <button
                  type="button"
                  onClick={() => {
                    setSheetName("");
                    sheetNameInputRef.current?.focus();
                  }}
                  data-tooltip={t("common.clear")}
                  aria-label={t("modal.addSheet.clearDisplayName")}
                  className="p-0.5 rounded text-[#71717a] hover:text-[#e4e4e7] hover:bg-[#35353d] shrink-0 transition-colors"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="px-5 py-3 border-t border-[#303036] bg-[#242428] flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded bg-[#2a2a2f] border border-[#383842] hover:bg-[#32323a] text-xs text-[#d4d4d8] whitespace-nowrap"
          >
            {t("common.cancel")}
          </button>
          <button
            type="submit"
            disabled={!selectedClass}
            className="px-4 py-1.5 rounded bg-[#5c85d6] hover:bg-[#6b91dd] text-xs font-medium text-white disabled:opacity-40 whitespace-nowrap"
          >
            {initialSheet ? t("modal.addSheet.saveConfig") : t("modal.addSheet.addSheet")}
          </button>
        </div>
      </form>
    </div>
  );
};
