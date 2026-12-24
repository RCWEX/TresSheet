import { afterEach, describe, expect, it } from "vitest";
import { zh, type I18nKey } from "../src/i18n/zh";
import { en } from "../src/i18n/en";
import {
  detectDefaultUiLocale,
  getCurrentUiLocale,
  interpolate,
  isUiLocale,
  localizeBackendError,
  setCurrentUiLocale,
  t,
  tFor,
  tPlural,
  tPluralFor,
} from "../src/i18n";
import { generateNextUniqueDictKey } from "../src/godot/typedDictOps";
import { GdFieldDef, TresDocument } from "../src/godot/types";

function extractPlaceholders(template: string): string[] {
  const found = new Set<string>();
  const re = /\{([a-zA-Z0-9_]+)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(template)) !== null) {
    found.add(m[1]);
  }
  return Array.from(found).sort();
}

describe("i18n dictionaries & runtime", () => {
  afterEach(() => {
    setCurrentUiLocale("zh");
  });

  it("keeps zh and en key sets identical with no empty values", () => {
    const zhKeys = Object.keys(zh).sort();
    const enKeys = Object.keys(en).sort();
    expect(enKeys).toEqual(zhKeys);

    for (const key of zhKeys as I18nKey[]) {
      expect(typeof zh[key]).toBe("string");
      expect(zh[key].trim().length, `zh["${key}"] should not be empty`).toBeGreaterThan(0);
      expect(typeof en[key]).toBe("string");
      expect(en[key].trim().length, `en["${key}"] should not be empty`).toBeGreaterThan(0);
    }
  });

  it("keeps {placeholder} sets strictly identical between zh and en for every key", () => {
    for (const key of Object.keys(zh) as I18nKey[]) {
      const zhParams = extractPlaceholders(zh[key]);
      const enParams = extractPlaceholders(en[key]);
      expect(
        enParams,
        `Placeholder mismatch for key "${key}": zh=${JSON.stringify(zhParams)} vs en=${JSON.stringify(enParams)}`
      ).toEqual(zhParams);
    }
  });

  it("interpolates named parameters cleanly and leaves unknown placeholders intact", () => {
    expect(interpolate("已保存 {count} 个文件", { count: 3 })).toBe("已保存 3 个文件");
    expect(interpolate("Saved {count} files", { count: 3 })).toBe("Saved 3 files");
    expect(interpolate("{a} -> {b}", { a: "int" })).toBe("int -> {b}");
    expect(tFor("zh", "app.toast.savedTresAndCsv", { tresCount: 2, csvCount: 1 })).toBe(
      "已保存 2 个 .tres、1 个 .csv"
    );
    expect(tFor("en", "app.toast.savedTresAndCsv", { tresCount: 2, csvCount: 1 })).toBe(
      "Saved 2 .tres & 1 .csv"
    );
  });

  it("selects singular vs plural keys naturally", () => {
    expect(tPluralFor("en", 1, "sidebar.rowCountOne", "sidebar.rowCount")).toBe("1 row");
    expect(tPluralFor("en", 0, "sidebar.rowCountOne", "sidebar.rowCount")).toBe("0 rows");
    expect(tPluralFor("en", 5, "sidebar.rowCountOne", "sidebar.rowCount")).toBe("5 rows");
    expect(tPluralFor("zh", 1, "sidebar.rowCountOne", "sidebar.rowCount")).toBe("1 行");
    expect(tPluralFor("zh", 5, "sidebar.rowCountOne", "sidebar.rowCount")).toBe("5 行");

    setCurrentUiLocale("en");
    expect(tPlural(1, "app.toast.savedTresOne", "app.toast.savedTres")).toBe("Saved 1 .tres file");
    expect(tPlural(4, "app.toast.savedTresOne", "app.toast.savedTres")).toBe("Saved 4 .tres files");
  });

  it("detects default UI locale from navigator language tags accurately", () => {
    expect(detectDefaultUiLocale("zh")).toBe("zh");
    expect(detectDefaultUiLocale("zh-CN")).toBe("zh");
    expect(detectDefaultUiLocale("zh-TW")).toBe("zh");
    expect(detectDefaultUiLocale("zh_Hans")).toBe("zh");
    expect(detectDefaultUiLocale("ZH-HK")).toBe("zh");

    expect(detectDefaultUiLocale("en")).toBe("en");
    expect(detectDefaultUiLocale("en-US")).toBe("en");
    expect(detectDefaultUiLocale("en-GB")).toBe("en");
    expect(detectDefaultUiLocale("ja-JP")).toBe("en");
    expect(detectDefaultUiLocale("")).toBe("en");

    expect(isUiLocale("zh")).toBe(true);
    expect(isUiLocale("en")).toBe(true);
    expect(isUiLocale("fr")).toBe(false);
    expect(isUiLocale(undefined)).toBe(false);
  });

  it("switches module-level locale dynamically for pure logic helpers", () => {
    const emptyDoc: TresDocument = {
      header: { type: "Resource", format: 3 },
      extResources: [],
      subResources: [],
      resource: { properties: [] },
    };
    const boolDictField: GdFieldDef = {
      name: "flags_by_bool",
      rawType: "Dictionary[bool, int]",
      kind: "dictionary",
      keyKind: "bool",
      valueKind: "int",
      definedIn: "Test",
    };
    const fullEntries = [
      { key: { kind: "bool" as const, value: false }, value: { kind: "int" as const, value: 1 } },
      { key: { kind: "bool" as const, value: true }, value: { kind: "int" as const, value: 2 } },
    ];

    expect(getCurrentUiLocale()).toBe("zh");
    expect(generateNextUniqueDictKey(boolDictField, fullEntries, emptyDoc).exhaustedReason).toBe(
      "已包含全部布尔键"
    );

    setCurrentUiLocale("en");
    expect(getCurrentUiLocale()).toBe("en");
    expect(t("toolbar.viewTransposed")).toBe("Transposed");
    expect(generateNextUniqueDictKey(boolDictField, fullEntries, emptyDoc).exhaustedReason).toBe(
      "Both boolean keys already present"
    );
  });

  it("localizes Rust backend error strings robustly in both zh and en modes", () => {
    const invalidProj = "Not a valid Godot project (project.godot not found): D:\\Games\\EmptyDir";
    expect(localizeBackendError(invalidProj, "zh")).toBe(
      "所选目录不是有效的 Godot 项目（未找到 project.godot）：D:\\Games\\EmptyDir"
    );
    expect(localizeBackendError(invalidProj, "en")).toBe(
      "Not a valid Godot project (project.godot not found): D:\\Games\\EmptyDir"
    );

    const missingDir = "Error: Scan directory does not exist: D:\\Games\\Demo\\data\\units";
    expect(localizeBackendError(missingDir, "zh")).toBe(
      "扫描目录不存在：D:\\Games\\Demo\\data\\units"
    );
    expect(localizeBackendError(missingDir, "en")).toBe(
      "Scan directory does not exist: D:\\Games\\Demo\\data\\units"
    );

    const conflict = "Files were modified externally on disk (e.g. by Godot). Confirm overwrite.";
    expect(localizeBackendError(conflict, "zh")).toContain("已被外部程序");
    expect(localizeBackendError(conflict, "en")).toContain("modified externally");

    const outside = "Refusing to write outside project directory: C:\\Windows\\evil.tres";
    expect(localizeBackendError(outside, "zh")).toBe(
      "禁止写入项目目录之外的文件：C:\\Windows\\evil.tres"
    );

    const ioErr = "Failed to read file (D:\\foo\\bar.tres): Access is denied";
    expect(localizeBackendError(ioErr, "zh")).toBe(
      "读取文件失败 (D:\\foo\\bar.tres): Access is denied"
    );
    expect(localizeBackendError(ioErr, "en")).toBe(
      "Failed to read file (D:\\foo\\bar.tres): Access is denied"
    );
  });
});
