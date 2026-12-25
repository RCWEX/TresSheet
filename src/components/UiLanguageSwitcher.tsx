import React from "react";
import { UiLocale, useI18n } from "../i18n";

interface UiLanguageSwitcherProps {
  onChange?: (next: UiLocale) => void;
  className?: string;
}

/**
 * Compact dual-state segmented pill switcher for UI language.
 * Option labels are intentionally hardcoded in their native scripts ("中文" / "EN").
 * Clicking anywhere on the pill toggles between Chinese and English.
 */
export const UiLanguageSwitcher: React.FC<UiLanguageSwitcherProps> = ({
  onChange,
  className = "",
}) => {
  const { locale, setLocale } = useI18n();

  const handleToggle = () => {
    const next: UiLocale = locale === "zh" ? "en" : "zh";
    if (onChange) {
      onChange(next);
    } else {
      setLocale(next);
    }
  };

  const segCls = (active: boolean) =>
    `h-[20px] px-2 rounded-[3px] text-[10.5px] leading-none font-medium whitespace-nowrap transition-colors flex items-center justify-center ${
      active
        ? "bg-[#2c3140] text-[#dce5f7] border border-[#5c85d6]/60"
        : "text-[#a1a1aa] border border-transparent group-hover:text-[#e4e4e7] group-hover:bg-[#2a2a31]"
    }`;

  return (
    <button
      type="button"
      onClick={handleToggle}
      aria-label="界面语言 / UI Language"
      data-tooltip="界面语言 / UI Language"
      className={`group inline-flex items-center rounded bg-[#242429] border border-[#32323a] hover:border-[#44444e] p-[1.5px] gap-[1px] shrink-0 select-none cursor-pointer transition-colors ${className}`}
    >
      <span aria-current={locale === "zh" ? "true" : undefined} className={segCls(locale === "zh")}>
        中文
      </span>
      <span aria-current={locale === "en" ? "true" : undefined} className={segCls(locale === "en")}>
        EN
      </span>
    </button>
  );
};
