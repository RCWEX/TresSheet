import React from "react";
import { UiLocale, useI18n } from "../i18n";

interface UiLanguageSwitcherProps {
  onChange?: (next: UiLocale) => void;
  className?: string;
}

/**
 * Compact dual-state segmented pill switcher for UI language.
 * Option labels are intentionally hardcoded in their native scripts ("中文" / "EN").
 */
export const UiLanguageSwitcher: React.FC<UiLanguageSwitcherProps> = ({
  onChange,
  className = "",
}) => {
  const { locale, setLocale } = useI18n();

  const handleSelect = (next: UiLocale) => {
    if (next === locale) return;
    if (onChange) {
      onChange(next);
    } else {
      setLocale(next);
    }
  };

  const btnCls = (active: boolean) =>
    `h-[20px] px-2 rounded-[3px] text-[10.5px] leading-none font-medium whitespace-nowrap transition-colors cursor-pointer flex items-center justify-center ${
      active
        ? "bg-[#2c3140] text-[#dce5f7] border border-[#5c85d6]/60"
        : "text-[#a1a1aa] border border-transparent hover:text-[#e4e4e7] hover:bg-[#2a2a31]"
    }`;

  return (
    <div
      role="group"
      aria-label="界面语言 / UI Language"
      data-tooltip="界面语言 / UI Language"
      className={`inline-flex items-center rounded bg-[#242429] border border-[#32323a] p-[1.5px] gap-[1px] shrink-0 select-none ${className}`}
    >
      <button
        type="button"
        aria-pressed={locale === "zh"}
        onClick={() => handleSelect("zh")}
        className={btnCls(locale === "zh")}
      >
        中文
      </button>
      <button
        type="button"
        aria-pressed={locale === "en"}
        onClick={() => handleSelect("en")}
        className={btnCls(locale === "en")}
      >
        EN
      </button>
    </div>
  );
};
