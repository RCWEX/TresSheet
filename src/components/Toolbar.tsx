import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowDownAZ,
  ArrowLeftRight,
  Check,
  ChevronDown,
  Eye,
  Filter,
  Languages,
  PanelLeftClose,
  PanelLeftOpen,
  Redo2,
  Search,
  SlidersHorizontal,
  Undo2,
  X,
  ZoomIn,
} from "lucide-react";
import {
  ColWidthPreset,
  DisplaySettings,
  RowDensity,
  SortMode,
  TableViewMode,
} from "../types/workspace";
import { UiLocale, useI18n } from "../i18n";
import { UiLanguageSwitcher } from "./UiLanguageSwitcher";

export type { SortMode };

export const ZOOM_STEPS = [0.8, 0.9, 1.0, 1.1, 1.25, 1.4, 1.5, 1.6];
const FONT_SIZES = [11, 12, 13, 14, 15, 16];

interface ToolbarProps {
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  sheetName: string;
  className: string;
  viewMode: TableViewMode;
  onToggleViewMode: () => void;
  fileSearchQuery: string;
  onFileSearchChange: (q: string) => void;
  fieldSearchQuery: string;
  onFieldSearchChange: (q: string) => void;
  fieldSearchGroupOnly: boolean;
  onToggleFieldSearchGroupOnly: () => void;
  subDirFilter: string;
  subDirOptions: string[];
  onSubDirFilterChange: (dir: string) => void;
  sortMode: SortMode;
  onSortModeChange: (mode: SortMode) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  uiScale: number;
  onUiScaleChange: (scale: number) => void;
  displaySettings: DisplaySettings;
  onDisplaySettingsChange: (patch: Partial<DisplaySettings>) => void;
  totalDirtyCount: number;
  onOpenDiffModal: () => void;
  availableLocales?: string[];
  activeLocale?: string | null;
  onActiveLocaleChange?: (locale: string | null) => void;
  onUiLanguageChange?: (next: UiLocale) => void;
}

export const Toolbar: React.FC<ToolbarProps> = ({
  sidebarCollapsed,
  onToggleSidebar,
  sheetName,
  className,
  viewMode,
  onToggleViewMode,
  fileSearchQuery,
  onFileSearchChange,
  fieldSearchQuery,
  onFieldSearchChange,
  fieldSearchGroupOnly,
  onToggleFieldSearchGroupOnly,
  subDirFilter,
  subDirOptions,
  onSubDirFilterChange,
  sortMode,
  onSortModeChange,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  uiScale,
  onUiScaleChange,
  displaySettings,
  onDisplaySettingsChange,
  totalDirtyCount,
  onOpenDiffModal,
  availableLocales = [],
  activeLocale = null,
  onActiveLocaleChange,
  onUiLanguageChange,
}) => {
  const { t } = useI18n();
  const [displayMenuOpen, setDisplayMenuOpen] = useState(false);
  const displayBtnRef = useRef<HTMLButtonElement>(null);
  const displayPopRef = useRef<HTMLDivElement>(null);
  const [localeMenuOpen, setLocaleMenuOpen] = useState(false);
  const localeBtnRef = useRef<HTMLButtonElement>(null);
  const localePopRef = useRef<HTMLDivElement>(null);
  const [localePopPos, setLocalePopPos] = useState({
    top: 44,
    left: 0,
    minWidth: 92,
  });
  const fileSearchInputRef = useRef<HTMLInputElement>(null);
  const fieldSearchInputRef = useRef<HTMLInputElement>(null);
  const [popPos, setPopPos] = useState({ top: 44, left: 0 });

  useLayoutEffect(() => {
    if (!localeMenuOpen || !localeBtnRef.current) return;
    const updateLocalePos = () => {
      if (!localeBtnRef.current) return;
      const r = localeBtnRef.current.getBoundingClientRect();
      const viewportW =
        document.documentElement.clientWidth || window.innerWidth;
      const left = Math.max(8, Math.min(r.left, viewportW - Math.max(r.width, 120) - 8));
      setLocalePopPos({
        top: r.bottom + 4,
        left,
        minWidth: Math.round(r.width),
      });
    };
    updateLocalePos();
    window.addEventListener("resize", updateLocalePos);
    return () => window.removeEventListener("resize", updateLocalePos);
  }, [localeMenuOpen]);

  useEffect(() => {
    if (!localeMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (
        localePopRef.current &&
        !localePopRef.current.contains(e.target as Node) &&
        localeBtnRef.current &&
        !localeBtnRef.current.contains(e.target as Node)
      ) {
        setLocaleMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setLocaleMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [localeMenuOpen]);

  useEffect(() => {
    if (availableLocales.length === 0 && localeMenuOpen) {
      setLocaleMenuOpen(false);
    }
  }, [availableLocales.length, localeMenuOpen]);

  useEffect(() => {
    if (!displayMenuOpen) return;
    if (displayBtnRef.current) {
      const r = displayBtnRef.current.getBoundingClientRect();
      const width = 276;
      const left = Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8));
      setPopPos({ top: r.bottom + 6, left });
    }
    const onDown = (e: MouseEvent) => {
      if (
        displayPopRef.current &&
        !displayPopRef.current.contains(e.target as Node) &&
        displayBtnRef.current &&
        !displayBtnRef.current.contains(e.target as Node)
      ) {
        setDisplayMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDisplayMenuOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [displayMenuOpen]);

  const segBtnCls = (active: boolean) =>
    `flex-1 h-6 px-1 rounded text-[11px] font-medium whitespace-nowrap transition-colors ${
      active
        ? "bg-[#2c3140] text-[#dce5f7] border border-[#5c85d6]/60"
        : "bg-[#242429] text-[#a1a1aa] border border-[#32323a] hover:text-[#e4e4e7] hover:bg-[#2a2a31]"
    }`;

  return (
    <header className="w-full min-w-0 h-11 pl-[7px] pr-2.5 border-b border-[#303036] bg-[#1e1e21] flex items-center gap-1.5 shrink-0 select-none overflow-hidden">
      {/* Left Cluster: Square corner-inset Sidebar Toggle + tight symmetric divider + prominent Sheet Title */}
      <div className="flex items-center min-w-0 shrink mr-5">
        <button
          type="button"
          onClick={onToggleSidebar}
          data-tooltip={sidebarCollapsed ? t("toolbar.expandSidebar") : t("toolbar.collapseSidebar")}
          aria-label={sidebarCollapsed ? t("toolbar.expandSidebar") : t("toolbar.collapseSidebar")}
          aria-pressed={!sidebarCollapsed}
          className="h-7 w-7 rounded-md bg-transparent hover:bg-[#2c2c34] active:bg-[#32323b] border border-transparent hover:border-[#3c3c46] text-[#9a9aa6] hover:text-[#f4f4f5] flex items-center justify-center shrink-0 transition-colors"
        >
          {sidebarCollapsed ? (
            <PanelLeftOpen className="w-4 h-4" />
          ) : (
            <PanelLeftClose className="w-4 h-4" />
          )}
        </button>

        {/* Button has 6px internal icon padding on the right -> +2px margin = 8px visual gap; 8px (mr-2) on right -> symmetric 8px */}
        <div className="h-4 w-px bg-[#303036] ml-[2px] mr-2 shrink-0" />

        {/* Sheet Title — relaxed line-height prevents descender clipping (g/y/p/q/j) */}
        <div className="flex items-center gap-2 min-w-0 shrink">
          <span
            className="text-[15px] font-bold tracking-[-0.01em] leading-[1.4] text-[#f4f4f5] truncate"
            data-tooltip={sheetName === className ? sheetName : `${sheetName} (${className})`}
          >
            {sheetName}
          </span>
          {sheetName.trim() !== className.trim() && (
            <span className="hidden xl:inline-block text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#27272c] text-[#a1a1aa] border border-[#33333a] shrink-0">
              {className}
            </span>
          )}
        </div>
      </div>

      {/* Dual Independent Compact Search Inputs (Fixed order: Property/# left, File right, equal width) */}
      <div className="flex items-center gap-1.5 flex-1 min-w-[162px] max-w-[326px]">
        {/* Property / Group Search with inline '#' toggle */}
        <div className="flex items-center gap-1 bg-[#26262b] border border-[#32323a] rounded pl-2 pr-1 h-7 flex-1 basis-0 min-w-[78px] max-w-[160px] focus-within:border-[#5c85d6]/70 transition-colors">
          <Search className="w-3.5 h-3.5 text-[#71717a] shrink-0" />
          <input
            ref={fieldSearchInputRef}
            value={fieldSearchQuery}
            onChange={(e) => onFieldSearchChange(e.target.value)}
            placeholder={fieldSearchGroupOnly ? t("toolbar.searchGroupPlaceholder") : t("toolbar.searchFieldPlaceholder")}
            className="w-full min-w-0 bg-transparent text-xs text-[#e4e4e7] placeholder-[#71717a] outline-none"
          />
          {fieldSearchQuery && (
            <button
              type="button"
              onClick={() => {
                onFieldSearchChange("");
                fieldSearchInputRef.current?.focus();
              }}
              data-tooltip={t("common.clear")}
              aria-label={t("toolbar.clearFieldSearch")}
              className="p-0.5 rounded text-[#71717a] hover:text-[#e4e4e7] hover:bg-[#32323a] shrink-0 transition-colors"
            >
              <X className="w-3 h-3" />
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              onToggleFieldSearchGroupOnly();
              fieldSearchInputRef.current?.focus();
            }}
            aria-pressed={fieldSearchGroupOnly}
            data-tooltip={t("toolbar.matchGroupsOnly")}
            className={`h-[18px] w-[18px] rounded-[3px] text-[11px] font-mono font-semibold leading-none flex items-center justify-center shrink-0 transition-colors border ${
              fieldSearchGroupOnly
                ? "bg-[#2c3b59] border-[#5c85d6]/80 text-[#a5c4ff]"
                : "bg-transparent border-transparent text-[#8a8a96] hover:text-[#e4e4e7] hover:bg-[#32323a]"
            }`}
          >
            #
          </button>
        </div>

        {/* File Search (adjacent to directory/sort selectors on the right) */}
        <div className="flex items-center gap-1 bg-[#26262b] border border-[#32323a] rounded px-2 h-7 flex-1 basis-0 min-w-[78px] max-w-[160px] focus-within:border-[#5c85d6]/70 transition-colors">
          <Search className="w-3.5 h-3.5 text-[#71717a] shrink-0" />
          <input
            ref={fileSearchInputRef}
            value={fileSearchQuery}
            onChange={(e) => onFileSearchChange(e.target.value)}
            placeholder={t("toolbar.searchFilePlaceholder")}
            className="w-full min-w-0 bg-transparent text-xs text-[#e4e4e7] placeholder-[#71717a] outline-none"
          />
          {fileSearchQuery && (
            <button
              type="button"
              onClick={() => {
                onFileSearchChange("");
                fileSearchInputRef.current?.focus();
              }}
              data-tooltip={t("common.clear")}
              aria-label={t("toolbar.clearFileSearch")}
              className="p-0.5 rounded text-[#71717a] hover:text-[#e4e4e7] hover:bg-[#32323a] shrink-0 transition-colors"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* Optional Subdir Filter */}
      {subDirOptions.length > 1 && (
        <div className="hidden sm:flex items-center gap-1 bg-[#26262b] border border-[#32323a] rounded px-1.5 h-7 shrink min-w-0 max-w-[110px]">
          <Filter className="w-3 h-3 text-[#71717a] shrink-0" />
          <select
            value={subDirFilter}
            onChange={(e) => onSubDirFilterChange(e.target.value)}
            className="bg-transparent text-xs text-[#d4d4d8] cursor-pointer min-w-0 truncate"
          >
            <option value="__ALL__" className="bg-[#242428] text-[#e4e4e7]">
              {t("toolbar.allDirs")}
            </option>
            {subDirOptions.map((d) => (
              <option key={d} value={d} className="bg-[#242428] text-[#e4e4e7]">
                {d || t("toolbar.rootDir")}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Sort Selector */}
      <div className="flex items-center gap-1 bg-[#26262b] border border-[#32323a] rounded px-1.5 h-7 shrink-0">
        <ArrowDownAZ className="w-3 h-3 text-[#71717a] shrink-0" />
        <select
          value={sortMode}
          onChange={(e) => onSortModeChange(e.target.value as SortMode)}
          className="bg-transparent text-xs text-[#d4d4d8] cursor-pointer"
        >
          <option value="path_asc" className="bg-[#242428] text-[#e4e4e7]">
            {t("toolbar.sort.path")}
          </option>
          <option value="name_asc" className="bg-[#242428] text-[#e4e4e7]">
            A→Z
          </option>
          <option value="name_desc" className="bg-[#242428] text-[#e4e4e7]">
            Z→A
          </option>
          <option value="dirty_first" className="bg-[#242428] text-[#e4e4e7]">
            {t("toolbar.sort.dirty")}
          </option>
          <option value="custom" className="bg-[#242428] text-[#e4e4e7]">
            {t("toolbar.sort.custom")}
          </option>
        </select>
      </div>

      {/* Optional Localization Language Switcher (zero-presence when project has no localization CSV) */}
      {availableLocales.length > 0 && onActiveLocaleChange && (
        <button
          ref={localeBtnRef}
          type="button"
          aria-label={t("toolbar.locSwitcherLabel")}
          aria-haspopup="listbox"
          aria-expanded={localeMenuOpen}
          onClick={() => {
            setDisplayMenuOpen(false);
            setLocaleMenuOpen((v) => !v);
          }}
          data-tooltip={
            activeLocale
              ? t("toolbar.locActiveTooltip", { locale: activeLocale })
              : t("toolbar.locInactiveTooltip")
          }
          className={`w-[92px] h-7 px-1.5 rounded border text-xs flex items-center gap-1 shrink-0 transition-colors cursor-pointer ${
            activeLocale
              ? "bg-[#252c3b] border-[#5c85d6]/65 text-[#dce5f7] hover:bg-[#2a3244]"
              : localeMenuOpen
              ? "bg-[#2a2a31] border-[#5c85d6]/60 text-[#e4e4e7]"
              : "bg-[#26262b] border-[#32323a] text-[#d4d4d8] hover:bg-[#2b2b32] hover:border-[#3e3e48]"
          }`}
        >
          <Languages
            className={`w-3.5 h-3.5 shrink-0 ${
              activeLocale ? "text-[#7ea1e8]" : "text-[#71717a]"
            }`}
          />
          <span className="flex-1 min-w-0 truncate text-left font-mono text-[11.5px]">
            {activeLocale ?? "Key"}
          </span>
          <ChevronDown
            className={`w-3 h-3 shrink-0 transition-transform ${
              activeLocale ? "text-[#8ca8df]" : "text-[#71717a]"
            } ${localeMenuOpen ? "rotate-180" : ""}`}
          />
        </button>
      )}

      {/* Right Control Cluster — strictly shrink-0 so never clipped at 125%~160% zoom */}
      <div className="flex items-center gap-1 ml-auto shrink-0">
        {/* Row/Column Transpose Toggle */}
        <button
          type="button"
          onClick={onToggleViewMode}
          data-tooltip={viewMode === "transposed" ? t("toolbar.switchToClassic") : t("toolbar.switchToTransposed")}
          className="h-7 px-2 rounded border text-xs flex items-center gap-1 transition-colors shrink-0 whitespace-nowrap bg-[#2a2c35] border-[#5c85d6]/50 text-[#d4d8e8] hover:bg-[#313440] hover:border-[#5c85d6]/70 hover:text-[#eef1fa]"
        >
          <ArrowLeftRight className="w-3.5 h-3.5 shrink-0" />
          <span className="whitespace-nowrap">
            {viewMode === "transposed" ? t("toolbar.viewTransposed") : t("toolbar.viewClassic")}
          </span>
        </button>

        {/* Undo / Redo */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            disabled={!canUndo}
            onClick={onUndo}
            data-tooltip={t("toolbar.undo")}
            className="h-7 w-6 rounded flex items-center justify-center text-[#c4c4cc] hover:bg-[#2a2a2f] disabled:opacity-30 transition-colors"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!canRedo}
            onClick={onRedo}
            data-tooltip={t("toolbar.redo")}
            className="h-7 w-6 rounded flex items-center justify-center text-[#c4c4cc] hover:bg-[#2a2a2f] disabled:opacity-30 transition-colors"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Display Settings Popover Trigger */}
        <button
          ref={displayBtnRef}
          type="button"
          onClick={() => setDisplayMenuOpen((v) => !v)}
          data-tooltip={t("toolbar.displaySettings")}
          className={`h-7 px-2 rounded border text-xs flex items-center gap-1 transition-colors shrink-0 whitespace-nowrap ${
            displayMenuOpen
              ? "bg-[#2c3140] border-[#5c85d6]/60 text-[#dce5f7]"
              : "bg-[#26262b] border-[#32323a] text-[#c4c4cc] hover:text-[#e4e4e7] hover:bg-[#2c2c33]"
          }`}
        >
          <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
          <span className="hidden 2xl:inline whitespace-nowrap">{t("toolbar.displayShort")}</span>
        </button>

        {/* Native WebView Zoom */}
        <div
          className="flex items-center gap-1 bg-[#26262b] border border-[#32323a] rounded px-1.5 h-7 shrink-0"
          data-tooltip={t("toolbar.zoomTooltip")}
        >
          <ZoomIn className="w-3 h-3 text-[#71717a] shrink-0" />
          <select
            value={uiScale}
            onChange={(e) => onUiScaleChange(parseFloat(e.target.value))}
            className="bg-transparent text-xs font-mono tabular-nums leading-none text-[#d4d4d8] cursor-pointer"
          >
            {ZOOM_STEPS.map((s) => (
              <option key={s} value={s} className="bg-[#242428] text-[#e4e4e7]">
                {Math.round(s * 100)}%
              </option>
            ))}
          </select>
        </div>

        {/* Preview Diff & Save */}
        <button
          type="button"
          disabled={totalDirtyCount === 0}
          onClick={onOpenDiffModal}
          data-tooltip={t("toolbar.saveTooltip")}
          className={`h-7 px-2.5 rounded text-xs font-medium flex items-center gap-1 transition-colors shrink-0 whitespace-nowrap ${
            totalDirtyCount > 0
              ? "bg-[#5c85d6] hover:bg-[#6b91dd] text-white"
              : "bg-[#26262b] border border-[#32323a] text-[#71717a] cursor-not-allowed"
          }`}
        >
          <Eye className="w-3.5 h-3.5 shrink-0" />
          <span className="tabular-nums whitespace-nowrap">
            {t("common.save")}{totalDirtyCount > 0 ? ` (${totalDirtyCount})` : ""}
          </span>
        </button>
      </div>

      {/* Localization Language Dropdown Popover */}
      {localeMenuOpen &&
        availableLocales.length > 0 &&
        onActiveLocaleChange &&
        createPortal(
          <div
            ref={localePopRef}
            role="listbox"
            aria-label={t("toolbar.locSelectLabel")}
            data-popover-open="true"
            style={{
              top: localePopPos.top,
              left: localePopPos.left,
              minWidth: localePopPos.minWidth,
            }}
            className="fixed z-50 w-max max-w-[240px] max-h-[280px] overflow-y-auto rounded-md border border-[#3a3a42] bg-[#1e1e21] shadow-xl shadow-black/65 py-1 select-none ts-thin-scrollbar"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              role="option"
              aria-selected={activeLocale === null}
              onClick={() => {
                onActiveLocaleChange(null);
                setLocaleMenuOpen(false);
              }}
              className={`w-full px-2.5 py-1.5 text-left text-xs flex items-center justify-between gap-3 whitespace-nowrap transition-colors cursor-pointer ${
                activeLocale === null
                  ? "bg-[#2b2f3a] text-[#f4f4f5] font-medium"
                  : "text-[#d4d4d8] hover:bg-[#2a2a31]"
              }`}
            >
              <span className="font-mono">Key</span>
              {activeLocale === null && (
                <Check className="w-3 h-3 text-[#7ea1e8] shrink-0" />
              )}
            </button>
            <div className="my-1 border-t border-[#2d2d34]" />
            {availableLocales.map((loc) => {
              const selected = activeLocale === loc;
              return (
                <button
                  key={loc}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => {
                    onActiveLocaleChange(loc);
                    setLocaleMenuOpen(false);
                  }}
                  className={`w-full px-2.5 py-1.5 text-left text-xs flex items-center justify-between gap-3 whitespace-nowrap transition-colors cursor-pointer ${
                    selected
                      ? "bg-[#2b2f3a] text-[#f4f4f5] font-medium"
                      : "text-[#d4d4d8] hover:bg-[#2a2a31]"
                  }`}
                >
                  <span className="font-mono">{loc}</span>
                  {selected && (
                    <Check className="w-3 h-3 text-[#7ea1e8] shrink-0" />
                  )}
                </button>
              );
            })}
          </div>,
          document.body
        )}

      {/* Display Settings Popover */}
      {displayMenuOpen &&
        createPortal(
          <div
            ref={displayPopRef}
            data-popover-open="true"
            style={{ top: popPos.top, left: popPos.left, width: 276 }}
            className="fixed z-50 rounded-md border border-[#3a3a42] bg-[#1e1e21] shadow-2xl shadow-black/60 p-3 flex flex-col gap-3 select-none"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-[#303036]">
              <span className="text-xs font-semibold text-[#e4e4e7] whitespace-nowrap">
                {t("display.title")}
              </span>
              <UiLanguageSwitcher onChange={onUiLanguageChange} />
            </div>

            {/* Font Size */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-[11px] text-[#a1a1aa]">
                <span>{t("display.fontSize")}</span>
                <span className="font-mono tabular-nums text-[#d4d4d8]">
                  {displaySettings.fontSize}px
                </span>
              </div>
              <div className="grid grid-cols-6 gap-1">
                {FONT_SIZES.map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => onDisplaySettingsChange({ fontSize: sz })}
                    className={`${segBtnCls(displaySettings.fontSize === sz)} font-mono tabular-nums`}
                  >
                    {sz}
                  </button>
                ))}
              </div>
            </div>

            {/* Row Density */}
            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] text-[#a1a1aa]">{t("display.rowDensity")}</span>
              <div className="flex gap-1">
                {(
                  [
                    ["compact", t("display.density.compact")],
                    ["standard", t("display.density.standard")],
                    ["relaxed", t("display.density.relaxed")],
                  ] as [RowDensity, string][]
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => onDisplaySettingsChange({ rowDensity: key })}
                    className={segBtnCls(displaySettings.rowDensity === key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* Default Column Width Preset */}
            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] text-[#a1a1aa]">{t("display.colWidth")}</span>
              <div className="flex gap-1">
                {(
                  [
                    ["compact", t("display.width.compact")],
                    ["standard", t("display.width.standard")],
                    ["wide", t("display.width.wide")],
                  ] as [ColWidthPreset, string][]
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() =>
                      onDisplaySettingsChange({ defaultColWidth: key })
                    }
                    className={segBtnCls(
                      displaySettings.defaultColWidth === key
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* Field Type Inline Display */}
            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] text-[#a1a1aa]">{t("display.fieldType")}</span>
              <div className="flex gap-1">
                <button
                  type="button"
                  onClick={() =>
                    onDisplaySettingsChange({ showFieldType: true })
                  }
                  className={segBtnCls(displaySettings.showFieldType)}
                >
                  {t("display.show")}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onDisplaySettingsChange({ showFieldType: false })
                  }
                  className={segBtnCls(!displaySettings.showFieldType)}
                >
                  {t("display.hide")}
                </button>
              </div>
            </div>

            {/* Custom Name Display Mode */}
            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] text-[#a1a1aa]">{t("display.customName")}</span>
              <div className="flex gap-1">
                <button
                  type="button"
                  onClick={() =>
                    onDisplaySettingsChange({ aliasDisplayMode: "alias_only" })
                  }
                  className={segBtnCls(
                    displaySettings.aliasDisplayMode === "alias_only"
                  )}
                >
                  {t("display.aliasOnly")}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onDisplaySettingsChange({
                      aliasDisplayMode: "alias_with_raw",
                    })
                  }
                  className={segBtnCls(
                    displaySettings.aliasDisplayMode === "alias_with_raw"
                  )}
                >
                  {t("display.aliasWithRaw")}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </header>
  );
};
