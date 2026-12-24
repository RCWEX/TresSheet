import { describe, expect, it } from "vitest";
import {
  appendLocalizationCsvRow,
  buildProjectLocalizationIndex,
  buildRegisteredCsvPriorityMap,
  cloneParsedLocalizationCsv,
  computeCsvDirtyState,
  detectAndParseLocalizationCsv,
  isValidGodotLocaleCode,
  mapTranslationPathToCsvResPath,
  parseRfc4180Csv,
  reconcileCsvRawRecordsWithBaseline,
  serializeLocalizationCsv,
  updateLocalizationCsvCell,
} from "../src/godot/localizationCsv";
import {
  HistoryEntry,
  invalidateCsvHistoryEntries,
  popCoalescedHistoryEntry,
  pushOrMergeHistoryEntry,
  sealCoalescedHistoryEntry,
} from "../src/utils/editHistory";

describe("localizationCsv — RFC 4180 lossless parsing & serialization", () => {
  it("parses quoted fields, embedded commas, escaped quotes, multiline values, BOM and CRLF losslessly", () => {
    const raw =
      '\uFEFFkeys,en,zh_CN,_context,?context,_comments\r\n' +
      'UNIT_KNIGHT_NAME,"Knight, Royal","皇家""骑士""",unit,ui,keep me\r\n' +
      'UNIT_KNIGHT_DESC,"Line 1\r\nLine 2, ""quoted""","第一行\n第二行",desc,,note\r\n';

    const parsed = parseRfc4180Csv(raw);
    expect(parsed.hasBom).toBe(true);
    expect(parsed.lineEnding).toBe("\r\n");
    expect(parsed.hasTrailingNewline).toBe(true);
    expect(parsed.records).toHaveLength(3);
    expect(parsed.records[1].cells).toEqual([
      "UNIT_KNIGHT_NAME",
      "Knight, Royal",
      '皇家"骑士"',
      "unit",
      "ui",
      "keep me",
    ]);
    expect(parsed.records[2].cells).toEqual([
      "UNIT_KNIGHT_DESC",
      'Line 1\r\nLine 2, "quoted"',
      "第一行\n第二行",
      "desc",
      "",
      "note",
    ]);

    const csvDoc = detectAndParseLocalizationCsv(
      {
        resPath: "res://localization/units.csv",
        absPath: "C:/proj/localization/units.csv",
        content: raw,
        mtimeMs: 100,
      },
      new Map()
    );
    expect(csvDoc).not.toBeNull();
    expect(csvDoc!.localeColumns).toEqual([
      { locale: "en", colIndex: 1 },
      { locale: "zh_CN", colIndex: 2 },
    ]);
    // Unmodified roundtrip is byte-for-byte identical
    expect(serializeLocalizationCsv(csvDoc!)).toBe(raw);
  });

  it("preserves untouched rows verbatim, helper columns, BOM, LF and no-trailing-newline when editing a cell", () => {
    const raw =
      'keys,en,zh_CN,_comments\n' +
      '"QUOTED_KEY","Untouched, kept verbatim","原样保留","c1"\n' +
      'EDIT_ME,Old EN,旧中文,keep_comment';

    const base = detectAndParseLocalizationCsv(
      {
        resPath: "res://i18n/ui.csv",
        absPath: "C:/proj/i18n/ui.csv",
        content: raw,
        mtimeMs: 1,
      },
      new Map()
    )!;
    const baseline = cloneParsedLocalizationCsv(base);

    const edited = updateLocalizationCsvCell(
      base,
      1,
      "zh_CN",
      '新"译文",\n多行',
      baseline
    );
    const serialized = serializeLocalizationCsv(edited);

    expect(serialized).toBe(
      'keys,en,zh_CN,_comments\n' +
        '"QUOTED_KEY","Untouched, kept verbatim","原样保留","c1"\n' +
        'EDIT_ME,Old EN,"新""译文"",\n多行",keep_comment'
    );

    const dirty = computeCsvDirtyState(baseline, edited);
    expect(dirty.isDirty).toBe(true);
    expect(dirty.dirtyLocalesByKey).toEqual({ EDIT_ME: ["zh_CN"] });

    // Editing back to original value clears dirty state and restores zero-diff rawRecord
    const reverted = updateLocalizationCsvCell(
      edited,
      1,
      "zh_CN",
      "旧中文",
      baseline
    );
    expect(serializeLocalizationCsv(reverted)).toBe(raw);
    const revertedDirty = computeCsvDirtyState(baseline, reverted);
    expect(revertedDirty.isDirty).toBe(false);
    expect(revertedDirty.dirtyLocalesByKey).toEqual({});
  });

  it("pads short/ragged rows before writing target locale column and appends new rows cleanly", () => {
    const raw =
      "\uFEFFkeys,en,zh_CN,ja,_comments\r\n" +
      "SHORT_ROW,Hello\r\n" +
      "\r\n";

    const base = detectAndParseLocalizationCsv(
      {
        resPath: "res://i18n/short.csv",
        absPath: "C:/proj/i18n/short.csv",
        content: raw,
        mtimeMs: 1,
      },
      new Map()
    )!;

    const paddedEdit = updateLocalizationCsvCell(base, 0, "ja", "こんにちは");
    expect(paddedEdit.rows[0].cells).toEqual([
      "SHORT_ROW",
      "Hello",
      "",
      "こんにちは",
      "",
    ]);

    const { nextDoc: appended, insertedRowIndex } = appendLocalizationCsvRow(
      paddedEdit,
      "NEW_KEY",
      { en: "New", zh_CN: "新增" }
    );
    expect(insertedRowIndex).toBe(1);
    expect(appended.rows[1].cells).toEqual(["NEW_KEY", "New", "新增", "", ""]);

    const out = serializeLocalizationCsv(appended);
    expect(out.startsWith("\uFEFF")).toBe(true);
    expect(out).toBe(
      "\uFEFFkeys,en,zh_CN,ja,_comments\r\n" +
        "SHORT_ROW,Hello,,こんにちは,\r\n" +
        "NEW_KEY,New,新增,,\r\n" +
        "\r\n"
    );

    const dirty = computeCsvDirtyState(base, appended);
    expect(dirty.isDirty).toBe(true);
    expect(dirty.dirtyLocalesByKey["SHORT_ROW"]).toEqual(["ja"]);
    expect(dirty.dirtyLocalesByKey["NEW_KEY"]).toContain("__new__");
  });
});

describe("localizationCsv — strict detection & priority indexing", () => {
  it("validates Godot locale codes accurately and rejects non-locale data columns", () => {
    expect(isValidGodotLocaleCode("en")).toBe(true);
    expect(isValidGodotLocaleCode("zh")).toBe(true);
    expect(isValidGodotLocaleCode("zh_CN")).toBe(true);
    expect(isValidGodotLocaleCode("zh_Hans")).toBe(true);
    expect(isValidGodotLocaleCode("zh_Hant")).toBe(true);
    expect(isValidGodotLocaleCode("zh_Hans_CN")).toBe(true);
    expect(isValidGodotLocaleCode("zh_Hant_TW")).toBe(true);
    expect(isValidGodotLocaleCode("pt_BR")).toBe(true);
    expect(isValidGodotLocaleCode("es_419")).toBe(true);
    expect(isValidGodotLocaleCode("fil")).toBe(true);

    expect(isValidGodotLocaleCode("hp")).toBe(false);
    expect(isValidGodotLocaleCode("mp")).toBe(false);
    expect(isValidGodotLocaleCode("xp")).toBe(false);
    expect(isValidGodotLocaleCode("atk")).toBe(false);
    expect(isValidGodotLocaleCode("_context")).toBe(false);
    expect(isValidGodotLocaleCode("?context")).toBe(false);
    expect(isValidGodotLocaleCode("_comments")).toBe(false);

    const scriptTagCsv = detectAndParseLocalizationCsv(
      {
        resPath: "res://i18n/scripts.csv",
        absPath: "C:/proj/i18n/scripts.csv",
        content: "keys,zh,zh_Hans,zh_Hant,en\nTITLE,标题,简体标题,繁體標題,Title\n",
        mtimeMs: 1,
      },
      new Map()
    );
    expect(scriptTagCsv).not.toBeNull();
    expect(scriptTagCsv!.localeColumns.map((c) => c.locale)).toEqual([
      "zh",
      "zh_Hans",
      "zh_Hant",
      "en",
    ]);
    const idx = buildProjectLocalizationIndex([scriptTagCsv!]);
    expect(idx.availableLocales).toEqual(["zh", "zh_Hans", "zh_Hant", "en"]);
    expect(idx.entriesByKey["TITLE"].locales).toEqual({
      zh: "标题",
      zh_Hans: "简体标题",
      zh_Hant: "繁體標題",
      en: "Title",
    });
  });

  it("rejects ordinary game data CSVs while accepting genuine Godot localization CSVs", () => {
    const emptyReg = new Map<string, number>();

    const statsCsv = detectAndParseLocalizationCsv(
      {
        resPath: "res://data/units.csv",
        absPath: "C:/proj/data/units.csv",
        content: "id,name,hp,mp,atk,def\n1,Knight,100,20,15,10\n",
        mtimeMs: 1,
      },
      emptyReg
    );
    expect(statsCsv).toBeNull();

    // `id,lv,xp` must NOT trigger false positive on Latvian `lv`
    const rpgLevelCsv = detectAndParseLocalizationCsv(
      {
        resPath: "res://data/levels.csv",
        absPath: "C:/proj/data/levels.csv",
        content: "id,lv,xp,gold\n1,2,100,50\n",
        mtimeMs: 1,
      },
      emptyReg
    );
    expect(rpgLevelCsv).toBeNull();

    // Unregistered non-key col 0 is rejected
    const customFirstCol = detectAndParseLocalizationCsv(
      {
        resPath: "res://data/other.csv",
        absPath: "C:/proj/data/other.csv",
        content: "item_code,en,zh_CN\nSWORD,Sword,剑\n",
        mtimeMs: 1,
      },
      emptyReg
    );
    expect(customFirstCol).toBeNull();

    // Single-column CSV is rejected
    const singleCol = detectAndParseLocalizationCsv(
      {
        resPath: "res://i18n/bad.csv",
        absPath: "C:/proj/i18n/bad.csv",
        content: "keys\nHELLO\n",
        mtimeMs: 1,
      },
      emptyReg
    );
    expect(singleCol).toBeNull();

    // Registered CSV via project.godot [internationalization] IS accepted even with custom col 0
    const regMap = buildRegisteredCsvPriorityMap([
      "res://i18n/ui.main.zh_CN.translation",
      "res://i18n/ui.main.en.translation",
      "res://i18n/units.en.translation",
    ]);
    expect(
      mapTranslationPathToCsvResPath("res://i18n/ui.main.zh_CN.translation")
    ).toBe("res://i18n/ui.main.csv");
    expect(regMap.get("res://i18n/ui.main.csv")).toBe(0);
    expect(regMap.get("res://i18n/units.csv")).toBe(1);

    const registeredCustomHeader = detectAndParseLocalizationCsv(
      {
        resPath: "res://i18n/ui.main.csv",
        absPath: "C:/proj/i18n/ui.main.csv",
        content: "token,zh_CN,en,_context\nBTN_OK,确定,OK,dialog\n",
        mtimeMs: 1,
      },
      regMap
    );
    expect(registeredCustomHeader).not.toBeNull();
    expect(registeredCustomHeader!.isRegistered).toBe(true);
    expect(registeredCustomHeader!.priority).toBe(0);
  });

  it("resolves duplicate keys across multiple CSVs by registration priority first hit", () => {
    const regMap = buildRegisteredCsvPriorityMap([
      "res://i18n/override.zh_CN.translation",
      "res://i18n/base.zh_CN.translation",
    ]);

    const baseCsv = detectAndParseLocalizationCsv(
      {
        resPath: "res://i18n/base.csv",
        absPath: "C:/proj/i18n/base.csv",
        content: "keys,en,zh_CN,ja\nSHARED_KEY,Base EN,基础中文,ベース\nONLY_BASE,Only,仅基础,\n",
        mtimeMs: 1,
      },
      regMap
    )!;
    const overrideCsv = detectAndParseLocalizationCsv(
      {
        resPath: "res://i18n/override.csv",
        absPath: "C:/proj/i18n/override.csv",
        content: "keys,en,zh_CN\nSHARED_KEY,Override EN,覆盖中文\n",
        mtimeMs: 1,
      },
      regMap
    )!;

    const index = buildProjectLocalizationIndex([baseCsv, overrideCsv]);
    expect(index.csvOrder).toEqual([
      "res://i18n/override.csv",
      "res://i18n/base.csv",
    ]);
    expect(index.availableLocales).toEqual(["en", "zh_CN", "ja"]);
    expect(index.entriesByKey["SHARED_KEY"].csvResPath).toBe(
      "res://i18n/override.csv"
    );
    expect(index.entriesByKey["SHARED_KEY"].locales.zh_CN).toBe("覆盖中文");
    expect(index.entriesByKey["ONLY_BASE"].csvResPath).toBe(
      "res://i18n/base.csv"
    );
  });
});

describe("editHistory — unified CSV coalescing, sealing, undo dirty recompute & hot-reload invalidation", () => {
  it("coalesces CSV edits under one mergeKey, seals on blur, recomputes dirty on post-save undo, and invalidates reloaded CSV entries", () => {
    const raw = "keys,en,zh_CN\nHERO,Hero,英雄\n";
    const doc0 = detectAndParseLocalizationCsv(
      {
        resPath: "res://i18n/a.csv",
        absPath: "C:/proj/i18n/a.csv",
        content: raw,
        mtimeMs: 1,
      },
      new Map()
    )!;
    const doc1 = updateLocalizationCsvCell(doc0, 0, "zh_CN", "勇", doc0);
    const doc2 = updateLocalizationCsvCell(doc1, 0, "zh_CN", "勇者", doc0);

    let stack: HistoryEntry[] = [];
    const r1 = pushOrMergeHistoryEntry(stack, {
      sheetId: "__localization__",
      changes: [],
      csvChanges: [
        { csvResPath: "res://i18n/a.csv", beforeDoc: doc0, afterDoc: doc1 },
      ],
      mergeKey: "loc-pop:a:0:zh_CN:1",
    });
    const r2 = pushOrMergeHistoryEntry(r1.nextStack, {
      sheetId: "__localization__",
      changes: [],
      csvChanges: [
        { csvResPath: "res://i18n/a.csv", beforeDoc: doc1, afterDoc: doc2 },
      ],
      mergeKey: "loc-pop:a:0:zh_CN:1",
    });
    expect(r2.merged).toBe(true);
    expect(r2.nextStack).toHaveLength(1);
    expect(r2.nextStack[0].csvChanges![0].beforeDoc.rows[0].cells[2]).toBe(
      "英雄"
    );
    expect(r2.nextStack[0].csvChanges![0].afterDoc.rows[0].cells[2]).toBe(
      "勇者"
    );

    // Seal prevents a later edit with same mergeKey from coalescing
    stack = sealCoalescedHistoryEntry(r2.nextStack, "loc-pop:a:0:zh_CN:1");
    expect(popCoalescedHistoryEntry(stack, "loc-pop:a:0:zh_CN:1")).toBeNull();

    // Simulate save (baseline becomes doc2), then undo back to doc0 -> must re-mark dirty!
    const savedBaseline = cloneParsedLocalizationCsv(doc2);
    const undoneDoc = reconcileCsvRawRecordsWithBaseline(
      savedBaseline,
      cloneParsedLocalizationCsv(stack[0].csvChanges![0].beforeDoc)
    );
    const postSaveUndoDirty = computeCsvDirtyState(savedBaseline, undoneDoc);
    expect(postSaveUndoDirty.isDirty).toBe(true);
    expect(postSaveUndoDirty.dirtyLocalesByKey).toEqual({ HERO: ["zh_CN"] });

    // Hot-reload invalidates history entries referencing res://i18n/a.csv
    const cleaned = invalidateCsvHistoryEntries(
      stack,
      new Set(["res://i18n/a.csv"])
    );
    expect(cleaned).toHaveLength(0);
  });
});
