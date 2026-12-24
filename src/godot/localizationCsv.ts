// Lossless RFC 4180 Godot localization CSV detection, parsing, indexing, and serialization.

export interface ScannedCsvInput {
  resPath: string;
  absPath: string;
  content: string;
  mtimeMs: number;
}

export interface CsvRowRecord {
  /** Logical parsed cell values for this row */
  cells: string[];
  /** Original verbatim slice of this record in the source CSV (excluding trailing CRLF/LF). */
  rawRecord?: string;
  /** True when the row was modified or newly appended relative to its source parse */
  modified?: boolean;
}

export interface CsvLocaleColumn {
  locale: string;
  colIndex: number;
}

export interface ParsedLocalizationCsv {
  resPath: string;
  absPath: string;
  fileName: string;
  hasBom: boolean;
  lineEnding: "\r\n" | "\n";
  hasTrailingNewline: boolean;
  headerRow: CsvRowRecord;
  /** Trimmed header names in column order */
  headers: string[];
  /** Key column index (always 0 in Godot localization CSVs) */
  keyColIndex: number;
  /** Detected editable locale columns in column order (excludes key & helper columns) */
  localeColumns: CsvLocaleColumn[];
  /** Data rows following the header row */
  rows: CsvRowRecord[];
  /** Whether this CSV is referenced in project.godot [internationalization] */
  isRegistered: boolean;
  /** Registration priority (0-based index from project.godot; Infinity if unregistered) */
  priority: number;
}

export interface LocalizationEntry {
  key: string;
  csvResPath: string;
  csvFileName: string;
  rowIndex: number;
  /** Locale code -> translation value for every locale column present in this entry's CSV */
  locales: Record<string, string>;
  /** Ordered locale codes present in this entry's CSV */
  csvLocales: string[];
}

export interface ProjectLocalizationIndex {
  /** Localization CSV res:// paths ordered by project.godot registration priority, then resPath asc */
  csvOrder: string[];
  /** Deduplicated union of all available locale codes across detected localization CSVs */
  availableLocales: string[];
  /** key -> first-hit LocalizationEntry according to priority order */
  entriesByKey: Record<string, LocalizationEntry>;
}

export interface CsvDirtyState {
  isDirty: boolean;
  /** Key -> list of modified locale codes (plus "__new__" when the entire row was appended) */
  dirtyLocalesByKey: Record<string, string[]>;
}

const KEY_COLUMN_NAMES = new Set(["keys", "key", "id"]);

const NON_LOCALE_HELPER_NAMES = new Set([
  "context",
  "comment",
  "comments",
  "note",
  "notes",
  "description",
  "desc",
  "remark",
  "remarks",
]);

/**
 * Standard ISO 639-1 language codes plus Godot-supported 3-letter locale codes.
 * Using an explicit allowlist prevents false positives on regular game data CSV columns
 * such as `hp`, `mp`, `xp`, `sp`, `ap`, `cd`, `ai`, `ui`, `dx`, `dy`.
 */
const GODOT_LANGUAGE_CODES = new Set([
  "aa", "ab", "ae", "af", "ak", "am", "an", "ar", "as", "av", "ay", "az",
  "ba", "be", "bg", "bh", "bi", "bm", "bn", "bo", "br", "bs",
  "ca", "ce", "ch", "co", "cr", "cs", "cu", "cv", "cy",
  "da", "de", "dv", "dz",
  "ee", "el", "en", "eo", "es", "et", "eu",
  "fa", "ff", "fi", "fj", "fo", "fr", "fy",
  "ga", "gd", "gl", "gn", "gu", "gv",
  "ha", "he", "hi", "ho", "hr", "ht", "hu", "hy", "hz",
  "ia", "id", "ie", "ig", "ii", "ik", "io", "is", "it", "iu",
  "ja", "jv",
  "ka", "kg", "ki", "kj", "kk", "kl", "km", "kn", "ko", "kr", "ks", "ku", "kv", "kw", "ky",
  "la", "lb", "lg", "li", "ln", "lo", "lt", "lu", "lv",
  "mg", "mh", "mi", "mk", "ml", "mn", "mr", "ms", "mt", "my",
  "na", "nb", "nd", "ne", "ng", "nl", "nn", "no", "nr", "nv", "ny",
  "oc", "oj", "om", "or", "os",
  "pa", "pi", "pl", "ps", "pt",
  "qu",
  "rm", "rn", "ro", "ru", "rw",
  "sa", "sc", "sd", "se", "sg", "si", "sk", "sl", "sm", "sn", "so", "sq", "sr", "ss", "st", "su", "sv", "sw",
  "ta", "te", "tg", "th", "ti", "tk", "tl", "tn", "to", "tr", "ts", "tt", "tw", "ty",
  "ug", "uk", "ur", "uz",
  "ve", "vi", "vo",
  "wa", "wo",
  "xh",
  "yi", "yo",
  "za", "zh", "zu",
  // Common 3-letter codes used in Godot locales
  "ast", "cmn", "eng", "fil", "haw", "jpn", "kab", "kor", "pap", "sco", "tlh", "yue", "zho",
]);

/**
 * Bare 2-letter ISO codes that frequently appear as non-localization columns in RPG data CSVs
 * when column 0 is `id` (e.g. `id,lv,hp,atk`). They still count as valid locale columns when
 * paired with a region/script suffix (`lv_LV`, `id_ID`) or alongside another unambiguous locale.
 */
const AMBIGUOUS_BARE_CODES_FOR_ID_TABLE = new Set(["lv", "id"]);

export function isNonLocaleHelperHeader(header: string): boolean {
  const trimmed = header.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith("_") || trimmed.startsWith("?")) return true;
  return NON_LOCALE_HELPER_NAMES.has(trimmed.toLowerCase());
}

/**
 * Validates whether a CSV column header is a valid Godot locale code, e.g.:
 * `en`, `zh`, `zh_CN`, `zh_TW`, `zh_Hans_CN`, `ja`, `ko`, `pt_BR`, `es_419`, `fil`, `en_US`.
 */
export function isValidGodotLocaleCode(header: string): boolean {
  const trimmed = header.trim();
  if (!trimmed || isNonLocaleHelperHeader(trimmed)) return false;

  // Godot locale format: lang[_Script][_REGION] (also allow hyphen variant like zh-CN)
  const match = /^([a-z]{2,3})(?:[_-]([A-Z][a-z]{3}))?(?:[_-]([A-Z]{2}|\d{3}))?$/.exec(
    trimmed
  );
  if (!match) return false;
  const lang = match[1];
  return GODOT_LANGUAGE_CODES.has(lang);
}

/**
 * Maps a Godot compiled translation path from `project.godot` back to its source `.csv`:
 * e.g. `res://localization/units.zh_CN.translation` -> `res://localization/units.csv`.
 */
export function mapTranslationPathToCsvResPath(
  translationResPath: string
): string | null {
  const trimmed = translationResPath.trim();
  if (!trimmed.toLowerCase().endsWith(".translation")) return null;

  const withoutExt = trimmed.slice(0, -".translation".length);
  const lastSlash = withoutExt.lastIndexOf("/");
  const lastDot = withoutExt.lastIndexOf(".");
  if (lastDot <= lastSlash + 1) return null;

  const localePart = withoutExt.slice(lastDot + 1);
  if (!localePart) return null;

  const base = withoutExt.slice(0, lastDot);
  return `${base}.csv`;
}

/**
 * Builds a case-insensitive map from `csvResPath` to its earliest 0-based registration
 * priority index in `project.godot` `[internationalization]` `locale/translations`.
 */
export function buildRegisteredCsvPriorityMap(
  registeredTranslations: readonly string[]
): Map<string, number> {
  const map = new Map<string, number>();
  let priority = 0;
  for (const transPath of registeredTranslations) {
    const csvPath = mapTranslationPathToCsvResPath(transPath);
    if (!csvPath) continue;
    const key = csvPath.toLowerCase();
    if (!map.has(key)) {
      map.set(key, priority++);
    }
  }
  return map;
}

export interface Rfc4180ParseResult {
  hasBom: boolean;
  lineEnding: "\r\n" | "\n";
  hasTrailingNewline: boolean;
  records: CsvRowRecord[];
}

/**
 * Parses CSV text strictly according to RFC 4180 while preserving each record's
 * verbatim raw slice, UTF-8 BOM, dominant line ending, and trailing newline state.
 */
export function parseRfc4180Csv(content: string): Rfc4180ParseResult {
  const hasBom = content.startsWith("\uFEFF");
  const body = hasBom ? content.slice(1) : content;

  if (body.length === 0) {
    return {
      hasBom,
      lineEnding: "\n",
      hasTrailingNewline: false,
      records: [],
    };
  }

  const records: CsvRowRecord[] = [];
  let crlfCount = 0;
  let lfCount = 0;
  let hasTrailingNewline = false;

  let i = 0;
  const len = body.length;

  while (i < len) {
    const recordStart = i;
    const cells: string[] = [];

    while (true) {
      if (i < len && body[i] === '"') {
        // Quoted field
        i++; // skip opening quote
        let val = "";
        while (i < len) {
          const ch = body[i];
          if (ch === '"') {
            if (i + 1 < len && body[i + 1] === '"') {
              val += '"';
              i += 2;
            } else {
              i++; // skip closing quote
              break;
            }
          } else {
            val += ch;
            i++;
          }
        }
        // Consume any trailing non-delimiter chars before comma / newline (lenient RFC handling)
        while (i < len && body[i] !== "," && body[i] !== "\n" && body[i] !== "\r") {
          val += body[i];
          i++;
        }
        cells.push(val);
      } else {
        // Unquoted field
        const fieldStart = i;
        while (i < len && body[i] !== "," && body[i] !== "\n" && body[i] !== "\r") {
          i++;
        }
        cells.push(body.slice(fieldStart, i));
      }

      if (i < len && body[i] === ",") {
        i++; // next cell
        if (i >= len) {
          // Record ends with trailing comma -> trailing empty field
          cells.push("");
          break;
        }
        continue;
      }

      break;
    }

    const recordEnd = i;
    records.push({
      cells,
      rawRecord: body.slice(recordStart, recordEnd),
      modified: false,
    });

    if (i < len) {
      if (body[i] === "\r" && i + 1 < len && body[i + 1] === "\n") {
        crlfCount++;
        i += 2;
        if (i >= len) hasTrailingNewline = true;
      } else if (body[i] === "\n") {
        lfCount++;
        i += 1;
        if (i >= len) hasTrailingNewline = true;
      } else if (body[i] === "\r") {
        lfCount++;
        i += 1;
        if (i >= len) hasTrailingNewline = true;
      }
    }
  }

  const lineEnding: "\r\n" | "\n" = crlfCount > lfCount ? "\r\n" : "\n";

  return {
    hasBom,
    lineEnding,
    hasTrailingNewline,
    records,
  };
}

export function serializeRfc4180Field(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function serializeRfc4180Record(cells: readonly string[]): string {
  return cells.map(serializeRfc4180Field).join(",");
}

export function serializeLocalizationCsv(doc: ParsedLocalizationCsv): string {
  const lines: string[] = [];

  const headerLine =
    !doc.headerRow.modified && doc.headerRow.rawRecord !== undefined
      ? doc.headerRow.rawRecord
      : serializeRfc4180Record(doc.headerRow.cells);
  lines.push(headerLine);

  for (const row of doc.rows) {
    if (!row.modified && row.rawRecord !== undefined) {
      lines.push(row.rawRecord);
    } else {
      lines.push(serializeRfc4180Record(row.cells));
    }
  }

  let out = lines.join(doc.lineEnding);
  if (doc.hasTrailingNewline) {
    out += doc.lineEnding;
  }
  if (doc.hasBom) {
    out = `\uFEFF${out}`;
  }
  return out;
}

/**
 * Strictly classifies and parses a scanned `.csv` file as a Godot localization table.
 * Returns `null` for non-localization data CSVs so regular game data tables are never misidentified.
 */
export function detectAndParseLocalizationCsv(
  file: ScannedCsvInput,
  registeredPriorityMap: ReadonlyMap<string, number>
): ParsedLocalizationCsv | null {
  const parsed = parseRfc4180Csv(file.content);
  if (parsed.records.length === 0) return null;

  const headerRow = parsed.records[0];
  if (headerRow.cells.length < 2) return null;

  const headers = headerRow.cells.map((h) => h.trim());
  const firstColLower = headers[0].toLowerCase();

  const regPriority = registeredPriorityMap.get(file.resPath.toLowerCase());
  const isRegistered = regPriority !== undefined;

  const localeColumns: CsvLocaleColumn[] = [];
  let hasUnambiguousLocale = false;

  for (let i = 1; i < headers.length; i++) {
    const col = headers[i];
    if (!col || isNonLocaleHelperHeader(col)) continue;

    if (isValidGodotLocaleCode(col)) {
      localeColumns.push({ locale: col, colIndex: i });
      if (!AMBIGUOUS_BARE_CODES_FOR_ID_TABLE.has(col)) {
        hasUnambiguousLocale = true;
      }
    } else if (
      isRegistered &&
      /^[a-zA-Z]{2,3}(?:[_-][a-zA-Z0-9@]+)*$/.test(col)
    ) {
      localeColumns.push({ locale: col, colIndex: i });
      hasUnambiguousLocale = true;
    }
  }

  if (localeColumns.length === 0) return null;

  if (!isRegistered) {
    if (!KEY_COLUMN_NAMES.has(firstColLower)) return null;
    if (firstColLower === "id" && !hasUnambiguousLocale) return null;
  }

  const slashIdx = file.resPath.lastIndexOf("/");
  const fileName =
    slashIdx >= 0 ? file.resPath.slice(slashIdx + 1) : file.resPath;

  return {
    resPath: file.resPath,
    absPath: file.absPath,
    fileName,
    hasBom: parsed.hasBom,
    lineEnding: parsed.lineEnding,
    hasTrailingNewline: parsed.hasTrailingNewline,
    headerRow,
    headers,
    keyColIndex: 0,
    localeColumns,
    rows: parsed.records.slice(1),
    isRegistered,
    priority: regPriority ?? Number.POSITIVE_INFINITY,
  };
}

export function cloneParsedLocalizationCsv(
  doc: ParsedLocalizationCsv
): ParsedLocalizationCsv {
  return {
    ...doc,
    headerRow: {
      cells: [...doc.headerRow.cells],
      rawRecord: doc.headerRow.rawRecord,
      modified: doc.headerRow.modified,
    },
    headers: [...doc.headers],
    localeColumns: doc.localeColumns.map((c) => ({ ...c })),
    rows: doc.rows.map((r) => ({
      cells: [...r.cells],
      rawRecord: r.rawRecord,
      modified: r.modified,
    })),
  };
}

function areRowCellsSemanticallyEqual(
  baseCells: readonly string[],
  currCells: readonly string[]
): boolean {
  const maxLen = Math.max(baseCells.length, currCells.length);
  for (let i = 0; i < maxLen; i++) {
    const a = baseCells[i] ?? "";
    const b = currCells[i] ?? "";
    if (a !== b) return false;
  }
  return true;
}

/**
 * Restores untouched `rawRecord` slices for rows that match `baselineDoc` semantically,
 * guaranteeing zero-diff serialization when edits are reverted back to baseline values.
 */
export function reconcileCsvRawRecordsWithBaseline(
  baselineDoc: ParsedLocalizationCsv,
  doc: ParsedLocalizationCsv
): ParsedLocalizationCsv {
  let changed = false;
  const nextRows = doc.rows.map((row, idx) => {
    const baseRow = baselineDoc.rows[idx];
    if (
      baseRow &&
      baseRow.rawRecord !== undefined &&
      areRowCellsSemanticallyEqual(baseRow.cells, row.cells)
    ) {
      if (row.modified || row.rawRecord !== baseRow.rawRecord) {
        changed = true;
        return {
          cells: [...baseRow.cells],
          rawRecord: baseRow.rawRecord,
          modified: false,
        };
      }
    }
    return row;
  });

  if (!changed) return doc;
  return {
    ...doc,
    rows: nextRows,
  };
}

/**
 * Updates a single locale cell in a localization CSV document.
 * - Pads ragged/short rows with empty strings before writing the target column.
 * - Preserves all other columns (including `_context`, `?context`, `_comments`) and
 *   keeps all untouched rows' `rawRecord` intact for zero-diff serialization.
 */
export function updateLocalizationCsvCell(
  doc: ParsedLocalizationCsv,
  rowIndex: number,
  locale: string,
  nextValue: string,
  baselineDoc?: ParsedLocalizationCsv
): ParsedLocalizationCsv {
  if (rowIndex < 0 || rowIndex >= doc.rows.length) return doc;
  const col = doc.localeColumns.find((c) => c.locale === locale);
  if (!col) return doc;

  const existingRow = doc.rows[rowIndex];
  const currentValue = existingRow.cells[col.colIndex] ?? "";
  if (currentValue === nextValue) return doc;

  const next = cloneParsedLocalizationCsv(doc);
  const targetRow = next.rows[rowIndex];
  const requiredLen = Math.max(next.headers.length, col.colIndex + 1);
  while (targetRow.cells.length < requiredLen) {
    targetRow.cells.push("");
  }
  targetRow.cells[col.colIndex] = nextValue;
  targetRow.modified = true;
  targetRow.rawRecord = undefined;

  if (baselineDoc) {
    return reconcileCsvRawRecordsWithBaseline(baselineDoc, next);
  }
  return next;
}

/**
 * Appends a new translation key row to a localization CSV document.
 * Inserts immediately after the last non-empty data row so trailing blank lines (if any)
 * do not leave awkward gaps, while filling all non-locale helper columns with empty strings.
 */
export function appendLocalizationCsvRow(
  doc: ParsedLocalizationCsv,
  key: string,
  translations: Readonly<Record<string, string>>
): { nextDoc: ParsedLocalizationCsv; insertedRowIndex: number } {
  const next = cloneParsedLocalizationCsv(doc);
  const cells = new Array<string>(next.headers.length).fill("");
  cells[next.keyColIndex] = key;

  for (const col of next.localeColumns) {
    const val = translations[col.locale];
    if (val !== undefined) {
      cells[col.colIndex] = val;
    }
  }

  // Insert right after the last non-empty row (skipping trailing blank rows)
  let insertAt = next.rows.length;
  while (insertAt > 0) {
    const prev = next.rows[insertAt - 1];
    const isBlankRow = prev.cells.every((c) => c.trim() === "");
    if (!isBlankRow) break;
    insertAt--;
  }

  next.rows.splice(insertAt, 0, {
    cells,
    modified: true,
    rawRecord: undefined,
  });

  return { nextDoc: next, insertedRowIndex: insertAt };
}

/**
 * Builds the project-level aggregated localization index across all detected localization CSVs.
 * Priority: registered CSVs in `project.godot` declaration order first, then unregistered CSVs
 * sorted by `resPath`. Duplicate keys across CSVs resolve to the highest-priority first hit.
 */
export function buildProjectLocalizationIndex(
  csvDocs: readonly ParsedLocalizationCsv[]
): ProjectLocalizationIndex {
  const sorted = [...csvDocs].sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    return a.resPath.localeCompare(b.resPath);
  });

  const csvOrder: string[] = [];
  const availableLocales: string[] = [];
  const seenLocales = new Set<string>();
  const entriesByKey: Record<string, LocalizationEntry> = {};

  for (const doc of sorted) {
    csvOrder.push(doc.resPath);
    const csvLocales: string[] = [];
    for (const col of doc.localeColumns) {
      csvLocales.push(col.locale);
      if (!seenLocales.has(col.locale)) {
        seenLocales.add(col.locale);
        availableLocales.push(col.locale);
      }
    }

    for (let rowIndex = 0; rowIndex < doc.rows.length; rowIndex++) {
      const row = doc.rows[rowIndex];
      const rawKey = row.cells[doc.keyColIndex] ?? "";
      if (!rawKey || !rawKey.trim()) continue;
      if (Object.prototype.hasOwnProperty.call(entriesByKey, rawKey)) continue;

      const locales: Record<string, string> = {};
      for (const col of doc.localeColumns) {
        locales[col.locale] = row.cells[col.colIndex] ?? "";
      }

      entriesByKey[rawKey] = {
        key: rawKey,
        csvResPath: doc.resPath,
        csvFileName: doc.fileName,
        rowIndex,
        locales,
        csvLocales,
      };
    }
  }

  return {
    csvOrder,
    availableLocales,
    entriesByKey,
  };
}

/**
 * Computes semantic dirty state for a single localization CSV against its baseline snapshot.
 * Recomputing on Undo/Redo guarantees that undoing after a save re-marks dirty, and undoing
 * back to baseline accurately clears dirty state.
 */
export function computeCsvDirtyState(
  baselineDoc: ParsedLocalizationCsv,
  currentDoc: ParsedLocalizationCsv
): CsvDirtyState {
  const baseByKey = new Map<string, Record<string, string>>();
  for (const row of baselineDoc.rows) {
    const key = row.cells[baselineDoc.keyColIndex] ?? "";
    if (!key || !key.trim() || baseByKey.has(key)) continue;
    const map: Record<string, string> = {};
    for (const col of baselineDoc.localeColumns) {
      map[col.locale] = row.cells[col.colIndex] ?? "";
    }
    baseByKey.set(key, map);
  }

  const dirtyLocalesByKey: Record<string, string[]> = {};
  const seenCurrKeys = new Set<string>();

  for (const row of currentDoc.rows) {
    const key = row.cells[currentDoc.keyColIndex] ?? "";
    if (!key || !key.trim() || seenCurrKeys.has(key)) continue;
    seenCurrKeys.add(key);

    const baseVals = baseByKey.get(key);
    if (!baseVals) {
      dirtyLocalesByKey[key] = [
        "__new__",
        ...currentDoc.localeColumns.map((c) => c.locale),
      ];
      continue;
    }

    const diffLocales: string[] = [];
    for (const col of currentDoc.localeColumns) {
      const currVal = row.cells[col.colIndex] ?? "";
      const baseVal = baseVals[col.locale] ?? "";
      if (currVal !== baseVal) {
        diffLocales.push(col.locale);
      }
    }
    if (diffLocales.length > 0) {
      dirtyLocalesByKey[key] = diffLocales;
    }
  }

  let structuralDirty = baselineDoc.rows.length !== currentDoc.rows.length;
  if (!structuralDirty) {
    for (let i = 0; i < currentDoc.rows.length; i++) {
      if (
        !areRowCellsSemanticallyEqual(
          baselineDoc.rows[i].cells,
          currentDoc.rows[i].cells
        )
      ) {
        structuralDirty = true;
        break;
      }
    }
  }

  const isDirty =
    Object.keys(dirtyLocalesByKey).length > 0 || structuralDirty;

  return {
    isDirty,
    dirtyLocalesByKey,
  };
}
