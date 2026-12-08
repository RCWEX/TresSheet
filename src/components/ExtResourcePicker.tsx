import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FileCode2, FileImage, FolderOpen, Search, X } from "lucide-react";
import { GdProjectIndex } from "../godot/types";
import { isSubclassOrSame } from "../godot/gdParser";
import { ProjectImageThumb } from "./ProjectImageThumb";

interface ExtResourcePickerProps {
  projectRoot: string | null;
  currentPath: string;
  resourceType?: string;
  fileFilters?: string[];
  index: GdProjectIndex;
  onSelect: (resPath: string | null) => void;
  compact?: boolean;
  controlHeightClass?: string;
  fontCls?: string;
  placeholder?: string;
  /** Incrementing token to programmatically open the picker (e.g. Space in Selected state) */
  triggerOpenToken?: number;
  /** Called when the trigger button is clicked (used to also select the grid cell) */
  onTriggerClick?: () => void;
  /** When true (inside an unselected composite cell), first single click selects outer cell instead of opening picker */
  deferOpenUntilSelected?: boolean;
}

const TEXTURE_EXTS = [".png", ".svg", ".webp", ".jpg", ".jpeg", ".bmp", ".gif"];
const AUDIO_EXTS = [".wav", ".ogg", ".mp3"];
const SCENE_EXTS = [".tscn", ".scn"];
const SHADER_EXTS = [".gdshader", ".shader"];
const FONT_EXTS = [".ttf", ".otf", ".woff", ".woff2"];

function isImageResPath(path: string): boolean {
  const lower = path.toLowerCase();
  return TEXTURE_EXTS.some((ext) => lower.endsWith(ext));
}

function matchesFilters(resPath: string, filters: string[]): boolean {
  if (filters.length === 0) return true;
  const lower = resPath.toLowerCase();
  return filters.some((f) => {
    const clean = f.trim().toLowerCase();
    if (clean.startsWith("*.")) {
      return lower.endsWith(clean.slice(1));
    }
    return lower.includes(clean);
  });
}

function filterProjectFiles(
  index: GdProjectIndex,
  resourceType?: string,
  fileFilters?: string[]
): string[] {
  const files = index.projectFiles;
  if (fileFilters && fileFilters.length > 0) {
    return files.filter((f) => matchesFilters(f, fileFilters));
  }
  if (!resourceType || resourceType === "Resource") {
    return files.filter((f) => f.toLowerCase().endsWith(".tres"));
  }
  if (
    resourceType === "Texture2D" ||
    resourceType === "Texture" ||
    resourceType === "CompressedTexture2D"
  ) {
    return files.filter((f) => isImageResPath(f));
  }
  if (resourceType === "PackedScene") {
    return files.filter((f) =>
      SCENE_EXTS.some((ext) => f.toLowerCase().endsWith(ext))
    );
  }
  if (resourceType.startsWith("AudioStream")) {
    return files.filter((f) =>
      AUDIO_EXTS.some((ext) => f.toLowerCase().endsWith(ext))
    );
  }
  if (resourceType === "Shader") {
    return files.filter((f) =>
      SHADER_EXTS.some((ext) => f.toLowerCase().endsWith(ext))
    );
  }
  if (resourceType.includes("Font")) {
    return files.filter((f) =>
      FONT_EXTS.some((ext) => f.toLowerCase().endsWith(ext))
    );
  }
  if (resourceType === "Script" || resourceType === "GDScript") {
    return files.filter((f) => f.toLowerCase().endsWith(".gd"));
  }

  if (index.classes[resourceType]) {
    const matching = files.filter((f) => {
      if (!f.toLowerCase().endsWith(".tres")) return false;
      const sc = index.tresScriptClasses[f];
      return sc ? isSubclassOrSame(index, sc, resourceType) : false;
    });
    if (matching.length > 0) return matching;
    return files.filter((f) => f.toLowerCase().endsWith(".tres"));
  }

  return files;
}

export const ExtResourcePicker: React.FC<ExtResourcePickerProps> = ({
  projectRoot,
  currentPath,
  resourceType,
  fileFilters,
  index,
  onSelect,
  compact = true,
  controlHeightClass,
  fontCls = "text-[length:var(--ts-font-size,12px)]",
  placeholder = "",
  triggerOpenToken = 0,
  onTriggerClick,
  deferOpenUntilSelected = false,
}) => {
  const [open, setOpen] = useState(false);
  const deferredOnMouseDownRef = useRef(false);
  const lastTriggerTokenRef = useRef(triggerOpenToken);
  useEffect(() => {
    if (triggerOpenToken !== lastTriggerTokenRef.current) {
      lastTriggerTokenRef.current = triggerOpenToken;
      if (triggerOpenToken > 0) setOpen(true);
    }
  }, [triggerOpenToken]);
  const [query, setQuery] = useState("");
  const [showAllFiles, setShowAllFiles] = useState(false);
  const triggerRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 340,
  });

  const candidates = useMemo(() => {
    const base = showAllFiles
      ? index.projectFiles
      : filterProjectFiles(index, resourceType, fileFilters);
    const q = query.trim().toLowerCase();
    if (!q) return base.slice(0, 160);
    return base.filter((p) => p.toLowerCase().includes(q)).slice(0, 160);
  }, [index, resourceType, fileFilters, query, showAllFiles]);

  useEffect(() => {
    if (!open) return;
    if (triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      const width = Math.max(340, rect.width);
      const left = Math.min(rect.left, window.innerWidth - width - 12);
      const spaceBelow = window.innerHeight - rect.bottom;
      const top =
        spaceBelow < 320 ? Math.max(12, rect.top - 320) : rect.bottom + 4;
      setPos({ top, left: Math.max(8, left), width });
    }
    setTimeout(() => inputRef.current?.focus(), 0);

    const handleDown = (e: MouseEvent) => {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(e.target as Node) &&
        triggerRef.current &&
        !triggerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", handleDown);
    window.addEventListener("keydown", handleKey, true);
    return () => {
      window.removeEventListener("mousedown", handleDown);
      window.removeEventListener("keydown", handleKey, true);
    };
  }, [open]);

  const fileName = currentPath ? currentPath.split("/").pop() ?? currentPath : "";
  const isTexture =
    resourceType?.includes("Texture") ||
    (currentPath ? isImageResPath(currentPath) : false);
  const hCls = controlHeightClass ?? (compact ? "h-6" : "h-7");

  return (
    <div
      ref={triggerRef}
      className="relative flex items-center w-full min-w-0 gap-1"
    >
      {/* Real Thumbnail with Hover/Click Preview when currentPath is an image */}
      {isTexture && currentPath && (
        <ProjectImageThumb
          projectRoot={projectRoot}
          resPath={currentPath}
          size={compact ? 20 : 22}
          lazy={false}
          enablePreview={true}
        />
      )}

      <button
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
        data-tooltip={currentPath || undefined}
        className={`flex items-center justify-start gap-1.5 flex-1 min-w-0 text-left rounded border ${fontCls} transition-all ${hCls} ${
          compact ? "px-1.5" : "px-2"
        } ${
          currentPath
            ? "bg-[#2a2a2f] border-[#383840] text-[#e4e4e7] hover:border-[#4b4b56]"
            : compact
            ? "bg-transparent border-transparent text-[#71717a] opacity-0 group-hover/cell:opacity-100 focus:opacity-100 hover:bg-[#26262c] hover:border-[#34343c]"
            : "bg-[#2a2a2f] border-[#36363e] text-[#71717a] hover:border-[#4b4b56]"
        }`}
      >
        {!currentPath &&
          (isTexture ? (
            <FileImage className="w-3.5 h-3.5 shrink-0 text-[#71717a]" />
          ) : (
            <FileCode2 className="w-3.5 h-3.5 shrink-0 text-[#71717a]" />
          ))}
        {currentPath && !isTexture && (
          <FileCode2 className="w-3.5 h-3.5 shrink-0 text-[#8a8a96]" />
        )}
        <span className="truncate flex-1 min-w-0 text-left">
          {fileName || placeholder}
        </span>
      </button>

      {currentPath && (
        <button
          type="button"
          data-tooltip="清空"
          onClick={(e) => {
            e.stopPropagation();
            onTriggerClick?.();
            onSelect(null);
          }}
          className="p-0.5 rounded text-[#71717a] hover:text-[#e4e4e7] hover:bg-[#303038] shrink-0"
        >
          <X className="w-3 h-3" />
        </button>
      )}

      {open &&
        createPortal(
          <div
            ref={popoverRef}
            data-popover-open="true"
            style={{ top: pos.top, left: pos.left, width: pos.width }}
            className="fixed z-50 rounded-md border border-[#3a3a42] bg-[#1e1e21] shadow-xl shadow-black/60 overflow-hidden flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-2 border-b border-[#303036] flex items-center gap-1.5 bg-[#242428]">
              <Search className="w-3.5 h-3.5 text-[#71717a] shrink-0" />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`搜索 ${resourceType || "项目文件"}…`}
                className="w-full bg-transparent text-xs text-[#e4e4e7] placeholder-[#71717a] text-left"
              />
              <button
                type="button"
                onClick={() => setShowAllFiles((v) => !v)}
                className={`text-[10px] px-1.5 py-0.5 rounded border shrink-0 ${
                  showAllFiles
                    ? "bg-[#2e3240] border-[#5c85d6]/60 text-[#d4d8e8]"
                    : "bg-[#2a2a2f] border-[#383840] text-[#a1a1aa] hover:text-[#e4e4e7]"
                }`}
                data-tooltip="切换仅显示匹配类型或显示全部项目文件"
              >
                {showAllFiles ? "全部" : resourceType || "筛选"}
              </button>
            </div>

            <div className="max-h-64 overflow-y-auto py-1">
              <button
                type="button"
                onClick={() => {
                  onSelect(null);
                  setOpen(false);
                }}
                className="w-full px-2.5 py-1.5 text-left text-xs text-[#a1a1aa] hover:bg-[#2a2a2f] flex items-center gap-2 border-b border-[#303036] transition-colors"
              >
                <span className="w-6 h-6 shrink-0 flex items-center justify-center">
                  <X className="w-3.5 h-3.5 text-[#8a8a96]" />
                </span>
                <span>清空</span>
              </button>

              {candidates.length === 0 ? (
                <div className="px-3 py-4 text-center text-xs text-[#71717a]">
                  未找到匹配文件
                </div>
              ) : (
                candidates.map((resPath) => {
                  const active = resPath === currentPath;
                  const shortName = resPath.split("/").pop() ?? resPath;
                  const dir = resPath.slice(6, resPath.length - shortName.length);
                  const rowIsImg = isImageResPath(resPath);

                  return (
                    <button
                      key={resPath}
                      type="button"
                      onClick={() => {
                        onSelect(resPath);
                        setOpen(false);
                      }}
                      className={`w-full px-2.5 py-1.5 text-left text-xs flex items-center gap-2 hover:bg-[#2a2a2f] transition-colors ${
                        active ? "bg-[#2b2f3a] text-[#f4f4f5]" : "text-[#d4d4d8]"
                      }`}
                    >
                      {rowIsImg ? (
                        <ProjectImageThumb
                          projectRoot={projectRoot}
                          resPath={resPath}
                          size={24}
                          lazy={true}
                          enablePreview={true}
                        />
                      ) : (
                        <span className="w-6 h-6 shrink-0 flex items-center justify-center text-[#71717a]">
                          <FileCode2 className="w-3.5 h-3.5" />
                        </span>
                      )}
                      <div className="min-w-0 flex-1 flex flex-col">
                        <span className="font-medium truncate">{shortName}</span>
                        <span className="text-[10px] text-[#71717a] truncate flex items-center gap-1">
                          <FolderOpen className="w-2.5 h-2.5 shrink-0" />
                          {dir || "/"}
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
