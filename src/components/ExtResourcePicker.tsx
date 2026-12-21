import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  FileCode2,
  FileImage,
  FolderOpen,
  Layers,
  Plus,
  Search,
  X,
} from "lucide-react";
import { GdProjectIndex } from "../godot/types";
import { isSubclassOrSame } from "../godot/gdParser";
import {
  computeFixedPopoverLayout,
  shouldDismissPopoverOnScroll,
} from "../utils/pickerLayout";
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
  /** Allowed class names when this Resource field also supports creating an inline SubResource */
  inlineSubResourceChoices?: string[];
  /** Invoked when the user chooses to instantiate a new inline SubResource from the picker */
  onCreateSubResource?: (className: string) => void;
  /** Leading visual indicator on the trigger pill for non-image resources ("icon" default, "dot" for green ExtResource dot) */
  leadingIndicator?: "icon" | "dot";
  /** When true (grid-managed cell), single click only selects/focuses the cell; open picker via double-click, Enter/Space/F2, or the dedicated picker icon button */
  selectOnlyOnClick?: boolean;
  /** Whether the hosting grid cell is currently selected (used to keep the picker icon button accessible on empty cells) */
  isSelected?: boolean;
  /** Whether the current value equals the script-declared default value (renders muted gray text) */
  isDefaultValue?: boolean;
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
  inlineSubResourceChoices,
  onCreateSubResource,
  leadingIndicator = "icon",
  selectOnlyOnClick = false,
  isSelected = false,
  isDefaultValue = false,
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
  const [panelMode, setPanelMode] = useState<"ext" | "sub">("ext");
  const triggerRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [pos, setPos] = useState<{
    top: number;
    left: number;
    width: number;
    height: number;
    placement: "below" | "above";
  }>({
    top: 0,
    left: 0,
    width: 288,
    height: 320,
    placement: "below",
  });

  const canCreateInlineSub =
    Boolean(onCreateSubResource) &&
    Boolean(inlineSubResourceChoices && inlineSubResourceChoices.length > 0);

  const candidates = useMemo(() => {
    const base = showAllFiles
      ? index.projectFiles
      : filterProjectFiles(index, resourceType, fileFilters);
    const q = query.trim().toLowerCase();
    if (!q) return base.slice(0, 160);
    return base.filter((p) => p.toLowerCase().includes(q)).slice(0, 160);
  }, [index, resourceType, fileFilters, query, showAllFiles]);

  const filteredSubChoices = useMemo(() => {
    const list = inlineSubResourceChoices ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter((clsName) => clsName.toLowerCase().includes(q));
  }, [inlineSubResourceChoices, query]);

  useLayoutEffect(() => {
    if (!open) return;

    const updateLayout = () => {
      if (!triggerRef.current) return;
      const rect = triggerRef.current.getBoundingClientRect();
      const viewportW =
        document.documentElement.clientWidth || window.innerWidth;
      const viewportH =
        document.documentElement.clientHeight || window.innerHeight;
      const layout = computeFixedPopoverLayout(
        {
          top: rect.top,
          bottom: rect.bottom,
          left: rect.left,
          width: rect.width,
        },
        viewportW,
        viewportH,
        {
          minWidth: 288,
          maxWidth: 300,
          defaultHeight: 320,
          minHeight: 160,
          viewportMargin: 12,
          gap: 4,
        }
      );
      setPos({
        top: layout.top,
        left: layout.left,
        width: layout.width,
        height: layout.height,
        placement: layout.placement,
      });
    };

    updateLayout();
    window.addEventListener("resize", updateLayout);
    return () => {
      window.removeEventListener("resize", updateLayout);
    };
  }, [open]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setPanelMode("ext");
      return;
    }
    setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 0);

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
    const handleScroll = (e: Event) => {
      if (shouldDismissPopoverOnScroll(e.target, popoverRef.current)) {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", handleDown);
    window.addEventListener("keydown", handleKey, true);
    window.addEventListener("scroll", handleScroll, {
      capture: true,
      passive: true,
    });
    return () => {
      window.removeEventListener("mousedown", handleDown);
      window.removeEventListener("keydown", handleKey, true);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [open]);

  const fileName = currentPath ? currentPath.split("/").pop() ?? currentPath : "";
  const isTexture =
    resourceType?.includes("Texture") ||
    (currentPath ? isImageResPath(currentPath) : false);
  const hCls = controlHeightClass ?? (compact ? "h-6" : "h-7");

  const valueTextCls = isDefaultValue ? "text-[#71717a]" : "text-[#e4e4e7]";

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
      {/* Real Thumbnail with Hover Preview (click lightbox disabled in grid select-only mode so single click selects cell) */}
      {isTexture && currentPath && (
        <ProjectImageThumb
          projectRoot={projectRoot}
          resPath={currentPath}
          size={compact ? 20 : 22}
          lazy={false}
          enablePreview={true}
          enableClickLightbox={!selectOnlyOnClick}
        />
      )}

      {selectOnlyOnClick ? (
        <div
          data-tooltip={currentPath || undefined}
          className={`flex items-center justify-start gap-1.5 flex-1 min-w-0 text-left rounded border ${fontCls} select-none cursor-default transition-all ${hCls} ${
            compact ? "px-1.5" : "px-2"
          } ${
            currentPath
              ? `bg-[#2a2a2f] border-[#383840] ${valueTextCls} hover:border-[#4b4b56]`
              : "bg-transparent border-transparent text-[#71717a]"
          }`}
        >
          {!currentPath &&
            placeholder &&
            (isTexture ? (
              <FileImage className="w-3.5 h-3.5 shrink-0 text-[#71717a]" />
            ) : (
              <FileCode2 className="w-3.5 h-3.5 shrink-0 text-[#71717a]" />
            ))}
          {currentPath &&
            !isTexture &&
            (leadingIndicator === "dot" ? (
              <span className="w-1.5 h-1.5 rounded-full shrink-0 bg-[#6ba587]" />
            ) : (
              <FileCode2 className="w-3.5 h-3.5 shrink-0 text-[#8a8a96]" />
            ))}
          <span className="truncate flex-1 min-w-0 text-left">
            {fileName || placeholder}
          </span>
        </div>
      ) : (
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
              ? `bg-[#2a2a2f] border-[#383840] ${valueTextCls} hover:border-[#4b4b56]`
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
          {currentPath &&
            !isTexture &&
            (leadingIndicator === "dot" ? (
              <span className="w-1.5 h-1.5 rounded-full shrink-0 bg-[#6ba587]" />
            ) : (
              <FileCode2 className="w-3.5 h-3.5 shrink-0 text-[#8a8a96]" />
            ))}
          <span className="truncate flex-1 min-w-0 text-left">
            {fileName || placeholder}
          </span>
        </button>
      )}

      {selectOnlyOnClick && (
        <button
          type="button"
          tabIndex={-1}
          data-no-cell-select="true"
          data-tooltip={currentPath ? "选择/替换资源" : "选择资源"}
          aria-label={currentPath ? "选择/替换资源" : "选择资源"}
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
              : currentPath
              ? "text-[#71717a] hover:text-[#e4e4e7] hover:bg-[#303038] opacity-100"
              : isSelected
              ? "text-[#8a8a96] hover:text-[#e4e4e7] hover:bg-[#303038] opacity-100"
              : "text-[#71717a] hover:text-[#e4e4e7] hover:bg-[#303038] opacity-0 group-hover/cell:opacity-100"
          }`}
        >
          <FolderOpen className="w-3 h-3" />
        </button>
      )}

      {currentPath && (
        <button
          type="button"
          tabIndex={-1}
          data-no-cell-select="true"
          data-tooltip="清空"
          onClick={(e) => {
            e.stopPropagation();
            e.currentTarget.blur();
            onTriggerClick?.();
            onSelect(null);
          }}
          onDoubleClick={(e) => e.stopPropagation()}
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
            data-placement={pos.placement}
            style={{
              top: pos.top,
              left: pos.left,
              width: pos.width,
              height: pos.height,
              maxHeight: pos.height,
            }}
            className="fixed z-50 rounded-md border border-[#3a3a42] bg-[#1e1e21] shadow-xl shadow-black/60 overflow-hidden overscroll-contain flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="shrink-0 p-2 border-b border-[#303036] flex items-center gap-1.5 bg-[#242428] min-w-0">
              <Search className="w-3.5 h-3.5 text-[#71717a] shrink-0" />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={
                  panelMode === "sub"
                    ? "搜索内联 SubResource 类…"
                    : `搜索 ${resourceType || "项目文件"}…`
                }
                className="flex-1 min-w-0 bg-transparent text-xs text-[#e4e4e7] placeholder-[#71717a] text-left"
              />
              {panelMode === "sub" ? (
                <button
                  type="button"
                  onClick={() => {
                    setPanelMode("ext");
                    setQuery("");
                    setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 0);
                  }}
                  className="text-[10px] px-1.5 py-0.5 rounded border shrink-0 bg-[#2a2a2f] border-[#383840] text-[#a1a1aa] hover:text-[#e4e4e7] flex items-center gap-1"
                >
                  <ArrowLeft className="w-2.5 h-2.5" />
                  返回
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowAllFiles((v) => !v)}
                  className={`text-[10px] px-1.5 py-0.5 rounded border shrink-0 max-w-[92px] truncate ${
                    showAllFiles
                      ? "bg-[#2e3240] border-[#5c85d6]/60 text-[#d4d8e8]"
                      : "bg-[#2a2a2f] border-[#383840] text-[#a1a1aa] hover:text-[#e4e4e7]"
                  }`}
                  data-tooltip="切换仅显示匹配类型或显示全部项目文件"
                >
                  {showAllFiles ? "全部" : resourceType || "筛选"}
                </button>
              )}
            </div>

            {panelMode === "sub" && canCreateInlineSub ? (
              <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain py-1 flex flex-col bg-[#1e1e21]">
                {filteredSubChoices.length === 0 ? (
                  <div className="pl-[2.625rem] pr-2.5 py-1.5 min-h-[2.25rem] flex items-center text-left text-xs text-[#71717a] select-none shrink-0">
                    无匹配资源类型
                  </div>
                ) : (
                  filteredSubChoices.map((clsName) => (
                    <button
                      key={clsName}
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        onCreateSubResource?.(clsName);
                      }}
                      className="w-full px-2.5 py-1.5 text-left text-xs flex items-center gap-2 text-[#d4d4d8] hover:bg-[#2a2a2f] transition-colors shrink-0 min-w-0"
                    >
                      <span className="w-6 h-6 shrink-0 flex items-center justify-center text-[#7ea1e8]">
                        <Layers className="w-3.5 h-3.5" />
                      </span>
                      <span className="font-mono truncate flex-1 min-w-0">{clsName}</span>
                    </button>
                  ))
                )}
              </div>
            ) : (
              <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain py-1 flex flex-col bg-[#1e1e21]">
                {currentPath && (
                  <button
                    type="button"
                    onClick={() => {
                      onSelect(null);
                      setOpen(false);
                    }}
                    className="w-full px-2.5 py-1.5 text-left text-xs text-[#a1a1aa] hover:bg-[#2a2a2f] flex items-center gap-2 border-b border-[#303036] transition-colors shrink-0"
                  >
                    <span className="w-6 h-6 shrink-0 flex items-center justify-center">
                      <X className="w-3.5 h-3.5 text-[#8a8a96]" />
                    </span>
                    <span>清空</span>
                  </button>
                )}

                {candidates.length === 0 ? (
                  <div className="pl-[2.625rem] pr-2.5 py-1.5 min-h-[2.25rem] flex items-center text-left text-xs text-[#71717a] select-none shrink-0">
                    无匹配资源
                  </div>
                ) : (
                  candidates.map((resPath) => {
                    const active = resPath === currentPath;
                    const shortName = resPath.split("/").pop() ?? resPath;
                    const dir = resPath.slice(
                      6,
                      resPath.length - shortName.length
                    );
                    const rowIsImg = isImageResPath(resPath);

                    return (
                      <button
                        key={resPath}
                        type="button"
                        onClick={() => {
                          onSelect(resPath);
                          setOpen(false);
                        }}
                        className={`w-full px-2.5 py-1.5 text-left text-xs flex items-center gap-2 hover:bg-[#2a2a2f] transition-colors shrink-0 min-w-0 ${
                          active
                            ? "bg-[#2b2f3a] text-[#f4f4f5]"
                            : "text-[#d4d4d8]"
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
                          <span className="font-medium truncate">
                            {shortName}
                          </span>
                          <span className="text-[10px] text-[#71717a] flex items-center gap-1 min-w-0">
                            <FolderOpen className="w-2.5 h-2.5 shrink-0" />
                            <span className="truncate min-w-0">{dir || "/"}</span>
                          </span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            )}

            {canCreateInlineSub && panelMode === "ext" && inlineSubResourceChoices && (
              <div className="shrink-0 p-1.5 border-t border-[#303036] bg-[#222226]">
                {inlineSubResourceChoices.length === 1 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onCreateSubResource?.(inlineSubResourceChoices[0]);
                    }}
                    className="w-full px-2.5 py-1.5 rounded text-left text-xs text-[#c5d4f5] hover:bg-[#2b3040] flex items-center gap-1.5 transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5 text-[#7ea1e8] shrink-0" />
                    <span className="truncate">
                      新建内联 SubResource（{inlineSubResourceChoices[0]}）
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setPanelMode("sub");
                      setQuery("");
                      setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 0);
                    }}
                    className="w-full px-2.5 py-1.5 rounded text-left text-xs text-[#c5d4f5] hover:bg-[#2b3040] flex items-center justify-between gap-2 transition-colors"
                  >
                    <span className="flex items-center gap-1.5 min-w-0">
                      <Plus className="w-3.5 h-3.5 text-[#7ea1e8] shrink-0" />
                      <span className="truncate">新建内联 SubResource…</span>
                    </span>
                    <span className="text-[10px] font-mono text-[#8a8a96] shrink-0">
                      {inlineSubResourceChoices.length} 类
                    </span>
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
