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
  resPath: string;
  uid?: string;
  enums: Record<string, GdEnumDef>;
  rawFields: RawParsedField[];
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
  const lines = input.content.split(/\r?\n/);
  let className: string | undefined;
  let extendsName = "RefCounted";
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

    // class_name Foo
    const cnMatch = /^class_name\s+([A-Za-z_]\w*)/.exec(code);
    if (cnMatch) {
      className = cnMatch[1];
      docLines = [];
      i++;
      continue;
    }

    // extends Bar (or extends "res://...")
    const extMatch = /^extends\s+([^\s#]+)/.exec(code);
    if (extMatch) {
      extendsName = unquoteString(extMatch[1]);
      docLines = [];
      i++;
      continue;
    }

    // enum Name { ... } (single-line or multi-line)
    const enumStart = /^enum\s+([A-Za-z_]\w*)\s*\{(.*)$/.exec(code);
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
      const varMatch =
        /^([A-Za-z_]\w*)\s*(?::\s*([^=:\n]+?))?\s*(?::?=\s*(.+))?$/.exec(varBody);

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

        // Handle multi-line array/dict default if brackets unclosed
        if (defaultExpr) {
          let openCount =
            (defaultExpr.match(/[\[\(\{]/g)?.length ?? 0) -
            (defaultExpr.match(/[\]\)\}]/g)?.length ?? 0);
          while (openCount > 0 && i + 1 < lines.length) {
            i++;
            const nextCode = stripInlineComment(lines[i]).trim();
            defaultExpr += " " + nextCode;
            openCount +=
              (nextCode.match(/[\[\(\{]/g)?.length ?? 0) -
              (nextCode.match(/[\]\)\}]/g)?.length ?? 0);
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

function parseDefaultValue(
  expr: string | undefined,
  kind: GdFieldKind,
  enumDef?: GdEnumDef,
  inlineEnumOptions?: GdEnumOption[],
  elementKind?: GdFieldKind,
  rawType?: string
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
  tresScriptClasses: Record<string, string> = {}
): GdProjectIndex {
  const parsedList = scripts.map((s) =>
    parseSingleGdScript({
      ...s,
      uid: s.uid ?? uidsByPath[s.resPath],
    })
  );

  const rawByName = new Map<string, ParsedScriptRaw>();
  const globalEnums: Record<string, GdEnumDef> = {};

  for (const p of parsedList) {
    if (p.className) {
      rawByName.set(p.className, p);
    }
    for (const enumDef of Object.values(p.enums)) {
      globalEnums[enumDef.fullName] = enumDef;
    }
  }

  // Helper: check if a class inherits from Resource
  const isResourceMemo = new Map<string, boolean>();
  function checkIsResource(name: string, visited = new Set<string>()): boolean {
    if (name === "Resource") return true;
    if (isResourceMemo.has(name)) return isResourceMemo.get(name)!;
    if (visited.has(name)) return false;
    visited.add(name);
    const raw = rawByName.get(name);
    if (!raw) {
      isResourceMemo.set(name, false);
      return false;
    }
    const res = checkIsResource(raw.extendsName, visited);
    isResourceMemo.set(name, res);
    return res;
  }

  // Helper: resolve enum reference in context of a class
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
      cur = rawByName.get(cur.extendsName);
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

  for (const raw of parsedList) {
    if (!raw.className) continue;
    const isResource = checkIsResource(raw.className);
    const ownFields: GdFieldDef[] = raw.rawFields.map((rf) => {
      const info = classifyType(
        rf.rawType,
        raw,
        rf.exportAnnotation,
        rf.exportArgs
      );
      const enumDef = info.enumRef ? globalEnums[info.enumRef] : undefined;
      const defaultValue = parseDefaultValue(
        rf.defaultExpr,
        info.kind,
        enumDef,
        info.inlineEnumOptions,
        info.elementKind,
        rf.rawType
      );
      return {
        name: rf.name,
        rawType: rf.rawType,
        kind: info.kind,
        elementKind: info.elementKind,
        elementRawType: info.elementRawType,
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
        definedIn: raw.className!,
      };
    });

    const def: GdClassDef = {
      className: raw.className,
      extendsName: raw.extendsName,
      resPath: raw.resPath,
      uid: raw.uid,
      ownFields,
      allFields: [],
      enums: raw.enums,
      isResource,
      subclasses: [],
    };
    classes[def.className] = def;
    classesByPath[def.resPath] = def;
    if (def.uid) classesByUid[def.uid] = def;
  }

  // Resolve inheritance chains (allFields: ancestor -> child, child overrides same-name field)
  function resolveAllFields(
    className: string,
    visited = new Set<string>()
  ): GdFieldDef[] {
    const cls = classes[className];
    if (!cls || visited.has(className)) return [];
    visited.add(className);
    const parentFields = classes[cls.extendsName]
      ? resolveAllFields(cls.extendsName, visited)
      : [];
    const merged: GdFieldDef[] = [];
    const idxByName = new Map<string, number>();
    for (const pf of parentFields) {
      idxByName.set(pf.name, merged.length);
      merged.push(pf);
    }
    for (const ofield of cls.ownFields) {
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
    cls.allFields = resolveAllFields(cls.className);
  }

  // Build transitive subclasses list for every class
  for (const cls of Object.values(classes)) {
    let parentName = cls.extendsName;
    const seen = new Set<string>([cls.className]);
    while (parentName && classes[parentName] && !seen.has(parentName)) {
      seen.add(parentName);
      classes[parentName].subclasses.push(cls.className);
      parentName = classes[parentName].extendsName;
    }
  }
  for (const cls of Object.values(classes)) {
    cls.subclasses.sort();
  }

  const pathsByUid: Record<string, string> = {};
  for (const [p, u] of Object.entries(uidsByPath)) {
    pathsByUid[u] = p;
  }
  for (const cls of Object.values(classes)) {
    if (cls.uid) {
      uidsByPath[cls.resPath] = cls.uid;
      pathsByUid[cls.uid] = cls.resPath;
    }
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
