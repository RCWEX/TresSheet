import React, { useEffect, useRef, useState } from "react";
import {
  FolderOpen,
  FolderX,
  Plus,
  RefreshCw,
  Settings2,
  Trash2,
} from "lucide-react";
import { GdProjectIndex } from "../godot/types";
import {
  clampSidebarWidth,
  resolveSheetDisplayName,
  SheetConfig,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
} from "../types/workspace";
import { usePointerAxisReorder } from "../hooks/usePointerListReorder";
import {
  ContextMenu,
  ContextMenuHeader,
  ContextMenuItem,
  ContextMenuSeparator,
} from "./ContextMenu";
import { useI18n } from "../i18n";

interface SidebarProps {
  projectRoot: string | null;
  projectName: string;
  index: GdProjectIndex | null;
  sheets: SheetConfig[];
  activeSheetId: string | null;
  dirtyCountBySheet: Record<string, number>;
  rowCountBySheet: Record<string, number>;
  scanning: boolean;
  width: number;
  onResizeWidth: (nextWidth: number) => void;
  onPickProject: () => void;
  onRefreshProject: () => void;
  onCloseProject: () => void;
  onSelectSheet: (sheetId: string) => void;
  onAddSheet: () => void;
  onEditSheet: (sheet: SheetConfig) => void;
  onRenameSheet: (sheetId: string, nextName: string) => void;
  onDeleteSheet: (sheetId: string) => void;
  onReorderSheets: (fromIdx: number, toIdx: number) => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  projectRoot,
  projectName,
  index,
  sheets,
  activeSheetId,
  dirtyCountBySheet,
  rowCountBySheet,
  scanning,
  width,
  onResizeWidth,
  onPickProject,
  onRefreshProject,
  onCloseProject,
  onSelectSheet,
  onAddSheet,
  onEditSheet,
  onRenameSheet,
  onDeleteSheet,
  onReorderSheets,
}) => {
  const { t, tPlural } = useI18n();
  const [renaming, setRenaming] = useState<{
    sheetId: string;
    draft: string;
  } | null>(null);
  const [sheetContextMenu, setSheetContextMenu] = useState<{
    x: number;
    y: number;
    sheet: SheetConfig;
  } | null>(null);
  const [projectContextMenu, setProjectContextMenu] = useState<{
    x: number;
    y: number;
  } | null>(null);

  const sheetListRef = useRef<HTMLDivElement>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const sheetReorder = usePointerAxisReorder({
    itemCount: sheets.length,
    axis: "vertical",
    thresholdPx: 5,
    scrollContainerRef: sheetListRef,
    onReorder: onReorderSheets,
  });

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
    };
  }, []);

  const handleStartResize = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    resizeCleanupRef.current?.();

    const startX = e.clientX;
    const startWidth = clampSidebarWidth(width);
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const onMove = (me: MouseEvent) => {
      const next = clampSidebarWidth(startWidth + (me.clientX - startX));
      onResizeWidth(next);
    };
    const cleanup = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", cleanup);
      window.removeEventListener("blur", cleanup);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      resizeCleanupRef.current = null;
    };
    resizeCleanupRef.current = cleanup;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", cleanup);
    window.addEventListener("blur", cleanup);
  };

  const isAnySheetDragging = sheetReorder.draggingIdx !== null;

  useEffect(() => {
    if (isAnySheetDragging) {
      setSheetContextMenu(null);
      setProjectContextMenu(null);
    }
  }, [isAnySheetDragging]);

  useEffect(() => {
    if (!sheetContextMenu && !projectContextMenu) return;
    const close = () => {
      setSheetContextMenu(null);
      setProjectContextMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", close);
    };
  }, [sheetContextMenu, projectContextMenu]);

  const resourceClassCount = index
    ? Object.values(index.classes).filter((c) => c.isResource).length
    : 0;
  const enumCount = index ? Object.keys(index.enums).length : 0;

  const commitRename = () => {
    if (!renaming) return;
    const targetSheet = sheets.find((s) => s.id === renaming.sheetId);
    if (targetSheet) {
      onRenameSheet(
        renaming.sheetId,
        resolveSheetDisplayName(renaming.draft, targetSheet.className)
      );
    }
    setRenaming(null);
  };

  const clampedWidth = clampSidebarWidth(width);

  return (
    <aside
      style={{
        width: clampedWidth,
        minWidth: SIDEBAR_MIN_WIDTH,
        maxWidth: SIDEBAR_MAX_WIDTH,
      }}
      className="relative h-full border-r border-[#303036] bg-[#1e1e21] flex flex-col shrink-0 select-none overflow-hidden"
    >
      {/* Right-edge Drag Resize Handle */}
      <div
        data-no-drag
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={handleStartResize}
        className="absolute top-0 right-0 w-1.5 h-full cursor-col-resize hover:bg-[#5c85d6]/50 transition-colors z-20"
      />
      {/* Compact Top Project Card (Fixed 3-row geometry across empty/scanning/loaded for zero layout shift) */}
      <div className="px-2 pt-2.5 pb-2.5 border-b border-[#303036]">
        <div
          role="button"
          tabIndex={0}
          onClick={onPickProject}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onPickProject();
            }
          }}
          onContextMenu={(e) => {
            if (!projectRoot) return;
            e.preventDefault();
            e.stopPropagation();
            setSheetContextMenu(null);
            setProjectContextMenu({ x: e.clientX, y: e.clientY });
          }}
          data-tooltip={projectRoot ?? undefined}
          className="w-full rounded-md border border-[#303036] bg-[#242428] hover:bg-[#2a2a2f] px-2 py-2 text-left transition-colors overflow-hidden cursor-pointer focus:outline-none focus:border-[#5c85d6]/70"
        >
          <div className="h-[18px] flex items-center gap-1.5 min-w-0">
            <FolderOpen className="w-3.5 h-3.5 text-[#a1a1aa] shrink-0" />
            <span className="text-xs leading-4 font-medium text-[#e4e4e7] truncate flex-1 min-w-0">
              {projectRoot ? projectName : t("sidebar.selectProject")}
            </span>
            {projectRoot && (
              <button
                type="button"
                disabled={scanning}
                onClick={(e) => {
                  e.stopPropagation();
                  onRefreshProject();
                }}
                onKeyDown={(e) => e.stopPropagation()}
                data-tooltip={t("sidebar.refreshProject")}
                aria-label={t("sidebar.refreshProject")}
                className="p-0.5 -mr-0.5 rounded text-[#a1a1aa] hover:text-[#f4f4f5] hover:bg-[#35353d] transition-colors disabled:opacity-40 shrink-0"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${scanning ? "animate-spin text-[#5c85d6]" : ""}`}
                />
              </button>
            )}
          </div>
          <div
            aria-hidden={!projectRoot}
            className="mt-1 h-[15px] text-[11px] leading-[15px] text-[#71717a] truncate font-mono"
          >
            {projectRoot ?? "\u00A0"}
          </div>
          <div
            aria-hidden={!index}
            className="mt-1 h-[15px] text-[11px] leading-[15px] text-[#8a8a95] tabular-nums truncate"
          >
            {index
              ? t(
                  resourceClassCount === 1 && enumCount === 1
                    ? "sidebar.projectStatsOneEach"
                    : resourceClassCount === 1
                    ? "sidebar.projectStatsOneClass"
                    : enumCount === 1
                    ? "sidebar.projectStatsOneEnum"
                    : "sidebar.projectStats",
                  { classes: resourceClassCount, enums: enumCount }
                )
              : "\u00A0"}
          </div>
        </div>
      </div>

      {/* Sheet Section Header */}
      <div className="px-2.5 pt-2.5 pb-1.5 flex items-center justify-between gap-1 min-w-0">
        <span className="text-[11px] font-medium text-[#8a8a95] whitespace-nowrap truncate min-w-0">
          {t("sidebar.sheetsTitle", { count: sheets.length })}
        </span>
        <button
          type="button"
          disabled={!projectRoot || !index}
          onClick={onAddSheet}
          className="px-1.5 py-0.5 rounded bg-[#2a2a2f] border border-[#383840] text-[#d4d4d8] hover:bg-[#323239] hover:text-white text-[11px] font-medium flex items-center gap-0.5 whitespace-nowrap shrink-0 disabled:opacity-40 transition-colors"
        >
          <Plus className="w-3 h-3 shrink-0" />
          {t("sidebar.newSheet")}
        </button>
      </div>

      {/* Sheet List — Pointer Events drag-to-reorder + zero hover jitter + double-click rename + context menu */}
      <div
        ref={sheetListRef}
        className="flex-1 overflow-y-auto overflow-x-hidden px-2 pb-3 flex flex-col gap-0.5"
      >
        {sheets.map((sheet, idx) => {
          const active = sheet.id === activeSheetId;
          const dirtyCount = dirtyCountBySheet[sheet.id] ?? 0;
          const rowCount = rowCountBySheet[sheet.id];
          const isRenaming = renaming?.sheetId === sheet.id;
          const isDragging = sheetReorder.draggingIdx === idx;
          const showDropBefore =
            sheetReorder.draggingIdx !== null &&
            sheetReorder.overIdx === idx &&
            sheetReorder.overIdx < sheetReorder.draggingIdx;
          const showDropAfter =
            sheetReorder.draggingIdx !== null &&
            sheetReorder.overIdx === idx &&
            sheetReorder.overIdx > sheetReorder.draggingIdx;

          return (
            <div
              key={sheet.id}
              ref={sheetReorder.setItemRef(idx)}
              onPointerDown={(e) => {
                if (isRenaming) return;
                sheetReorder.startDrag(idx, e);
              }}
              onClick={() => onSelectSheet(sheet.id)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                setRenaming({ sheetId: sheet.id, draft: sheet.name });
              }}
              onContextMenu={(e) => {
                if (isRenaming || isAnySheetDragging) return;
                e.preventDefault();
                e.stopPropagation();
                setProjectContextMenu(null);
                setSheetContextMenu({
                  x: e.clientX,
                  y: e.clientY,
                  sheet,
                });
              }}
              className={`group relative w-full rounded-md pl-2.5 pr-1.5 py-2 transition-[background-color,color,opacity] overflow-hidden ${
                isAnySheetDragging ? "cursor-grabbing" : "cursor-pointer"
              } ${isDragging ? "opacity-45" : ""} ${
                active
                  ? "bg-[#28282e] text-[#f4f4f5]"
                  : isAnySheetDragging
                  ? "bg-transparent text-[#c4c4cc]"
                  : "bg-transparent hover:bg-[#25252a] text-[#c4c4cc]"
              }`}
            >
              {showDropBefore && (
                <span className="pointer-events-none absolute left-1 right-1 top-0 h-[2px] rounded-full bg-[#5c85d6] shadow-[0_0_6px_rgba(92,133,214,0.75)] z-10" />
              )}
              {showDropAfter && (
                <span className="pointer-events-none absolute left-1 right-1 bottom-0 h-[2px] rounded-full bg-[#5c85d6] shadow-[0_0_6px_rgba(92,133,214,0.75)] z-10" />
              )}

              {active && (
                <span className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-r bg-[#5c85d6]" />
              )}

              <div className="flex items-center gap-1.5 min-w-0">
                {isRenaming && renaming ? (
                  <input
                    autoFocus
                    value={renaming.draft}
                    placeholder={sheet.className}
                    onClick={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                    onChange={(e) =>
                      setRenaming({ ...renaming, draft: e.target.value })
                    }
                    onBlur={commitRename}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        commitRename();
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        setRenaming(null);
                      }
                    }}
                    className="flex-1 min-w-0 h-5 px-1.5 rounded bg-[#2a2a2f] border border-[#5c85d6] text-xs text-left text-[#f4f4f5] placeholder-[#71717a]"
                  />
                ) : (
                  <>
                    <span className="text-xs font-medium truncate flex-1 min-w-0">
                      {sheet.name}
                    </span>

                    {dirtyCount > 0 && (
                      <span
                        data-tooltip={t("sidebar.unsavedCount", { count: dirtyCount })}
                        className="w-1.5 h-1.5 rounded-full bg-[#d99b43] shrink-0"
                      />
                    )}

                    {/* Fixed-width right slot: row count swaps in-place with edit/delete icons on hover */}
                    <div className="relative w-[52px] h-5 shrink-0 flex items-center justify-end">
                      <span
                        className={`text-[11px] text-[#71717a] tabular-nums whitespace-nowrap transition-opacity duration-100 pointer-events-none truncate ${
                          isAnySheetDragging ? "" : "group-hover:opacity-0"
                        }`}
                      >
                        {rowCount !== undefined
                          ? tPlural(rowCount, "sidebar.rowCountOne", "sidebar.rowCount")
                          : ""}
                      </span>
                      <div
                        className={`absolute inset-0 flex items-center justify-end gap-0.5 opacity-0 pointer-events-none transition-opacity duration-100 ${
                          isAnySheetDragging
                            ? ""
                            : "group-hover:opacity-100 group-hover:pointer-events-auto"
                        }`}
                      >
                        <button
                          type="button"
                          data-tooltip={t("common.edit")}
                          onClick={(e) => {
                            e.stopPropagation();
                            onEditSheet(sheet);
                          }}
                          className="p-1 rounded text-[#a1a1aa] hover:text-[#f4f4f5] hover:bg-[#35353d]"
                        >
                          <Settings2 className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          data-tooltip={t("common.remove")}
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteSheet(sheet.id);
                          }}
                          className="p-1 rounded text-[#a1a1aa] hover:text-[#e57373] hover:bg-[#35353d]"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>

              <div className="mt-0.5 flex items-center justify-between gap-2 text-[10px] font-mono text-[#71717a] min-w-0">
                <span className="truncate min-w-0">{sheet.className}</span>
                <span className="truncate max-w-[46%] text-right shrink-0">
                  {sheet.dirRelPath || "/"}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Loaded Project Card Context Menu */}
      {projectContextMenu && projectRoot && (
        <ContextMenu x={projectContextMenu.x} y={projectContextMenu.y}>
          <ContextMenuItem
            icon={<FolderOpen className="w-3 h-3" />}
            onClick={() => {
              setProjectContextMenu(null);
              onPickProject();
            }}
          >
            {t("sidebar.switchProject")}
          </ContextMenuItem>
          <ContextMenuItem
            icon={<RefreshCw className="w-3 h-3" />}
            disabled={scanning}
            onClick={() => {
              setProjectContextMenu(null);
              onRefreshProject();
            }}
          >
            {t("sidebar.refreshProject")}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            danger
            icon={<FolderX className="w-3 h-3" />}
            onClick={() => {
              setProjectContextMenu(null);
              onCloseProject();
            }}
          >
            {t("sidebar.closeProject")}
          </ContextMenuItem>
        </ContextMenu>
      )}

      {/* Sheet Mapping Entry Context Menu */}
      {sheetContextMenu && (
        <ContextMenu x={sheetContextMenu.x} y={sheetContextMenu.y}>
          <ContextMenuHeader>{sheetContextMenu.sheet.name}</ContextMenuHeader>
          <ContextMenuItem
            icon={<Settings2 className="w-3 h-3" />}
            onClick={() => {
              onEditSheet(sheetContextMenu.sheet);
              setSheetContextMenu(null);
            }}
          >
            {t("common.edit")}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            danger
            icon={<Trash2 className="w-3 h-3" />}
            onClick={() => {
              onDeleteSheet(sheetContextMenu.sheet.id);
              setSheetContextMenu(null);
            }}
          >
            {t("common.delete")}
          </ContextMenuItem>
        </ContextMenu>
      )}
    </aside>
  );
};
