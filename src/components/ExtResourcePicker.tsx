import React, {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  ArrowUpRight,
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
import { isResourceTypeCompatible } from "../godot/cellClipboard";
import {
  computeFixedPopoverLayout,
  shouldDismissPopoverOnScroll,
} from "../utils/pickerLayout";
import {
  isTresResourcePath,
  type ResourceJumpController,
} from "../utils/sheetNavigation";
import { ProjectImageThumb } from "./ProjectImageThumb";
import { useI18n } from "../i18n";

/**
 * Optional context provided by `SubResourceDrawer` so any `ExtResourcePicker`
 * inside the drawer (including nested cards and portal popovers) can jump to
 * the owning sheet of a referenced external `.tres` resource.
 */
export const ResourceJumpContext = createContext<ResourceJumpController | null>(
  null
);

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
  /** Immediately open the popover when mounted (used for triggered blank virtual cells) */
  autoOpenOnMount?: boolean;
  /** Notified whenever the popover opens or closes */
  onOpenChange?: (open: boolean) => void;
  /** Optional parent popover ID so nested portals inside another popover are not dismissed */
  ownerPopoverId?: string;
  /** Compact inline mode for dual-column dictionary cells: hides permanent folder icon, integrates thumbnail inside trigger button, and opens picker directly on click (when selected) or double-click */
  inlineCompact?: boolean;
  /** Controls inline clear (`×`) button behavior: "always" (default), "hover" (floating overlay on hover), or "hidden" (never shown) */
  clearButtonMode?: "always" | "hover" | "hidden";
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

function matchesTresResourceType(
  index: GdProjectIndex,
  resPath: string,
  resourceType: string
): boolean {
  if (!resPath.toLowerCase().endsWith(".tres")) return false;
  const sc = index.tresScriptClasses[resPath];
  if (sc) {
    return isResourceTypeCompatible(sc, resourceType, index);
  }
  const rt = index.tresResourceTypes?.[resPath];
  return rt ? isResourceTypeCompatible(rt, resourceType, index) : false;
}

/**
 * Strictly filters project files matching the declared `resourceType` (or `fileFilters`).
 * - Only returns all `.tres` files when `resourceType` is omitted or generic `"Resource"`.
 * - For custom GDScript Resource classes, returns ONLY `.tres` files whose `script_class`
 *   matches the target class or its subclasses (never falls back to unrelated `.tres` files).
 * - For built-in resource types (`Texture2D`, `AudioStream*`, `Shader`, `*Font*`, `PackedScene`,
 *   `Theme`, `TileSet`, `Material`, etc.), matches native file extensions AND `.tres` files whose
 *   `tresResourceTypes` is compatible with `resourceType`.
 */
export function filterProjectFiles(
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
    resourceType === "CompressedTexture2D" ||
    resourceType === "AtlasTexture" ||
    resourceType === "ImageTexture"
  ) {
    const allowRawImages =
      resourceType === "Texture2D" ||
      resourceType === "Texture" ||
      resourceType === "CompressedTexture2D";
    return files.filter(
      (f) =>
        (allowRawImages && isImageResPath(f)) ||
        matchesTresResourceType(index, f, resourceType)
    );
  }
  if (resourceType === "PackedScene") {
    return files.filter(
      (f) =>
        SCENE_EXTS.some((ext) => f.toLowerCase().endsWith(ext)) ||
        matchesTresResourceType(index, f, resourceType)
    );
  }
  if (resourceType.startsWith("AudioStream")) {
    return files.filter((f) => {
      const lower = f.toLowerCase();
      if (resourceType === "AudioStream") {
        if (AUDIO_EXTS.some((ext) => lower.endsWith(ext))) return true;
      } else if (resourceType === "AudioStreamWAV") {
        if (lower.endsWith(".wav")) return true;
      } else if (resourceType === "AudioStreamOggVorbis") {
        if (lower.endsWith(".ogg")) return true;
      } else if (resourceType === "AudioStreamMP3") {
        if (lower.endsWith(".mp3")) return true;
      }
      return matchesTresResourceType(index, f, resourceType);
    });
  }
  if (resourceType === "Shader" || resourceType === "VisualShader") {
    return files.filter(
      (f) =>
        (resourceType === "Shader" &&
          SHADER_EXTS.some((ext) => f.toLowerCase().endsWith(ext))) ||
        matchesTresResourceType(index, f, resourceType)
    );
  }
  if (resourceType.includes("Font")) {
    const allowRawFonts = resourceType === "Font" || resourceType === "FontFile";
    return files.filter(
      (f) =>
        (allowRawFonts &&
          FONT_EXTS.some((ext) => f.toLowerCase().endsWith(ext))) ||
        matchesTresResourceType(index, f, resourceType)
    );
  }
  if (resourceType === "Script" || resourceType === "GDScript") {
    return files.filter((f) => f.toLowerCase().endsWith(".gd"));
  }

  if (index.classes[resourceType]) {
    return files.filter((f) => {
      if (!f.toLowerCase().endsWith(".tres")) return false;
      const sc = index.tresScriptClasses[f];
      return sc ? isSubclassOrSame(index, sc, resourceType) : false;
    });
  }

  return files.filter((f) => matchesTresResourceType(index, f, resourceType));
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
  autoOpenOnMount = false,
  onOpenChange,
  ownerPopoverId,
  inlineCompact = false,
  clearButtonMode = "always",
}) => {
  const { t, tPlural } = useI18n();
  const resourceJump = useContext(ResourceJumpContext);
  const [open, setOpen] = useState(Boolean(autoOpenOnMount));
  const prevOpenRef = useRef(Boolean(autoOpenOnMount));
  useEffect(() => {
    if (open !== prevOpenRef.current) {
      prevOpenRef.current = open;
      onOpenChange?.(open);
    }
  }, [open, onOpenChange]);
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

  const baseCandidates = useMemo(
    () =>
      showAllFiles
        ? index.projectFiles
        : filterProjectFiles(index, resourceType, fileFilters),
    [index, resourceType, fileFilters, showAllFiles]
  );

  const candidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return baseCandidates.slice(0, 160);
    return baseCandidates
      .filter((p) => p.toLowerCase().includes(q))
      .slice(0, 160);
  }, [baseCandidates, query]);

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
      setShowAllFiles(false);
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
  const useSelectOnlyMode = selectOnlyOnClick && !inlineCompact;
  const showTresJumpButton = Boolean(resourceJump && isTresResourcePath(currentPath));
  const jumpMatchedSheet = showTresJumpButton && resourceJump
    ? resourceJump.resolveSheet(currentPath)
    : null;

  return (
    <div
      ref={triggerRef}
      onClick={
        useSelectOnlyMode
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
        useSelectOnlyMode
          ? (e) => {
              e.stopPropagation();
              if (e.shiftKey || e.ctrlKey || e.metaKey) return;
              onTriggerClick?.();
              setOpen(true);
            }
          : undefined
      }
      className={`group/picker relative flex items-center w-full min-w-0 ${
        inlineCompact ? "gap-0.5" : "gap-1"
      }`}
    >
      {/* Real Thumbnail with Hover Preview (in inlineCompact mode, thumbnail sits inside trigger button) */}
      {!inlineCompact && isTexture && currentPath && (
        <ProjectImageThumb
          projectRoot={projectRoot}
          resPath={currentPath}
          size={compact ? 20 : 22}
          lazy={false}
          enablePreview={true}
          enableClickLightbox={!useSelectOnlyMode}
        />
      )}

      {useSelectOnlyMode ? (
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
          className={`flex items-center justify-start ${
            inlineCompact ? "gap-1 px-1" : compact ? "gap-1.5 px-1.5" : "gap-1.5 px-2"
          } flex-1 min-w-0 text-left rounded border ${fontCls} transition-all cursor-pointer ${hCls} ${
            currentPath
              ? `bg-[#2a2a2f] border-[#383840] ${valueTextCls} hover:border-[#4b4b56]`
              : inlineCompact
              ? "bg-[#212127] border-dashed border-[#34343e] text-[#71717a] hover:bg-[#282830] hover:border-[#4b4b58] hover:text-[#d4d4d8]"
              : compact
              ? "bg-transparent border-transparent text-[#71717a] opacity-0 group-hover/cell:opacity-100 focus:opacity-100 hover:bg-[#26262c] hover:border-[#34343c]"
              : "bg-[#2a2a2f] border-[#36363e] text-[#71717a] hover:border-[#4b4b56]"
          }`}
        >
          {inlineCompact && isTexture && currentPath && (
            <ProjectImageThumb
              projectRoot={projectRoot}
              resPath={currentPath}
              size={16}
              lazy={false}
              enablePreview={true}
              enableClickLightbox={false}
            />
          )}
          {!currentPath &&
            !inlineCompact &&
            (isTexture ? (
              <FileImage className="w-3.5 h-3.5 shrink-0 text-[#71717a]" />
            ) : (
              <FileCode2 className="w-3.5 h-3.5 shrink-0 text-[#71717a]" />
            ))}
          {currentPath &&
            !isTexture &&
            (leadingIndicator === "dot" ? (
              <span className="w-1.5 h-1.5 rounded-full shrink-0 bg-[#6ba587]" />
            ) : !inlineCompact ? (
              <FileCode2 className="w-3.5 h-3.5 shrink-0 text-[#8a8a96]" />
            ) : null)}
          <span className="truncate flex-1 min-w-0 text-left">
            {fileName || placeholder || (inlineCompact ? t("picker.selectEllipsis") : "")}
          </span>
        </button>
      )}

      {useSelectOnlyMode && (
        <button
          type="button"
          tabIndex={-1}
          data-no-cell-select="true"
          data-tooltip={currentPath ? t("picker.selectOrReplace") : t("picker.selectResource")}
          aria-label={currentPath ? t("picker.selectOrReplace") : t("picker.selectResource")}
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

      {showTresJumpButton && resourceJump && (
        <button
          type="button"
          tabIndex={-1}
          data-no-cell-select="true"
          aria-disabled={!jumpMatchedSheet}
          data-tooltip={
            jumpMatchedSheet
              ? t("grid.action.jumpToSheet", { name: jumpMatchedSheet.name })
              : t("grid.action.unmappedSheet")
          }
          aria-label={
            jumpMatchedSheet
              ? t("grid.action.jumpToSheet", { name: jumpMatchedSheet.name })
              : t("grid.action.unmappedSheet")
          }
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            e.currentTarget.blur();
            if (!jumpMatchedSheet) return;
            setOpen(false);
            if (document.activeElement instanceof HTMLElement) {
              document.activeElement.blur();
            }
            resourceJump.onJump(jumpMatchedSheet.id, currentPath);
          }}
          onDoubleClick={(e) => e.stopPropagation()}
          className={`p-0.5 rounded shrink-0 transition-colors ${
            jumpMatchedSheet
              ? "text-[#7ea1e8] hover:text-[#e4e4e7] hover:bg-[#303038] cursor-pointer"
              : "text-[#52525b] opacity-45 cursor-not-allowed"
          }`}
        >
          <ArrowUpRight className="w-3 h-3" />
        </button>
      )}

      {currentPath && clearButtonMode === "always" && (
        <button
          type="button"
          tabIndex={-1}
          data-no-cell-select="true"
          data-tooltip={t("common.clear")}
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

      {currentPath && clearButtonMode === "hover" && (
        <button
          type="button"
          tabIndex={-1}
          data-no-cell-select="true"
          data-tooltip={t("common.clear")}
          aria-label={t("common.clear")}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            e.currentTarget.blur();
            onTriggerClick?.();
            onSelect(null);
          }}
          onDoubleClick={(e) => e.stopPropagation()}
          className="absolute right-0.5 top-1/2 -translate-y-1/2 z-[2] p-0.5 rounded bg-[#2a2a2f]/95 text-[#8a8a96] hover:text-[#f4f4f5] hover:bg-[#363640] shadow-sm opacity-0 pointer-events-none group-hover/picker:opacity-100 group-hover/picker:pointer-events-auto focus:opacity-100 focus:pointer-events-auto transition-opacity cursor-pointer"
        >
          <X className="w-2.5 h-2.5" />
        </button>
      )}

      {open &&
        createPortal(
          <div
            ref={popoverRef}
            data-popover-open="true"
            data-owner-popover={ownerPopoverId}
            data-placement={pos.placement}
            style={{
              top: pos.top,
              left: pos.left,
              width: pos.width,
              height: pos.height,
              maxHeight: pos.height,
            }}
            className="fixed z-[60] rounded-md border border-[#3a3a42] bg-[#1e1e21] shadow-xl shadow-black/60 overflow-hidden overscroll-contain flex flex-col"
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
                    ? t("picker.searchSubClass")
                    : t("picker.searchTarget", {
                        target: resourceType || t("picker.projectFiles"),
                      })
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
                  className="text-[10px] px-1.5 py-0.5 rounded border shrink-0 bg-[#2a2a2f] border-[#383840] text-[#a1a1aa] hover:text-[#e4e4e7] flex items-center gap-1 whitespace-nowrap"
                >
                  <ArrowLeft className="w-2.5 h-2.5" />
                  {t("common.back")}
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
                  data-tooltip={t("picker.toggleFilterTooltip")}
                >
                  {showAllFiles ? t("common.all") : resourceType || t("common.filter")}
                </button>
              )}
            </div>

            {panelMode === "sub" && canCreateInlineSub ? (
              <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain py-1 flex flex-col bg-[#1e1e21]">
                {filteredSubChoices.length === 0 ? (
                  <div className="pl-[2.625rem] pr-2.5 py-1.5 min-h-[2.25rem] flex items-center text-left text-xs text-[#71717a] select-none shrink-0">
                    {t("picker.noMatchingClasses")}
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
                {currentPath && clearButtonMode !== "hidden" && (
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
                    <span>{t("common.clear")}</span>
                  </button>
                )}

                {candidates.length === 0 ? (
                  <div className="px-3 py-4 flex items-center justify-center text-center text-xs text-[#71717a] leading-relaxed select-none shrink-0">
                    {!showAllFiles &&
                    baseCandidates.length === 0 &&
                    resourceType &&
                    resourceType !== "Resource" ? (
                      <span>
                        {t("picker.noExternalOfTypeBefore")}{" "}
                        <span className="font-mono text-[#9494a2]">
                          {resourceType}
                        </span>{" "}
                        {t("picker.noExternalOfTypeAfter")}
                      </span>
                    ) : (
                      <span>{t("picker.noMatchingExternal")}</span>
                    )}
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
                      {t("picker.newInlineSubNamed", {
                        className: inlineSubResourceChoices[0],
                      })}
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
                      <span className="truncate">{t("picker.newInlineSub")}</span>
                    </span>
                    <span className="text-[10px] font-mono text-[#8a8a96] shrink-0 whitespace-nowrap">
                      {tPlural(
                        inlineSubResourceChoices.length,
                        "picker.classCountOne",
                        "picker.classCount"
                      )}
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
