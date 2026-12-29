import {
  TresDocument,
  TresExtResource,
  TresHeader,
  TresProperty,
  TresSubResource,
  TresTypedElement,
  TresValue,
} from "./types";
import { integerLiteral, numericText } from "./numericValue";

/**
 * Unescapes a Godot .tres double-quoted string literal (contents between outer quotes).
 */
export function unescapeGodotString(inner: string): string {
  let out = "";
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === "\\" && i + 1 < inner.length) {
      const next = inner[++i];
      switch (next) {
        case "n":
          out += "\n";
          break;
        case "r":
          out += "\r";
          break;
        case "t":
          out += "\t";
          break;
        case '"':
          out += '"';
          break;
        case "\\":
          out += "\\";
          break;
        default:
          out += "\\" + next;
          break;
      }
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Parses attributes inside a section header like:
 * [ext_resource type="Script" uid="uid://..." path="res://..." id="2_l4goe"]
 */
function parseSectionHeader(line: string): {
  tag: string;
  attrs: Record<string, string>;
} {
  const inner = line.trim().slice(1, -1).trim();
  const spaceIdx = inner.search(/\s/);
  if (spaceIdx === -1) {
    return { tag: inner, attrs: {} };
  }
  const tag = inner.slice(0, spaceIdx);
  const rest = inner.slice(spaceIdx + 1);
  const attrs: Record<string, string> = {};

  let i = 0;
  while (i < rest.length) {
    while (i < rest.length && /\s/.test(rest[i])) i++;
    if (i >= rest.length) break;

    const keyStart = i;
    while (i < rest.length && rest[i] !== "=" && !/\s/.test(rest[i])) i++;
    const key = rest.slice(keyStart, i);
    while (i < rest.length && /\s/.test(rest[i])) i++;
    if (rest[i] !== "=") break;
    i++; // skip '='
    while (i < rest.length && /\s/.test(rest[i])) i++;

    let val = "";
    if (rest[i] === '"') {
      i++;
      const valStart = i;
      while (i < rest.length) {
        if (rest[i] === "\\" && i + 1 < rest.length) {
          i += 2;
          continue;
        }
        if (rest[i] === '"') break;
        i++;
      }
      val = unescapeGodotString(rest.slice(valStart, i));
      if (rest[i] === '"') i++;
    } else {
      const valStart = i;
      while (i < rest.length && !/\s/.test(rest[i])) i++;
      val = rest.slice(valStart, i);
    }
    if (key) attrs[key] = val;
  }

  return { tag, attrs };
}

// ---------------- Recursive Descent Value Parser ----------------

class ValueParser {
  private pos = 0;
  constructor(private readonly src: string) {}

  private skipWs(): void {
    while (this.pos < this.src.length && /\s/.test(this.src[this.pos])) {
      this.pos++;
    }
  }

  private peek(): string {
    return this.src[this.pos] ?? "";
  }

  private matchWord(word: string): boolean {
    if (this.src.startsWith(word, this.pos)) {
      const after = this.src[this.pos + word.length];
      if (!after || !/[A-Za-z0-9_]/.test(after)) {
        this.pos += word.length;
        return true;
      }
    }
    return false;
  }

  parseFull(): TresValue {
    this.skipWs();
    const start = this.pos;
    try {
      const val = this.parseValue();
      this.skipWs();
      if (this.pos === this.src.length) {
        return val;
      }
    } catch {
      // Fallback to raw lossless value
    }
    return { kind: "raw", text: this.src.slice(start).trim() };
  }

  private parseValue(): TresValue {
    this.skipWs();
    if (this.pos >= this.src.length) {
      throw new Error("Unexpected end of value");
    }

    const ch = this.peek();

    // StringName: &"..."
    if (ch === "&" && this.src[this.pos + 1] === '"') {
      this.pos++;
      const s = this.parseQuotedString();
      return { kind: "string_name", value: s };
    }

    // String: "..."
    if (ch === '"') {
      return { kind: "string", value: this.parseQuotedString() };
    }

    // Untyped Array: [...]
    if (ch === "[") {
      return this.parseArray();
    }

    // Dictionary: {...}
    if (ch === "{") {
      return this.parseDict();
    }

    // Keywords
    if (this.matchWord("null")) return { kind: "null" };
    if (this.matchWord("true")) return { kind: "bool", value: true };
    if (this.matchWord("false")) return { kind: "bool", value: false };

    // Number (int or float, including scientific notation)
    if (ch === "-" || ch === "+" || (ch >= "0" && ch <= "9")) {
      return this.parseNumber();
    }

    // Typed Array: Array[...]([...])
    if (this.src.startsWith("Array[", this.pos)) {
      return this.parseTypedArray();
    }

    // Typed Dictionary (Godot 4.4+): Dictionary[K, V]({...})
    if (this.src.startsWith("Dictionary[", this.pos)) {
      return this.parseTypedDict();
    }

    // Constructors / Calls: ExtResource(...), SubResource(...), Vector2(...), Vector2i(...), Color(...)
    const idStart = this.pos;
    while (this.pos < this.src.length && /[A-Za-z0-9_]/.test(this.src[this.pos])) {
      this.pos++;
    }
    const ident = this.src.slice(idStart, this.pos);
    this.skipWs();

    if (ident && this.peek() === "(") {
      if (ident === "ExtResource") {
        this.pos++; // '('
        this.skipWs();
        const idVal = this.parseValue();
        this.skipWs();
        this.expect(")");
        if (idVal.kind === "string") {
          return { kind: "ext_resource", id: idVal.value };
        }
        if (idVal.kind === "int") {
          return { kind: "ext_resource", id: numericText(idVal) };
        }
        throw new Error("Invalid ExtResource arg");
      }

      if (ident === "SubResource") {
        this.pos++; // '('
        this.skipWs();
        const idVal = this.parseValue();
        this.skipWs();
        this.expect(")");
        if (idVal.kind === "string") {
          return { kind: "sub_resource", id: idVal.value };
        }
        if (idVal.kind === "int") {
          return { kind: "sub_resource", id: numericText(idVal) };
        }
        throw new Error("Invalid SubResource arg");
      }

      if (ident === "Vector2" || ident === "Vector2i") {
        this.pos++; // '('
        const xVal = this.parseNumber();
        this.skipWs();
        this.expect(",");
        const yVal = this.parseNumber();
        this.skipWs();
        this.expect(")");
        if (ident === "Vector2i") {
          return {
            kind: "vector2i",
            x: Math.trunc(xVal.value),
            y: Math.trunc(yVal.value),
          };
        }
        return { kind: "vector2", x: xVal.value, y: yVal.value };
      }

      if (ident === "Color") {
        const rawStart = idStart;
        this.pos++; // '('
        const r = this.parseNumber().value;
        this.skipWs();
        this.expect(",");
        const g = this.parseNumber().value;
        this.skipWs();
        this.expect(",");
        const b = this.parseNumber().value;
        this.skipWs();
        let a = 1;
        if (this.peek() === ",") {
          this.pos++;
          a = this.parseNumber().value;
          this.skipWs();
        }
        this.expect(")");
        const raw = this.src.slice(rawStart, this.pos);
        return { kind: "color", r, g, b, a, raw };
      }

      // Unknown constructor (e.g. PackedInt32Array(...), Object(...), Rect2(...), NodePath(...))
      // Consume balanced parens as raw value!
      const rawEnd = this.consumeBalanced("(", ")");
      return { kind: "raw", text: this.src.slice(idStart, rawEnd) };
    }

    throw new Error(`Unexpected token at ${idStart}: ${ident}`);
  }

  private consumeBalanced(openCh: string, closeCh: string): number {
    this.expect(openCh);
    let depth = 1;
    let inString = false;
    while (this.pos < this.src.length && depth > 0) {
      const c = this.src[this.pos];
      if (inString) {
        if (c === "\\" && this.pos + 1 < this.src.length) {
          this.pos += 2;
          continue;
        }
        if (c === '"') inString = false;
      } else {
        if (c === '"') inString = true;
        else if (c === openCh) depth++;
        else if (c === closeCh) depth--;
      }
      this.pos++;
    }
    return this.pos;
  }

  private expect(ch: string): void {
    if (this.src[this.pos] !== ch) {
      throw new Error(`Expected '${ch}' at ${this.pos}, got '${this.src[this.pos]}'`);
    }
    this.pos++;
  }

  private parseQuotedString(): string {
    this.expect('"');
    const start = this.pos;
    while (this.pos < this.src.length) {
      const c = this.src[this.pos];
      if (c === "\\" && this.pos + 1 < this.src.length) {
        this.pos += 2;
        continue;
      }
      if (c === '"') {
        const inner = this.src.slice(start, this.pos);
        this.pos++; // closing quote
        return unescapeGodotString(inner);
      }
      this.pos++;
    }
    throw new Error("Unterminated string literal");
  }

  private static readonly NUMBER_RE = /[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

  private parseNumber(): { kind: "int" | "float"; value: number; raw?: string } {
    this.skipWs();
    ValueParser.NUMBER_RE.lastIndex = this.pos;
    const m = ValueParser.NUMBER_RE.exec(this.src);
    if (!m) {
      throw new Error(`Expected number at ${this.pos}`);
    }
    const raw = m[0];
    this.pos += raw.length;
    const isFloat = raw.includes(".") || raw.includes("e") || raw.includes("E");
    if (isFloat) {
      return { kind: "float", value: Number(raw), raw };
    }
    return integerLiteral(raw);
  }

  private parseArray(): TresValue {
    this.expect("[");
    const items: TresValue[] = [];
    this.skipWs();
    while (this.pos < this.src.length && this.peek() !== "]") {
      items.push(this.parseValue());
      this.skipWs();
      if (this.peek() === ",") {
        this.pos++;
        this.skipWs();
      } else {
        break;
      }
    }
    this.expect("]");
    return { kind: "array", items };
  }

  private parseTypedElement(stopChars: string[]): TresTypedElement {
    this.skipWs();
    if (this.src.startsWith("ExtResource", this.pos)) {
      const val = this.parseValue();
      if (val.kind !== "ext_resource") {
        throw new Error("Invalid typed collection ExtResource");
      }
      return { kind: "ext_resource", id: val.id };
    }
    const start = this.pos;
    let depth = 0;
    while (this.pos < this.src.length) {
      const c = this.src[this.pos];
      if (c === "[" || c === "(") {
        depth++;
      } else if (depth > 0 && (c === "]" || c === ")")) {
        depth--;
      } else if (depth === 0 && stopChars.includes(c)) {
        break;
      }
      this.pos++;
    }
    const name = this.src.slice(start, this.pos).trim();
    if (!name) {
      throw new Error(`Expected typed element name at ${start}`);
    }
    return { kind: "builtin", name };
  }

  private parseTypedArray(): TresValue {
    // Array[TypeName]([...]) or Array[ExtResource("id")]([...])
    this.pos += "Array[".length;
    const elementType = this.parseTypedElement(["]"]);
    this.skipWs();
    this.expect("]");
    this.skipWs();
    this.expect("(");
    this.skipWs();
    const arrVal = this.parseArray();
    if (arrVal.kind !== "array") throw new Error("Expected array inside typed array");
    this.skipWs();
    this.expect(")");
    return { kind: "typed_array", elementType, items: arrVal.items };
  }

  private parseTypedDict(): TresValue {
    // Dictionary[KeyType, ValueType]({...})
    this.pos += "Dictionary[".length;
    const keyType = this.parseTypedElement([","]);
    this.skipWs();
    this.expect(",");
    const valueType = this.parseTypedElement(["]"]);
    this.skipWs();
    this.expect("]");
    this.skipWs();
    this.expect("(");
    this.skipWs();
    const dictVal = this.parseDict();
    if (dictVal.kind !== "dict") {
      throw new Error("Expected dict inside typed dictionary");
    }
    this.skipWs();
    this.expect(")");
    return {
      kind: "typed_dict",
      keyType,
      valueType,
      entries: dictVal.entries,
    };
  }

  private parseDict(): TresValue {
    this.expect("{");
    const entries: { key: TresValue; value: TresValue }[] = [];
    this.skipWs();
    while (this.pos < this.src.length && this.peek() !== "}") {
      const key = this.parseValue();
      this.skipWs();
      this.expect(":");
      this.skipWs();
      const value = this.parseValue();
      entries.push({ key, value });
      this.skipWs();
      if (this.peek() === ",") {
        this.pos++;
        this.skipWs();
      } else {
        break;
      }
    }
    this.expect("}");
    return { kind: "dict", entries };
  }
}

export function parseTresValue(raw: string): TresValue {
  return new ValueParser(raw).parseFull();
}

interface BalanceState {
  inString: boolean;
  paren: number;
  bracket: number;
  brace: number;
}

function advanceBalance(state: BalanceState, chunk: string): void {
  for (let i = 0; i < chunk.length; i++) {
    const ch = chunk[i];
    if (state.inString) {
      if (ch === "\\" && i + 1 < chunk.length) {
        i++;
        continue;
      }
      if (ch === '"') state.inString = false;
    } else {
      if (ch === '"') state.inString = true;
      else if (ch === "(") state.paren++;
      else if (ch === ")") state.paren--;
      else if (ch === "[") state.bracket++;
      else if (ch === "]") state.bracket--;
      else if (ch === "{") state.brace++;
      else if (ch === "}") state.brace--;
    }
  }
}

function isBalanced(state: BalanceState): boolean {
  return (
    !state.inString &&
    state.paren <= 0 &&
    state.bracket <= 0 &&
    state.brace <= 0
  );
}

/**
 * Parses a Godot 4 `.tres` file into a lossless AST (`TresDocument`).
 */
export function parseTres(text: string): TresDocument {
  const normalizedText = text.replace(/^\uFEFF/, "");
  const lineEnding: "\n" | "\r\n" = normalizedText.includes("\r\n") ? "\r\n" : "\n";
  const lines = normalizedText.split(/\r?\n/);

  const header: TresHeader = {
    type: "Resource",
    format: 3,
    extraAttrs: {},
  };
  const extResources: TresExtResource[] = [];
  const subResources: TresSubResource[] = [];
  const resourceProps: TresProperty[] = [];

  type SectionTarget =
    | { kind: "none" }
    | { kind: "sub"; sub: TresSubResource }
    | { kind: "resource" };

  let currentSection: SectionTarget = { kind: "none" };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed === "" || trimmed.startsWith(";")) {
      i++;
      continue;
    }

    // Section header: [...]
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      const { tag, attrs } = parseSectionHeader(trimmed);
      if (tag === "gd_resource") {
        header.type = attrs.type ?? "Resource";
        if (attrs.script_class !== undefined) header.scriptClass = attrs.script_class;
        if (attrs.load_steps !== undefined) {
          const parsed = parseInt(attrs.load_steps, 10);
          if (Number.isFinite(parsed)) header.loadSteps = parsed;
        }
        if (attrs.format !== undefined) {
          const parsed = parseInt(attrs.format, 10);
          if (Number.isFinite(parsed)) header.format = parsed;
        }
        if (attrs.uid !== undefined) header.uid = attrs.uid;
        for (const [k, v] of Object.entries(attrs)) {
          if (!["type", "script_class", "load_steps", "format", "uid"].includes(k)) {
            header.extraAttrs[k] = v;
          }
        }
        currentSection = { kind: "none" };
      } else if (tag === "ext_resource") {
        const extraAttrs: Record<string, string> = {};
        for (const [k, v] of Object.entries(attrs)) {
          if (!["type", "uid", "path", "id"].includes(k)) extraAttrs[k] = v;
        }
        extResources.push({
          type: attrs.type ?? "Resource",
          uid: attrs.uid,
          path: attrs.path ?? "",
          id: attrs.id ?? "",
          extraAttrs: Object.keys(extraAttrs).length > 0 ? extraAttrs : undefined,
        });
        currentSection = { kind: "none" };
      } else if (tag === "sub_resource") {
        const extraAttrs: Record<string, string> = {};
        for (const [k, v] of Object.entries(attrs)) {
          if (!["type", "id"].includes(k)) extraAttrs[k] = v;
        }
        const sub: TresSubResource = {
          type: attrs.type ?? "Resource",
          id: attrs.id ?? "",
          extraAttrs: Object.keys(extraAttrs).length > 0 ? extraAttrs : undefined,
          properties: [],
        };
        subResources.push(sub);
        currentSection = { kind: "sub", sub };
      } else if (tag === "resource") {
        currentSection = { kind: "resource" };
      } else {
        currentSection = { kind: "none" };
      }
      i++;
      continue;
    }

    // Property assignment inside [sub_resource] or [resource]
    if (currentSection.kind !== "none") {
      const eqIdx = line.indexOf("=");
      if (eqIdx !== -1) {
        const key = line.slice(0, eqIdx).trim();
        let rawValue = line.slice(eqIdx + 1).trim();

        // Accumulate multi-line value until balanced (O(N) incremental scan)
        const bal: BalanceState = { inString: false, paren: 0, bracket: 0, brace: 0 };
        advanceBalance(bal, rawValue);
        const chunks: string[] = [rawValue];
        while (!isBalanced(bal) && i + 1 < lines.length) {
          i++;
          advanceBalance(bal, lines[i]);
          chunks.push(lines[i]);
        }
        rawValue = chunks.length === 1 ? chunks[0] : chunks.join(lineEnding);

        const value = parseTresValue(rawValue);
        const prop: TresProperty = {
          key,
          value,
          rawValue,
          modified: false,
        };

        if (currentSection.kind === "sub") {
          currentSection.sub.properties.push(prop);
        } else {
          resourceProps.push(prop);
        }
      }
    }

    i++;
  }

  return {
    header,
    extResources,
    subResources,
    resource: {
      properties: resourceProps,
    },
    lineEnding,
  };
}
