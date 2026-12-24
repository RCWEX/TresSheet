import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { computeTooltipPosition } from "../utils/tooltipAttrs";
import { useI18n } from "../i18n";

const TOOLTIP_DELAY_MS = 270;
const TRIGGER_SELECTOR = "[data-tooltip], [data-tooltip-kind]";

type TooltipPayload =
  | { kind: "text"; text: string }
  | { kind: "field"; name: string; rawType: string; doc: string }
  | { kind: "dict"; rows: [string, string][]; total: number }
  | {
      kind: "loc";
      key: string;
      csvPath: string;
      activeLocale: string;
      rows: [string, string][];
      totalLocales: number;
    };

interface ActiveTooltip {
  payload: TooltipPayload;
  anchorRect: DOMRect;
}

function isPathLikeLine(line: string): boolean {
  return (
    line.startsWith("res://") ||
    /^[a-zA-Z]:[\\/]/.test(line) ||
    line.startsWith("/")
  );
}

function isElementOverflowing(el: HTMLElement): boolean {
  if (el.scrollWidth > el.clientWidth + 1) return true;
  const inner = el.querySelector<HTMLElement>("[data-tooltip-overflow-target]");
  if (inner && inner.scrollWidth > inner.clientWidth + 1) return true;
  return false;
}

function readTooltipPayload(trigger: HTMLElement): TooltipPayload | null {
  const kind = trigger.getAttribute("data-tooltip-kind");
  if (kind === "field") {
    const name = trigger.getAttribute("data-tooltip-name") ?? "";
    const rawType = trigger.getAttribute("data-tooltip-type") ?? "";
    const doc = trigger.getAttribute("data-tooltip-doc") ?? "";
    if (!name && !rawType && !doc) return null;
    return { kind: "field", name, rawType, doc };
  }
  if (kind === "dict") {
    const rawJson = trigger.getAttribute("data-tooltip-dict");
    if (!rawJson) return null;
    try {
      const parsed = JSON.parse(rawJson) as {
        rows?: unknown;
        total?: unknown;
      };
      if (!Array.isArray(parsed.rows) || parsed.rows.length === 0) return null;
      const rows: [string, string][] = [];
      for (const item of parsed.rows) {
        if (
          Array.isArray(item) &&
          typeof item[0] === "string" &&
          typeof item[1] === "string"
        ) {
          rows.push([item[0], item[1]]);
        }
      }
      if (rows.length === 0) return null;
      const total =
        typeof parsed.total === "number" && parsed.total >= rows.length
          ? parsed.total
          : rows.length;
      return { kind: "dict", rows, total };
    } catch {
      return null;
    }
  }
  if (kind === "loc") {
    const rawJson = trigger.getAttribute("data-tooltip-loc");
    if (!rawJson) return null;
    try {
      const parsed = JSON.parse(rawJson) as {
        key?: unknown;
        csvPath?: unknown;
        activeLocale?: unknown;
        rows?: unknown;
        totalLocales?: unknown;
      };
      if (typeof parsed.key !== "string" || !parsed.key) return null;
      const csvPath = typeof parsed.csvPath === "string" ? parsed.csvPath : "";
      const activeLocale =
        typeof parsed.activeLocale === "string" ? parsed.activeLocale : "";
      const rows: [string, string][] = [];
      if (Array.isArray(parsed.rows)) {
        for (const item of parsed.rows) {
          if (
            Array.isArray(item) &&
            typeof item[0] === "string" &&
            typeof item[1] === "string"
          ) {
            rows.push([item[0], item[1]]);
          }
        }
      }
      const totalLocales =
        typeof parsed.totalLocales === "number" && parsed.totalLocales >= rows.length
          ? parsed.totalLocales
          : rows.length;
      return {
        kind: "loc",
        key: parsed.key,
        csvPath,
        activeLocale,
        rows,
        totalLocales,
      };
    } catch {
      return null;
    }
  }

  const text = trigger.getAttribute("data-tooltip") ?? "";
  if (!text.trim()) return null;

  if (trigger.getAttribute("data-tooltip-overflow") === "true") {
    if (!isElementOverflowing(trigger)) return null;
  }

  return { kind: "text", text };
}

/**
 * Delegated dark custom tooltip host replacing native browser `title` tooltips.
 * Mount once at application root. Zero per-cell listeners or layout wrapper DOM.
 */
export const GlobalTooltipHost: React.FC = () => {
  const { t } = useI18n();
  const [active, setActive] = useState<ActiveTooltip | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(
    null
  );
  const tipRef = useRef<HTMLDivElement>(null);
  const currentTriggerRef = useRef<HTMLElement | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    const clearTimer = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const hideAll = () => {
      clearTimer();
      currentTriggerRef.current = null;
      setActive((prev) => (prev ? null : prev));
      setCoords((prev) => (prev ? null : prev));
    };

    const onPointerOver = (e: PointerEvent) => {
      if (e.pointerType === "touch" || e.buttons !== 0) {
        hideAll();
        return;
      }
      const target = e.target as HTMLElement | null;
      const trigger = target?.closest<HTMLElement>(TRIGGER_SELECTOR) ?? null;

      if (!trigger) {
        hideAll();
        return;
      }

      if (trigger === currentTriggerRef.current) return;

      clearTimer();
      currentTriggerRef.current = trigger;
      setActive(null);
      setCoords(null);

      // Quick pre-check so non-overflowing text cells never schedule a timer
      const initialPayload = readTooltipPayload(trigger);
      if (!initialPayload) {
        return;
      }

      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        if (currentTriggerRef.current !== trigger || !trigger.isConnected) {
          return;
        }
        const rect = trigger.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) return;

        const payload = readTooltipPayload(trigger);
        if (!payload) return;

        setCoords(null);
        setActive({ payload, anchorRect: rect });
      }, TOOLTIP_DELAY_MS);
    };

    const onPointerOut = (e: PointerEvent) => {
      const current = currentTriggerRef.current;
      if (!current) return;
      const related = e.relatedTarget as Node | null;
      if (related && current.contains(related)) return;
      hideAll();
    };

    const onDismiss = () => hideAll();

    document.addEventListener("pointerover", onPointerOver, true);
    document.addEventListener("pointerout", onPointerOut, true);
    window.addEventListener("pointerdown", onDismiss, true);
    window.addEventListener("mousedown", onDismiss, true);
    window.addEventListener("wheel", onDismiss, { capture: true, passive: true });
    window.addEventListener("scroll", onDismiss, { capture: true, passive: true });
    window.addEventListener("keydown", onDismiss, true);
    window.addEventListener("blur", onDismiss);

    return () => {
      clearTimer();
      document.removeEventListener("pointerover", onPointerOver, true);
      document.removeEventListener("pointerout", onPointerOut, true);
      window.removeEventListener("pointerdown", onDismiss, true);
      window.removeEventListener("mousedown", onDismiss, true);
      window.removeEventListener("wheel", onDismiss, true);
      window.removeEventListener("scroll", onDismiss, true);
      window.removeEventListener("keydown", onDismiss, true);
      window.removeEventListener("blur", onDismiss);
    };
  }, []);

  useLayoutEffect(() => {
    if (!active || !tipRef.current) return;
    const tipRect = tipRef.current.getBoundingClientRect();
    const pos = computeTooltipPosition(
      active.anchorRect,
      tipRect.width,
      tipRect.height,
      window.innerWidth,
      window.innerHeight
    );
    setCoords({ left: pos.left, top: pos.top });
  }, [active]);

  if (!active) return null;

  const { payload } = active;

  return createPortal(
    <div
      ref={tipRef}
      role="tooltip"
      style={{
        left: coords ? coords.left : -9999,
        top: coords ? coords.top : -9999,
        opacity: coords ? 1 : 0,
      }}
      className={`fixed z-[90] pointer-events-none select-none rounded-md border border-[#3a3a44] bg-[#1e1e22] shadow-xl shadow-black/65 px-2.5 py-1.5 text-[11px] leading-snug text-[#e4e4e7] transition-opacity duration-100 ${
        payload.kind === "loc"
          ? "max-w-[380px]"
          : payload.kind === "dict"
          ? "max-w-[360px]"
          : "max-w-[320px]"
      }`}
    >
      {payload.kind === "field" ? (
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2.5">
            <span className="font-mono text-[11px] font-medium text-[#f4f4f5] break-all">
              {payload.name}
            </span>
            {payload.rawType && (
              <span className="font-mono text-[10px] leading-tight px-1.5 py-[1px] rounded bg-[#282830] border border-[#383842] text-[#9ea3b0] shrink-0">
                {payload.rawType}
              </span>
            )}
          </div>
          {payload.doc && (
            <div className="text-[11px] leading-relaxed text-[#a1a1aa] whitespace-pre-wrap break-words">
              {payload.doc}
            </div>
          )}
        </div>
      ) : payload.kind === "dict" ? (
        <div className="flex flex-col gap-0.5 min-w-0 max-w-[340px]">
          {payload.rows.map(([k, v], idx) => (
            <div
              key={idx}
              className="flex items-center gap-1.5 min-w-0 font-mono text-[11px] leading-snug"
            >
              <span className="text-[#a1a1aa] truncate max-w-[140px] shrink-0">
                {k}
              </span>
              <span className="text-[#63636e] shrink-0">:</span>
              <span className="text-[#e4e4e7] truncate min-w-0 flex-1">
                {v}
              </span>
            </div>
          ))}
          {payload.total > payload.rows.length && (
            <div className="text-[10.5px] text-[#71717a] pt-0.5 border-t border-[#2d2d35] mt-0.5">
              {t("tooltip.dictMore", { total: payload.total })}
            </div>
          )}
        </div>
      ) : payload.kind === "loc" ? (
        <div className="flex flex-col gap-1.5 min-w-[200px] max-w-[360px]">
          <div className="flex flex-col gap-0.5 pb-1 border-b border-[#2e2e36]">
            <span className="font-mono text-[11px] font-medium text-[#f4f4f5] break-all">
              {payload.key}
            </span>
            {payload.csvPath && (
              <span className="font-mono text-[10px] text-[#71717a] truncate">
                {payload.csvPath}
              </span>
            )}
          </div>
          <div className="flex flex-col gap-0.5">
            {payload.rows.map(([loc, val]) => {
              const isActive = loc === payload.activeLocale;
              return (
                <div
                  key={loc}
                  className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-2 text-[11px] leading-snug"
                >
                  <span
                    className={`font-mono text-[10px] px-1 py-[0.5px] rounded shrink-0 ${
                      isActive
                        ? "bg-[#2a3347] text-[#9ec0ff] border border-[#5c85d6]/40"
                        : "bg-[#26262d] text-[#9a9aa6]"
                    }`}
                  >
                    {loc}
                  </span>
                  <span
                    className={`min-w-0 break-words ${
                      val
                        ? isActive
                          ? "text-[#f4f4f5]"
                          : "text-[#d4d4d8]"
                        : "text-[#63636e] italic"
                    }`}
                  >
                    {val || t("tooltip.untranslated")}
                  </span>
                </div>
              );
            })}
            {payload.totalLocales > payload.rows.length && (
              <div className="text-[10px] text-[#71717a] pt-0.5 border-t border-[#2d2d35] mt-0.5">
                {t("tooltip.locMore", { total: payload.totalLocales })}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-0.5">
          {payload.text.split("\n").map((line, idx) => (
            <div
              key={idx}
              className={`${
                idx === 0
                  ? isPathLikeLine(line)
                    ? "font-mono text-[#e4e4e7] break-all"
                    : "text-[#e4e4e7] whitespace-pre-wrap break-words"
                  : "text-[10.5px] text-[#a1a1aa] whitespace-pre-wrap break-words"
              }`}
            >
              {line}
            </div>
          ))}
        </div>
      )}
    </div>,
    document.body
  );
};
