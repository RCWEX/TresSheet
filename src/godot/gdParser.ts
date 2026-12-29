import {
  GdClassDef,
  GdEnumDef,
  GdEnumOption,
  GdExportRange,
  GdFieldDef,
  GdFieldKind,
  GdProjectIndex,
  GdScriptFileInput,
  TresValue,
} from "./types";
import { integerLiteral } from "./numericValue";

const BUILTIN_EXT_RESOURCE_TYPES = new Set([
  "Texture",
  "Texture2D",
  "CompressedTexture2D",
  "AtlasTexture",
  "ImageTexture",
  "PackedScene",
  "AudioStream",
  "AudioStreamWAV",
  "AudioStreamOggVorbis",
  "AudioStreamMP3",
  "Font",
  "FontFile",
  "SystemFont",
  "Theme",
  "TileSet",
  "Shader",
  "Material",
  "ShaderMaterial",
  "CanvasItemMaterial",
  "Script",
  "GDScript",
]);

const BUILTIN_READONLY_TYPES = new Set([
  "Curve",
  "Curve2D",
  "Curve3D",
  "Gradient",
  "GradientTexture1D",
  "GradientTexture2D",
  "StyleBox",
  "StyleBoxFlat",
  "StyleBoxTexture",
  "StyleBoxEmpty",
  "Shape2D",
  "Shape3D",
  "Dictionary",
  "Callable",
  "Signal",
  "NodePath",
  "Rect2",
  "Rect2i",
  "Vector3",
  "Vector3i",
  "Vector4",
  "Vector4i",
  "Transform2D",
  "Transform3D",
  "Basis",
  "Quaternion",
  "AABB",
  "PackedByteArray",
  "PackedInt32Array",
  "PackedInt64Array",
  "PackedFloat32Array",
  "PackedFloat64Array",
  "PackedStringArray",
  "PackedVector2Array",
  "PackedVector3Array",
  "PackedColorArray",
]);

const GODOT_NAMED_COLORS: Record<string, [number, number, number, number]> = {
  WHITE: [1, 1, 1, 1],
  BLACK: [0, 0, 0, 1],
  RED: [1, 0, 0, 1],
  GREEN: [0, 1, 0, 1],
  BLUE: [0, 0, 1, 1],
  YELLOW: [1, 1, 0, 1],
  CYAN: [0, 1, 1, 1],
  MAGENTA: [1, 0, 1, 1],
  GRAY: [0.745, 0.745, 0.745, 1],
  TRANSPARENT: [1, 1, 1, 0],
  ORANGE: [1, 0.647, 0, 1],
  PURPLE: [0.627, 0.125, 0.941, 1],
};

function stripInlineComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === "#" && !inSingle && !inDouble) {
      return line.slice(0, i);
    }
  }
  return line;
}

function splitTopLevelArgs(input: string): string[] {
  const result: string[] = [];
  let current = "";
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (!inSingle && !inDouble) {
      if (ch === "(" || ch === "[" || ch === "{") depth++;
      else if (ch === ")" || ch === "]" || ch === "}") depth--;
      else if (ch === "," && depth === 0) {
        result.push(current.trim());
        current = "";
        continue;
      }
    }
    current += ch;
  }
  if (current.trim().length > 0) result.push(current.trim());
  return result;
}

function countBracketDelta(input: string): number {
  let delta = 0;
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (!inSingle && !inDouble) {
      if (ch === "(" || ch === "[" || ch === "{") delta++;
      else if (ch === ")" || ch === "]" || ch === "}") delta--;
    }
  }
  return delta;
}

function splitTopLevelColonPair(input: string): [string, string] | null {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (!inSingle && !inDouble) {
      if (ch === "(" || ch === "[" || ch === "{") depth++;
      else if (ch === ")" || ch === "]" || ch === "}") depth--;
      else if (ch === ":" && depth === 0) {
        return [input.slice(0, i).trim(), input.slice(i + 1).trim()];
      }
    }
  }
  return null;
}

function unquoteString(s: string): string {
  const trimmed = s.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed
      .slice(1, -1)
      .replace(/\\n/g, "\n")
      .replace(/\\t/g, "\t")
      .replace(/\\"/g, '"')
      .replace(/\\'/g, "'")
      .replace(/\\\\/g, "\\");
  }
  return trimmed;
}

function parseEnumBody(body: string): GdEnumOption[] {
  const cleanedLines = body
    .split(/\r?\n/)
    .map((l) => stripInlineComment(l).trim())
    .filter((l) => l.length > 0)
    .join(" ");
  const items = cleanedLines
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const options: GdEnumOption[] = [];
  let nextVal = 0;
  for (const item of items) {
    const eqIdx = item.indexOf("=");
    if (eqIdx !== -1) {
      const name = item.slice(0, eqIdx).trim();
      const valStr = item.slice(eqIdx + 1).trim();
      const parsed = Number(valStr);
      const val = Number.isFinite(parsed) ? parsed : nextVal;
      if (name) {
        options.push({ name, value: val });
        nextVal = val + 1;
      }
    } else {
      options.push({ name: item, value: nextVal });
      nextVal++;
    }
  }
  return options;
}

function parseExportEnumArgs(argsStr: string, isFlags: boolean): GdEnumOption[] {
  const args = splitTopLevelArgs(argsStr);
  const options: GdEnumOption[] = [];
  let nextVal = 0;
  for (let i = 0; i < args.length; i++) {
    const raw = unquoteString(args[i]);
    const colonIdx = raw.indexOf(":");
    if (colonIdx !== -1) {
      const name = raw.slice(0, colonIdx).trim();
      const num = Number(raw.slice(colonIdx + 1).trim());
      const value = Number.isFinite(num) ? num : isFlags ? 1 << i : nextVal;
      options.push({ name, value });
      nextVal = value + 1;
    } else {
      const value = isFlags ? 1 << i : nextVal;
      options.push({ name: raw, value });
      nextVal++;
    }
  }
  return options;
}

function parseExportRangeArgs(argsStr: string): GdExportRange | undefined {
  const args = splitTopLevelArgs(argsStr);
  if (args.length < 2) return undefined;
  const min = Number(args[0]);
  const max = Number(args[1]);
  if (!Number.isFinite(min) || !Number.isFinite(max)) return undefined;
  let step: number | undefined;
  const hints: string[] = [];
  for (let i = 2; i < args.length; i++) {
    const a = args[i].trim();
    if (i === 2 && !a.startsWith('"') && !a.startsWith("'")) {
      const n = Number(a);
      if (Number.isFinite(n)) {
        step = n;
        continue;
      }
    }
    hints.push(unquoteString(a));
  }
  return { min, max, step, hints };
}

interface ParsedScriptRaw {
  className?: string;
  extendsName: string;
  extendsIsPath: boolean;
  isAbstract: boolean;
  resPath: string;
  uid?: string;
  enums: Record<string, GdEnumDef>;
  rawFields: RawParsedField[];
}

// Godot 4 follows Unicode UAX #31 identifiers (plus leading underscore)
const GD_IDENT_SRC = "[\\p{ID_Start}_]\\p{ID_Continue}*";
const SCRIPT_HEADER_ANNOTATION_RE =
  /^(?:@(?:tool|abstract|icon\s*\((?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^)]*)\))\s+)+/;
const CLASS_NAME_STMT_RE = new RegExp(
  `^class_name\\s+(${GD_IDENT_SRC})(?:\\s*;\\s*(.*)|\\s+(.*)|\\s*$)`,
  "u"
);
const EXTENDS_QUOTED_STMT_RE =
  /^extends\s+("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')(?:\s*;\s*(.*)|\s+(.*)|\s*$)/;
const EXTENDS_IDENT_STMT_RE = new RegExp(
  `^extends\\s+(${GD_IDENT_SRC}(?:\\.${GD_IDENT_SRC})*)(?:\\s*;\\s*(.*)|\\s+(.*)|\\s*$)`,
  "u"
);
const ENUM_START_RE = new RegExp(`^enum\\s+(${GD_IDENT_SRC})\\s*\\{(.*)$`, "u");
const VAR_DECL_RE = new RegExp(
  `^(${GD_IDENT_SRC})\\s*(?::\\s*([^=:\\n]+?))?\\s*(?::?=\\s*(.+))?$`,
  "u"
);

function normalizeResPath(rawPath: string): string {
  const body = rawPath.replace(/^res:\/\//, "").replace(/\\/g, "/");
  const stack: string[] = [];
  for (const seg of body.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (stack.length > 0) stack.pop();
    } else {
      stack.push(seg);
    }
  }
  return `res://${stack.join("/")}`;
}

function resolveRelativeResPath(fromResPath: string, target: string): string {
  const clean = target.trim().replace(/\\/g, "/");
  if (clean.startsWith("res://")) {
    return normalizeResPath(clean);
  }
  const fromBody = fromResPath.replace(/^res:\/\//, "");
  const lastSlash = fromBody.lastIndexOf("/");
  const baseDir = lastSlash === -1 ? "" : fromBody.slice(0, lastSlash);
  const combined = baseDir ? `res://${baseDir}/${clean}` : `res://${clean}`;
  return normalizeResPath(combined);
}

interface RawParsedField {
  name: string;
  rawType: string;
  defaultExpr?: string;
  exportAnnotation: string; // e.g. "@export", "@export_range", "@export_enum", ...
  exportArgs?: string;
  multiline: boolean;
  category?: string;
  group?: string;
  subgroup?: string;
  docComment?: string;
}

/**
 * Parses a single GDScript file into raw class, enum, and @export field metadata.
 */
export function parseSingleGdScript(input: GdScriptFileInput): ParsedScriptRaw {
  const normalizedContent = input.content.replace(/^\uFEFF/, "");
  const lines = normalizedContent.split(/\r?\n/);
  let className: string | undefined;
  let extendsName = "RefCounted";
  let extendsIsPath = false;
  let hasExplicitExtends = false;
  let isAbstract = false;
  let pendingClassAbstract = false;
  const enums: Record<string, GdEnumDef> = {};
  const rawFields: RawParsedField[] = [];

  let currentCategory: string | undefined;
  let currentGroup: string | undefined;
  let currentSubgroup: string | undefined;
  let docLines: string[] = [];
  let pendingAnnotations: { name: string; args?: string }[] = [];

  let i = 0;
  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    // Skip empty lines: reset doc comment if no pending export annotations
    if (trimmed === "") {
      if (pendingAnnotations.length === 0) {
        docLines = [];
      }
      i++;
      continue;
    }

    // Doc comment ## ...
    if (trimmed.startsWith("##")) {
      docLines.push(trimmed.replace(/^##\s?/, ""));
      i++;
      continue;
    }

    // Regular comment # ...
    if (trimmed.startsWith("#")) {
      i++;
      continue;
    }

    // Only parse top-level declarations (indent 0)
    const indent = rawLine.length - rawLine.trimStart().length;
    if (indent > 0) {
      i++;
      continue;
    }

    const code = stripInlineComment(rawLine).trim();

    // Standalone script-level header annotations (e.g. `@abstract`, `@tool`, `@icon(...)`)
    if (/^@(?:tool|abstract|icon\s*\((?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^)]*)\))(?:\s+@(?:tool|abstract|icon\s*\((?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^)]*)\)))*$/.test(code)) {
      if (/(?:^|\s)@abstract(?:\s|$)/.test(code)) {
        pendingClassAbstract = true;
      }
      docLines = [];
      i++;
      continue;
    }

    // class_name / extends (supports Unicode names, swapped order, same-line, `;`, quoted paths,
    // and optional leading @tool / @abstract / @icon(...) script annotations)
    const headerPrefixMatch = SCRIPT_HEADER_ANNOTATION_RE.exec(code);
    const headerPrefixHasAbstract =
      headerPrefixMatch !== null &&
      /(?:^|\s)@abstract(?:\s|$)/.test(headerPrefixMatch[0]);
    let headerRest = code.replace(SCRIPT_HEADER_ANNOTATION_RE, "").trim();
    let matchedHeader = false;
    while (headerRest.length > 0) {
      const cnMatch = CLASS_NAME_STMT_RE.exec(headerRest);
      if (cnMatch) {
        if (!className) className = cnMatch[1];
        matchedHeader = true;
        headerRest = (cnMatch[2] ?? cnMatch[3] ?? "").trim();
        continue;
      }
      const extQuoted = EXTENDS_QUOTED_STMT_RE.exec(headerRest);
      if (extQuoted) {
        if (!hasExplicitExtends) {
          extendsName = unquoteString(extQuoted[1]);
          extendsIsPath = true;
          hasExplicitExtends = true;
        }
        matchedHeader = true;
        headerRest = (extQuoted[2] ?? extQuoted[3] ?? "").trim();
        continue;
      }
      const extIdent = EXTENDS_IDENT_STMT_RE.exec(headerRest);
      if (extIdent) {
        if (!hasExplicitExtends) {
          extendsName = extIdent[1];
          extendsIsPath = false;
          hasExplicitExtends = true;
        }
        matchedHeader = true;
        headerRest = (extIdent[2] ?? extIdent[3] ?? "").trim();
        continue;
      }
      break;
    }
    if (matchedHeader) {
      if (pendingClassAbstract || headerPrefixHasAbstract) {
        isAbstract = true;
      }
      pendingClassAbstract = false;
      docLines = [];
      i++;
      continue;
    }

    // Any non-header declaration (such as `@abstract\nfunc foo():` or `var` / `enum`) cancels pending class-level `@abstract`
    pendingClassAbstract = false;

    // enum Name { ... } (single-line or multi-line)
    const enumStart = ENUM_START_RE.exec(code);
    if (enumStart) {
      const enumName = enumStart[1];
      let body = enumStart[2];
      while (!body.includes("}") && i + 1 < lines.length) {
        i++;
        body += "\n" + lines[i];
      }
      const closeIdx = body.indexOf("}");
      if (closeIdx !== -1) {
        body = body.slice(0, closeIdx);
      }
      const values = parseEnumBody(body);
      enums[enumName] = {
        name: enumName,
        fullName: enumName, // updated once className is known
        values,
      };
      docLines = [];
      i++;
      continue;
    }

    // Structural grouping annotations: @export_category / @export_group / @export_subgroup
    const catMatch = /^@export_category\s*\((.+)\)\s*$/.exec(code);
    if (catMatch) {
      const args = splitTopLevelArgs(catMatch[1]);
      currentCategory = args[0] ? unquoteString(args[0]) : undefined;
      currentGroup = undefined;
      currentSubgroup = undefined;
      docLines = [];
      i++;
      continue;
    }

    const grpMatch = /^@export_group\s*\((.+)\)\s*$/.exec(code);
    if (grpMatch) {
      const args = splitTopLevelArgs(grpMatch[1]);
      const name = args[0] ? unquoteString(args[0]) : "";
      currentGroup = name || undefined;
      currentSubgroup = undefined;
      docLines = [];
      i++;
      continue;
    }

    const subGrpMatch = /^@export_subgroup\s*\((.+)\)\s*$/.exec(code);
    if (subGrpMatch) {
      const args = splitTopLevelArgs(subGrpMatch[1]);
      const name = args[0] ? unquoteString(args[0]) : "";
      currentSubgroup = name || undefined;
      docLines = [];
      i++;
      continue;
    }

    // Extract any @export* annotations on this line (possibly followed by `var ...` on the same line)
    let rest = code;
    while (rest.startsWith("@")) {
      const annMatch = /^(@[A-Za-z_]\w*)(?:\s*\(([^)]*)\))?\s*(.*)$/.exec(rest);
      if (!annMatch) break;
      const annName = annMatch[1];
      const annArgs = annMatch[2];
      rest = annMatch[3];
      if (annName.startsWith("@export")) {
        pendingAnnotations.push({ name: annName, args: annArgs });
      }
    }

    // If line has `var ...` and we have pending @export annotations
    if (rest.startsWith("var ") && pendingAnnotations.length > 0) {
      // Handle var declaration:
      // var foo: Type = default
      // var foo: Type
      // var foo := default
      // var foo = default
      // Also handle inline setter/getter `:` at end
      const varBody = rest.slice(4).trim();
      const varMatch = VAR_DECL_RE.exec(varBody);

      if (varMatch) {
        const fieldName = varMatch[1];
        let rawType = varMatch[2] ? varMatch[2].trim() : "";
        let defaultExpr = varMatch[3] ? varMatch[3].trim() : undefined;

        // Strip trailing `:` from getter/setter syntax (e.g. `var x: int = 0:`)
        if (defaultExpr && defaultExpr.endsWith(":")) {
          defaultExpr = defaultExpr.slice(0, -1).trim();
        }
        if (rawType.endsWith(":")) {
          rawType = rawType.slice(0, -1).trim();
        }

        // Handle multi-line array/dict default if brackets unclosed (string-aware)
        if (defaultExpr) {
          let openCount = countBracketDelta(defaultExpr);
          while (openCount > 0 && i + 1 < lines.length) {
            i++;
            const nextCode = stripInlineComment(lines[i]).trim();
            if (!nextCode) continue;
            defaultExpr += " " + nextCode;
            openCount += countBracketDelta(nextCode);
          }
          if (defaultExpr.endsWith(":")) {
            defaultExpr = defaultExpr.slice(0, -1).trim();
          }
        }

        // Infer rawType from defaultExpr when omitted
        if (!rawType && defaultExpr) {
          rawType = inferTypeFromDefault(defaultExpr);
        }

        // Determine primary export annotation
        const primary =
          pendingAnnotations.find((a) => a.name !== "@export") ??
          pendingAnnotations[0];
        const isMultiline = pendingAnnotations.some(
          (a) => a.name === "@export_multiline"
        );

        rawFields.push({
          name: fieldName,
          rawType: rawType || "Variant",
          defaultExpr,
          exportAnnotation: primary.name,
          exportArgs: primary.args,
          multiline: isMultiline,
          category: currentCategory,
          group: currentGroup,
          subgroup: currentSubgroup,
          docComment: docLines.length > 0 ? docLines.join("\n") : undefined,
        });
      }

      pendingAnnotations = [];
      docLines = [];
      i++;
      continue;
    }

    // If line is not another annotation and not `var`, clear pending annotations
    if (rest.length > 0) {
      pendingAnnotations = [];
      docLines = [];
    }

    i++;
  }

  // Fill fullName on enums
  const prefix = className ? `${className}.` : "";
  for (const key of Object.keys(enums)) {
    enums[key].fullName = `${prefix}${key}`;
  }

  return {
    className,
    extendsName,
    extendsIsPath,
    isAbstract,
    resPath: input.resPath,
    uid: input.uid,
    enums,
    rawFields,
  };
}

function inferTypeFromDefault(expr: string): string {
  const t = expr.trim();
  if (t === "true" || t === "false") return "bool";
  if (/^-?\d+$/.test(t)) return "int";
  if (/^-?\d+\.\d+(?:e[+-]?\d+)?$/i.test(t)) return "float";
  if (t.startsWith('"') || t.startsWith("'")) return "String";
  if (t.startsWith('&"') || t.startsWith("&'")) return "StringName";
  if (t.startsWith("Vector2i(") || t.startsWith("Vector2i.")) return "Vector2i";
  if (t.startsWith("Vector2(") || t.startsWith("Vector2.")) return "Vector2";
  if (t.startsWith("Color(") || t.startsWith("Color.")) return "Color";
  if (t.startsWith("[")) return "Array";
  if (t.startsWith("{")) return "Dictionary";
  return "Variant";
}

interface ParseDefaultDictContext {
  keyKind?: GdFieldKind;
  keyRawType?: string;
  keyEnumDef?: GdEnumDef;
  valueKind?: GdFieldKind;
  valueRawType?: string;
  valueEnumDef?: GdEnumDef;
  valueElementKind?: GdFieldKind;
}

function parseDefaultValue(
  expr: string | undefined,
  kind: GdFieldKind,
  enumDef?: GdEnumDef,
  inlineEnumOptions?: GdEnumOption[],
  elementKind?: GdFieldKind,
  rawType?: string,
  dictCtx?: ParseDefaultDictContext
): TresValue | undefined {
  const normRaw = rawType ? rawType.replace(/\s+/g, "").trim() : "";

  if (!expr) {
    // Implicit Godot default values
    switch (kind) {
      case "int":
      case "enum":
      case "flags":
        return { kind: "int", value: 0 };
      case "float":
        return { kind: "float", value: 0.0 };
      case "bool":
        return { kind: "bool", value: false };
      case "String":
      case "file":
        return { kind: "string", value: "" };
      case "StringName":
        return { kind: "string_name", value: "" };
      case "Vector2":
        return { kind: "vector2", x: 0, y: 0 };
      case "Vector2i":
        return { kind: "vector2i", x: 0, y: 0 };
      case "Color":
        return { kind: "color", r: 0, g: 0, b: 0, a: 1 };
      case "array":
        return { kind: "array", items: [] };
      case "dictionary":
        return { kind: "dict", entries: [] };
      case "ext_resource":
      case "sub_resource":
        return { kind: "null" };
      case "readonly":
        if (normRaw === "Dictionary" || normRaw.startsWith("Dictionary[")) {
          return { kind: "dict", entries: [] };
        }
        if (normRaw === "Array") {
          return { kind: "array", items: [] };
        }
        if (normRaw === "NodePath") {
          return { kind: "raw", text: 'NodePath("")' };
        }
        return undefined;
      default:
        return undefined;
    }
  }

  const t = expr.trim();
  if (t === "null") return { kind: "null" };
  if (t === "true") return { kind: "bool", value: true };
  if (t === "false") return { kind: "bool", value: false };

  if (kind === "int" || kind === "flags") {
    if (/^[+-]?\d+$/.test(t)) return integerLiteral(t);
    const n = Number(t);
    if (Number.isFinite(n)) return { kind: "int", value: Math.trunc(n) };
  }

  if (kind === "float") {
    const n = Number(t);
    if (Number.isFinite(n)) return { kind: "float", value: n };
  }

  if (kind === "enum") {
    const n = Number(t);
    if (Number.isFinite(n)) return { kind: "int", value: Math.trunc(n) };
    // Resolve EnumName.MEMBER or Class.EnumName.MEMBER or plain MEMBER
    const parts = t.split(".");
    const member = parts[parts.length - 1];
    const opts = enumDef?.values ?? inlineEnumOptions ?? [];
    const hit = opts.find((o) => o.name === member);
    if (hit) return { kind: "int", value: hit.value };
    // String enum
    if (t.startsWith('"') || t.startsWith("'")) {
      return { kind: "string", value: unquoteString(t) };
    }
    return { kind: "int", value: opts[0]?.value ?? 0 };
  }

  if (kind === "String" || kind === "file") {
    if (t.startsWith('"') || t.startsWith("'")) {
      return { kind: "string", value: unquoteString(t) };
    }
  }

  if (kind === "StringName") {
    if (t.startsWith('&"') || t.startsWith("&'")) {
      return { kind: "string_name", value: unquoteString(t.slice(1)) };
    }
    if (t.startsWith('"') || t.startsWith("'")) {
      return { kind: "string_name", value: unquoteString(t) };
    }
  }

  if (kind === "Vector2") {
    if (t === "Vector2.ZERO") return { kind: "vector2", x: 0, y: 0 };
    if (t === "Vector2.ONE") return { kind: "vector2", x: 1, y: 1 };
    const m = /^Vector2\s*\(\s*([^,]+)\s*,\s*([^)]+)\s*\)$/.exec(t);
    if (m) return { kind: "vector2", x: Number(m[1]) || 0, y: Number(m[2]) || 0 };
  }

  if (kind === "Vector2i") {
    if (t === "Vector2i.ZERO") return { kind: "vector2i", x: 0, y: 0 };
    if (t === "Vector2i.ONE") return { kind: "vector2i", x: 1, y: 1 };
    const m = /^Vector2i\s*\(\s*([^,]+)\s*,\s*([^)]+)\s*\)$/.exec(t);
    if (m) {
      return {
        kind: "vector2i",
        x: Math.trunc(Number(m[1]) || 0),
        y: Math.trunc(Number(m[2]) || 0),
      };
    }
  }

  if (kind === "Color") {
    if (t.startsWith("Color.")) {
      const name = t.slice(6).toUpperCase();
      const rgba = GODOT_NAMED_COLORS[name];
      if (rgba) {
        return { kind: "color", r: rgba[0], g: rgba[1], b: rgba[2], a: rgba[3] };
      }
    }
    const m = /^Color\s*\(([^)]+)\)$/.exec(t);
    if (m) {
      const args = splitTopLevelArgs(m[1]);
      if (args.length >= 3) {
        return {
          kind: "color",
          r: Number(args[0]) || 0,
          g: Number(args[1]) || 0,
          b: Number(args[2]) || 0,
          a: args.length >= 4 ? Number(args[3]) : 1,
        };
      }
    }
  }

  if (kind === "array") {
    let listLiteral = t;
    const typedMatch = /^Array\s*\[[^\]]+\]\s*\(\s*(\[[\s\S]*\])\s*\)$/.exec(t);
    if (typedMatch) {
      listLiteral = typedMatch[1].trim();
    }
    if (listLiteral.startsWith("[") && listLiteral.endsWith("]")) {
      const inner = listLiteral.slice(1, -1).trim();
      if (!inner) {
        return { kind: "array", items: [] };
      }
      if (elementKind) {
        const parts = splitTopLevelArgs(inner);
        const items: TresValue[] = [];
        for (const part of parts) {
          const parsedItem = parseDefaultValue(
            part,
            elementKind,
            enumDef,
            inlineEnumOptions
          );
          if (!parsedItem) return undefined;
          items.push(parsedItem);
        }
        return { kind: "array", items };
      }
    }
  }

  if (kind === "dictionary") {
    let dictLiteral = t;
    const typedMatch =
      /^Dictionary\s*\[[^\]]+\]\s*\(\s*(\{[\s\S]*\})\s*\)$/.exec(t);
    if (typedMatch) {
      dictLiteral = typedMatch[1].trim();
    }
    if (dictLiteral.startsWith("{") && dictLiteral.endsWith("}")) {
      const inner = dictLiteral.slice(1, -1).trim();
      if (!inner) {
        return { kind: "dict", entries: [] };
      }
      if (dictCtx?.keyKind && dictCtx?.valueKind) {
        const parts = splitTopLevelArgs(inner);
        const entries: { key: TresValue; value: TresValue }[] = [];
        for (const part of parts) {
          const pair = splitTopLevelColonPair(part);
          if (!pair) return undefined;
          const [keyExpr, valExpr] = pair;
          const parsedKey = parseDefaultValue(
            keyExpr,
            dictCtx.keyKind,
            dictCtx.keyEnumDef,
            undefined,
            undefined,
            dictCtx.keyRawType
          );
          const parsedVal = parseDefaultValue(
            valExpr,
            dictCtx.valueKind,
            dictCtx.valueEnumDef,
            undefined,
            dictCtx.valueElementKind,
            dictCtx.valueRawType
          );
          if (!parsedKey || !parsedVal) return undefined;
          entries.push({ key: parsedKey, value: parsedVal });
        }
        return { kind: "dict", entries };
      }
    }
  }

  if (kind === "readonly") {
    if (
      (normRaw === "Dictionary" || normRaw.startsWith("Dictionary[")) &&
      t === "{}"
    ) {
      return { kind: "dict", entries: [] };
    }
    if (normRaw === "Array" && t === "[]") {
      return { kind: "array", items: [] };
    }
    if (normRaw === "NodePath") {
      if (t.startsWith("NodePath(") && t.endsWith(")")) {
        return { kind: "raw", text: t };
      }
      if (
        (t.startsWith('^"') && t.endsWith('"')) ||
        (t.startsWith("^'") && t.endsWith("'"))
      ) {
        return { kind: "raw", text: `NodePath("${unquoteString(t.slice(1))}")` };
      }
      if (
        (t.startsWith('"') && t.endsWith('"')) ||
        (t.startsWith("'") && t.endsWith("'"))
      ) {
        return { kind: "raw", text: `NodePath("${unquoteString(t)}")` };
      }
    }
  }

  return undefined;
}

/**
 * Indexes all GDScript files in a Godot project:
 * - Resolves class_name, extends, Resource inheritance chains
 * - Merges inherited @export fields (parent first, then child)
 * - Indexes local & cross-script enums
 * - Resolves subclasses for every Resource class (polymorphic SubResource picker)
 */
export function buildGdProjectIndex(
  scripts: GdScriptFileInput[],
  uidsByPath: Record<string, string> = {},
  projectFiles: string[] = [],
  tresScriptClasses: Record<string, string> = {},
  tresResourceTypes: Record<string, string> = {}
): GdProjectIndex {
  const parsedList = scripts.map((s) =>
    parseSingleGdScript({
      ...s,
      uid: s.uid ?? uidsByPath[s.resPath],
    })
  );

  const rawByName = new Map<string, ParsedScriptRaw>();
  const rawByPath = new Map<string, ParsedScriptRaw>();
  const rawByPathLower = new Map<string, ParsedScriptRaw>();
  const globalEnums: Record<string, GdEnumDef> = {};
  const pathsByUid: Record<string, string> = {};

  for (const [p, u] of Object.entries(uidsByPath)) {
    pathsByUid[u] = p;
  }

  for (const p of parsedList) {
    const normPath = normalizeResPath(p.resPath);
    rawByPath.set(p.resPath, p);
    rawByPath.set(normPath, p);
    rawByPathLower.set(normPath.toLowerCase(), p);
    if (p.uid) {
      uidsByPath[p.resPath] = p.uid;
      pathsByUid[p.uid] = p.resPath;
    }
    if (p.className) {
      rawByName.set(p.className, p);
    }
    for (const enumDef of Object.values(p.enums)) {
      globalEnums[enumDef.fullName] = enumDef;
    }
  }

  // Helper: resolve direct parent script raw metadata (supports class_name, res://, relative path, uid://)
  function resolveParentRaw(child: ParsedScriptRaw): ParsedScriptRaw | undefined {
    const ext = child.extendsName.trim();
    if (!ext || ext === "Resource") return undefined;

    if (child.extendsIsPath || ext.startsWith("res://") || ext.startsWith("uid://")) {
      let targetPath: string | undefined;
      if (ext.startsWith("uid://")) {
        targetPath = pathsByUid[ext];
      } else {
        targetPath = resolveRelativeResPath(child.resPath, ext);
      }
      if (!targetPath) return undefined;
      const hit =
        rawByPath.get(targetPath) ??
        rawByPathLower.get(targetPath.toLowerCase());
      return hit && hit.resPath !== child.resPath ? hit : undefined;
    }

    const byName = rawByName.get(ext);
    return byName && byName.resPath !== child.resPath ? byName : undefined;
  }

  // Helper: check if a parsed script inherits from Resource (with cycle guard)
  const isResourceByPathMemo = new Map<string, boolean>();
  function checkRawIsResource(
    raw: ParsedScriptRaw,
    visited = new Set<string>()
  ): boolean {
    if (raw.extendsName === "Resource") return true;
    if (isResourceByPathMemo.has(raw.resPath)) {
      return isResourceByPathMemo.get(raw.resPath)!;
    }
    if (visited.has(raw.resPath)) return false;
    visited.add(raw.resPath);
    const parent = resolveParentRaw(raw);
    const res = parent ? checkRawIsResource(parent, visited) : false;
    isResourceByPathMemo.set(raw.resPath, res);
    return res;
  }

  function checkIsResource(name: string): boolean {
    if (name === "Resource") return true;
    const raw = rawByName.get(name);
    return raw ? checkRawIsResource(raw) : false;
  }

  // Helper: resolve enum reference in context of a class (with cycle guard)
  function resolveEnumRef(
    typeName: string,
    ownerClass: ParsedScriptRaw
  ): GdEnumDef | undefined {
    // 1. Direct match in owner class or ancestor classes
    let cur: ParsedScriptRaw | undefined = ownerClass;
    const seen = new Set<string>();
    while (cur && !seen.has(cur.resPath)) {
      seen.add(cur.resPath);
      if (cur.enums[typeName]) return cur.enums[typeName];
      cur = resolveParentRaw(cur);
    }
    // 2. Qualified Cross-script enum: ClassName.EnumName
    if (globalEnums[typeName]) return globalEnums[typeName];
    return undefined;
  }

  function classifyType(
    rawType: string,
    owner: ParsedScriptRaw,
    annotation?: string,
    annotationArgs?: string
  ): {
    kind: GdFieldKind;
    elementKind?: GdFieldKind;
    elementRawType?: string;
    keyKind?: GdFieldKind;
    keyRawType?: string;
    keyEnumRef?: string;
    keyResourceType?: string;
    valueKind?: GdFieldKind;
    valueRawType?: string;
    valueEnumRef?: string;
    valueResourceType?: string;
    valueElementKind?: GdFieldKind;
    valueElementRawType?: string;
    resourceType?: string;
    enumRef?: string;
    inlineEnumOptions?: GdEnumOption[];
    range?: GdExportRange;
    fileFilters?: string[];
  } {
    const t = rawType.trim();

    if (annotation === "@export_enum" && annotationArgs) {
      return {
        kind: "enum",
        inlineEnumOptions: parseExportEnumArgs(annotationArgs, false),
      };
    }
    if (annotation === "@export_flags" && annotationArgs) {
      return {
        kind: "flags",
        inlineEnumOptions: parseExportEnumArgs(annotationArgs, true),
      };
    }
    if (annotation === "@export_file" || annotation === "@export_dir") {
      const filters = annotationArgs
        ? splitTopLevelArgs(annotationArgs).map(unquoteString)
        : [];
      return { kind: "file", fileFilters: filters };
    }
    if (annotation === "@export_multiline" && (t === "" || t === "Variant")) {
      return { kind: "String" };
    }

    const range =
      annotation === "@export_range" && annotationArgs
        ? parseExportRangeArgs(annotationArgs)
        : undefined;

    // Typed Array: Array[T]
    const arrMatch = /^Array\s*\[\s*(.+)\s*\]$/.exec(t);
    if (arrMatch) {
      const elemRaw = arrMatch[1].trim();
      const elemInfo = classifyType(elemRaw, owner);
      return {
        kind: "array",
        elementKind: elemInfo.kind,
        elementRawType: elemRaw,
        resourceType: elemInfo.resourceType,
        enumRef: elemInfo.enumRef,
        inlineEnumOptions: elemInfo.inlineEnumOptions,
      };
    }
    if (t === "Array") {
      return { kind: "readonly" };
    }

    // Typed Dictionary (Godot 4.4+): Dictionary[K, V]
    const dictMatch = /^Dictionary\s*\[\s*(.+)\s*\]$/.exec(t);
    if (dictMatch) {
      const args = splitTopLevelArgs(dictMatch[1]);
      if (args.length === 2) {
        const keyRaw = args[0].trim();
        const valRaw = args[1].trim();
        const keyInfo = classifyType(keyRaw, owner);
        const valInfo = classifyType(valRaw, owner);
        return {
          kind: "dictionary",
          keyKind: keyInfo.kind,
          keyRawType: keyRaw,
          keyEnumRef: keyInfo.enumRef,
          keyResourceType: keyInfo.resourceType,
          valueKind: valInfo.kind,
          valueRawType: valRaw,
          valueEnumRef: valInfo.enumRef,
          valueResourceType: valInfo.resourceType,
          valueElementKind: valInfo.elementKind,
          valueElementRawType: valInfo.elementRawType,
        };
      }
      return { kind: "readonly" };
    }

    if (t === "int") return { kind: "int", range };
    if (t === "float") return { kind: "float", range };
    if (t === "bool") return { kind: "bool" };
    if (t === "String") return { kind: "String" };
    if (t === "StringName") return { kind: "StringName" };
    if (t === "Vector2") return { kind: "Vector2" };
    if (t === "Vector2i") return { kind: "Vector2i" };
    if (t === "Color") return { kind: "Color" };

    // Enum (local or cross-script)
    const enumDef = resolveEnumRef(t, owner);
    if (enumDef) {
      return { kind: "enum", enumRef: enumDef.fullName };
    }

    // Generic built-in Resource or custom project Resource class -> sub_resource (supports inline & ext_resource)
    if (t === "Resource" || (rawByName.has(t) && checkIsResource(t))) {
      return { kind: "sub_resource", resourceType: t };
    }

    // Built-in external resource type (Texture2D, PackedScene, etc.)
    if (BUILTIN_EXT_RESOURCE_TYPES.has(t)) {
      return { kind: "ext_resource", resourceType: t };
    }

    // Known built-in readonly types (Curve, Gradient, Dictionary, etc.)
    if (BUILTIN_READONLY_TYPES.has(t)) {
      return { kind: "readonly" };
    }

    return { kind: "readonly" };
  }

  // Build GdClassDef map
  const classes: Record<string, GdClassDef> = {};
  const classesByPath: Record<string, GdClassDef> = {};
  const classesByUid: Record<string, GdClassDef> = {};
  const ownFieldsByPath = new Map<string, GdFieldDef[]>();

  function getOwnFieldsForRaw(raw: ParsedScriptRaw): GdFieldDef[] {
    const cached = ownFieldsByPath.get(raw.resPath);
    if (cached) return cached;
    const definedIn = raw.className ?? raw.resPath;
    const fields: GdFieldDef[] = raw.rawFields.map((rf) => {
      const info = classifyType(
        rf.rawType,
        raw,
        rf.exportAnnotation,
        rf.exportArgs
      );
      const enumDef = info.enumRef ? globalEnums[info.enumRef] : undefined;
      const keyEnumDef = info.keyEnumRef
        ? globalEnums[info.keyEnumRef]
        : undefined;
      const valueEnumDef = info.valueEnumRef
        ? globalEnums[info.valueEnumRef]
        : undefined;
      const defaultValue = parseDefaultValue(
        rf.defaultExpr,
        info.kind,
        enumDef,
        info.inlineEnumOptions,
        info.elementKind,
        rf.rawType,
        info.kind === "dictionary"
          ? {
              keyKind: info.keyKind,
              keyRawType: info.keyRawType,
              keyEnumDef,
              valueKind: info.valueKind,
              valueRawType: info.valueRawType,
              valueEnumDef,
              valueElementKind: info.valueElementKind,
            }
          : undefined
      );
      return {
        name: rf.name,
        rawType: rf.rawType,
        kind: info.kind,
        elementKind: info.elementKind,
        elementRawType: info.elementRawType,
        keyKind: info.keyKind,
        keyRawType: info.keyRawType,
        keyEnumRef: info.keyEnumRef,
        keyResourceType: info.keyResourceType,
        valueKind: info.valueKind,
        valueRawType: info.valueRawType,
        valueEnumRef: info.valueEnumRef,
        valueResourceType: info.valueResourceType,
        valueElementKind: info.valueElementKind,
        valueElementRawType: info.valueElementRawType,
        resourceType: info.resourceType,
        enumRef: info.enumRef,
        inlineEnumOptions: info.inlineEnumOptions,
        range: info.range,
        fileFilters: info.fileFilters,
        multiline: rf.multiline,
        category: rf.category,
        group: rf.group,
        subgroup: rf.subgroup,
        defaultExpr: rf.defaultExpr,
        defaultValue,
        docComment: rf.docComment,
        definedIn,
      };
    });
    ownFieldsByPath.set(raw.resPath, fields);
    return fields;
  }

  for (const raw of parsedList) {
    if (!raw.className) continue;
    const isResource = checkRawIsResource(raw);
    const ownFields = getOwnFieldsForRaw(raw);
    const directParent = resolveParentRaw(raw);
    const normalizedExtendsName =
      directParent?.className ?? raw.extendsName;

    const def: GdClassDef = {
      className: raw.className,
      extendsName: normalizedExtendsName,
      resPath: raw.resPath,
      uid: raw.uid,
      ownFields,
      allFields: [],
      enums: raw.enums,
      isResource,
      ...(raw.isAbstract ? { isAbstract: true } : {}),
      subclasses: [],
    };
    classes[def.className] = def;
    classesByPath[def.resPath] = def;
    if (def.uid) classesByUid[def.uid] = def;
  }

  // Resolve inheritance chains (allFields: ancestor -> child, child overrides same-name field,
  // including anonymous intermediate base scripts, with cycle guard)
  function resolveAllFieldsRaw(
    raw: ParsedScriptRaw,
    visited = new Set<string>()
  ): GdFieldDef[] {
    if (visited.has(raw.resPath)) return [];
    visited.add(raw.resPath);
    const parentRaw = resolveParentRaw(raw);
    const parentFields = parentRaw
      ? resolveAllFieldsRaw(parentRaw, visited)
      : [];
    const merged: GdFieldDef[] = [];
    const idxByName = new Map<string, number>();
    for (const pf of parentFields) {
      idxByName.set(pf.name, merged.length);
      merged.push(pf);
    }
    for (const ofield of getOwnFieldsForRaw(raw)) {
      const existingIdx = idxByName.get(ofield.name);
      if (existingIdx !== undefined) {
        merged[existingIdx] = ofield;
      } else {
        idxByName.set(ofield.name, merged.length);
        merged.push(ofield);
      }
    }
    return merged;
  }

  for (const cls of Object.values(classes)) {
    const raw = rawByPath.get(cls.resPath);
    cls.allFields = raw ? resolveAllFieldsRaw(raw) : cls.ownFields;
  }

  // Build transitive subclasses list for every class (traversing anonymous intermediates with cycle guard)
  for (const cls of Object.values(classes)) {
    const startRaw = rawByPath.get(cls.resPath);
    if (!startRaw) continue;
    const seen = new Set<string>([startRaw.resPath]);
    let parentRaw = resolveParentRaw(startRaw);
    while (parentRaw && !seen.has(parentRaw.resPath)) {
      seen.add(parentRaw.resPath);
      if (parentRaw.className && classes[parentRaw.className]) {
        classes[parentRaw.className].subclasses.push(cls.className);
      }
      parentRaw = resolveParentRaw(parentRaw);
    }
  }
  for (const cls of Object.values(classes)) {
    cls.subclasses.sort();
  }

  return {
    classes,
    classesByPath,
    classesByUid,
    enums: globalEnums,
    uidsByPath,
    pathsByUid,
    projectFiles,
    tresScriptClasses,
    tresResourceTypes,
  };
}

/**
 * Returns true if `candidateClass` equals `baseClass` or inherits from `baseClass`.
 */
export function isSubclassOrSame(
  index: GdProjectIndex,
  candidateClass: string | undefined,
  baseClass: string
): boolean {
  if (!candidateClass) return false;
  if (candidateClass === baseClass) return true;
  const base = index.classes[baseClass];
  return base ? base.subclasses.includes(candidateClass) : false;
}
