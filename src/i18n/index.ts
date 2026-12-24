import React, { createContext, useCallback, useContext, useMemo, useState } from "react";
import { zh, type I18nKey } from "./zh";
import { en } from "./en";

export type { I18nKey };
export type UiLocale = "zh" | "en";
export type I18nParams = Record<string, string | number>;

const dictionaries: Record<UiLocale, Record<I18nKey, string>> = {
  zh,
  en,
};

// Defaults deterministically to "zh" for headless/Node test environments until the app resolves browser/persisted locale.
let currentUiLocale: UiLocale = "zh";

export function isUiLocale(value: unknown): value is UiLocale {
  return value === "zh" || value === "en";
}

export function detectDefaultUiLocale(lang?: string): UiLocale {
  const raw =
    typeof lang === "string"
      ? lang
      : typeof navigator !== "undefined" && typeof navigator.language === "string"
      ? navigator.language
      : "";
  const normalized = raw.trim().toLowerCase();
  if (normalized === "zh" || normalized.startsWith("zh-") || normalized.startsWith("zh_")) {
    return "zh";
  }
  return "en";
}

export function syncDocumentLang(locale: UiLocale): void {
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
  }
}

export function getCurrentUiLocale(): UiLocale {
  return currentUiLocale;
}

export function setCurrentUiLocale(locale: UiLocale): void {
  currentUiLocale = locale;
  syncDocumentLang(locale);
}

export function interpolate(template: string, params?: I18nParams): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) => {
    if (Object.prototype.hasOwnProperty.call(params, key)) {
      return String(params[key]);
    }
    return match;
  });
}

export function tFor(locale: UiLocale, key: I18nKey, params?: I18nParams): string {
  const dict = dictionaries[locale] ?? dictionaries.zh;
  const template = dict[key] ?? dictionaries.zh[key] ?? key;
  return interpolate(template, params);
}

export function t(key: I18nKey, params?: I18nParams): string {
  return tFor(currentUiLocale, key, params);
}

export function tPluralFor(
  locale: UiLocale,
  count: number,
  singularKey: I18nKey,
  pluralKey: I18nKey,
  params?: I18nParams
): string {
  const key = count === 1 ? singularKey : pluralKey;
  return tFor(locale, key, { count, ...params });
}

export function tPlural(
  count: number,
  singularKey: I18nKey,
  pluralKey: I18nKey,
  params?: I18nParams
): string {
  return tPluralFor(currentUiLocale, count, singularKey, pluralKey, params);
}

/**
 * Localizes English error messages returned by the Rust Tauri backend (`src-tauri/src/lib.rs`).
 * Uses resilient substring/regex extraction so path formats or Tauri error wrappers do not break matching.
 */
export function localizeBackendError(
  raw: unknown,
  locale: UiLocale = currentUiLocale
): string {
  const msg = typeof raw === "string" ? raw.trim() : String(raw ?? "").trim();
  if (!msg) return tFor(locale, "app.toast.writeFailed");

  if (/Not a valid Godot project|project\.godot not found/i.test(msg)) {
    const m = /:\s*(.+)$/.exec(msg);
    const path = m ? m[1].trim() : "";
    return path
      ? tFor(locale, "backend.invalidGodotProject", { path })
      : tFor(locale, "backend.invalidGodotProject", { path: msg });
  }

  if (/Scan directory does not exist/i.test(msg)) {
    const m = /Scan directory does not exist:\s*(.+)$/i.exec(msg);
    const path = m ? m[1].trim() : msg;
    return tFor(locale, "backend.scanDirNotFound", { path });
  }

  if (/modified externally on disk|external modification detected/i.test(msg)) {
    return tFor(locale, "backend.externalConflict");
  }

  if (/Refusing to write outside project directory/i.test(msg)) {
    const m = /Refusing to write outside project directory:\s*(.+)$/i.exec(msg);
    return tFor(locale, "backend.outsideProjectWrite", { path: m ? m[1].trim() : "" });
  }

  if (/Refusing to write via parent directory traversal/i.test(msg)) {
    const m = /Refusing to write via parent directory traversal:\s*(.+)$/i.exec(msg);
    return tFor(locale, "backend.parentTraversalWrite", { path: m ? m[1].trim() : "" });
  }

  if (/No valid parent directory for target path/i.test(msg)) {
    const m = /No valid parent directory for target path:\s*(.+)$/i.exec(msg);
    return tFor(locale, "backend.noValidParentDir", { path: m ? m[1].trim() : "" });
  }

  if (/Invalid target path/i.test(msg)) {
    const m = /Invalid target path:\s*(.+)$/i.exec(msg);
    return tFor(locale, "backend.invalidTargetPath", { path: m ? m[1].trim() : "" });
  }

  if (/Project root directory does not exist/i.test(msg)) {
    return tFor(locale, "backend.projectRootNotFound");
  }

  const parenErrorMatchers: [RegExp, I18nKey][] = [
    [/Failed to access project directory \((.+?)\):\s*(.+)$/i, "backend.accessProjectDirFailed"],
    [/Failed to read file \((.+?)\):\s*(.+)$/i, "backend.readFileFailed"],
    [/Failed to create directory \((.+?)\):\s*(.+)$/i, "backend.createDirFailed"],
    [/Failed to replace target file \((.+?)\):\s*(.+)$/i, "backend.replaceFileFailed"],
    [/Failed to back up original file \((.+?)\):\s*(.+)$/i, "backend.backupFileFailed"],
    [/Failed to write (?:new |temporary )?file \((.+?)\):\s*(.+)$/i, "backend.writeFileFailed"],
  ];
  for (const [re, key] of parenErrorMatchers) {
    const m = re.exec(msg);
    if (m) {
      return tFor(locale, key, { path: m[1].trim(), detail: m[2].trim() });
    }
  }

  return msg;
}

export interface I18nContextValue {
  locale: UiLocale;
  setLocale: (next: UiLocale) => void;
  t: (key: I18nKey, params?: I18nParams) => string;
  tPlural: (
    count: number,
    singularKey: I18nKey,
    pluralKey: I18nKey,
    params?: I18nParams
  ) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export const I18nProvider: React.FC<{
  initialLocale?: UiLocale;
  children: React.ReactNode;
}> = ({ initialLocale, children }) => {
  const [locale, setLocaleState] = useState<UiLocale>(() => {
    const resolved = initialLocale ?? detectDefaultUiLocale();
    setCurrentUiLocale(resolved);
    return resolved;
  });

  const setLocale = useCallback((next: UiLocale) => {
    setCurrentUiLocale(next);
    setLocaleState(next);
  }, []);

  // Intentionally depend on `locale` so memoized consumers (`useMemo` / `useCallback`) recompute immediately on hot-switch.
  const translate = useCallback(
    (key: I18nKey, params?: I18nParams) => tFor(locale, key, params),
    [locale]
  );

  const translatePlural = useCallback(
    (
      count: number,
      singularKey: I18nKey,
      pluralKey: I18nKey,
      params?: I18nParams
    ) => tPluralFor(locale, count, singularKey, pluralKey, params),
    [locale]
  );

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale,
      t: translate,
      tPlural: translatePlural,
    }),
    [locale, setLocale, translate, translatePlural]
  );

  return React.createElement(I18nContext.Provider, { value }, children);
};

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (ctx) return ctx;
  return {
    locale: currentUiLocale,
    setLocale: setCurrentUiLocale,
    t,
    tPlural,
  };
}
