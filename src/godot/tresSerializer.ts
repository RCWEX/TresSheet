import {
  TresDocument,
  TresExtResource,
  TresProperty,
  TresSubResource,
  TresTypedElement,
  TresValue,
} from "./types";

export function escapeGodotString(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    switch (ch) {
      case "\\":
        out += "\\\\";
        break;
      case '"':
        out += '\\"';
        break;
      case "\n":
        out += "\\n";
        break;
      case "\r":
        out += "\\r";
        break;
      case "\t":
        out += "\\t";
        break;
      default:
        out += ch;
        break;
    }
  }
  return out;
}

function formatFloat(n: number): string {
  if (!Number.isFinite(n)) return "0.0";
  if (Object.is(n, -0)) return "0.0";
  const s = String(n);
  if (s.includes(".") || s.includes("e") || s.includes("E")) {
    return s;
  }
  return `${s}.0`;
}

function formatCompactNumber(n: number): string {
  if (!Number.isFinite(n) || Object.is(n, -0)) return "0";
  // Keep precision clean without ugly floating-point artifacts
  const rounded = Number(n.toPrecision(7));
  return String(rounded);
}

/**
 * Formats a TresValue AST node back into valid Godot 4 `.tres` syntax.
 */
export function formatTresValue(val: TresValue): string {
  switch (val.kind) {
    case "null":
      return "null";
    case "bool":
      return val.value ? "true" : "false";
    case "int":
      return val.raw ?? String(Math.trunc(val.value));
    case "float":
      return val.raw !== undefined ? val.raw : formatFloat(val.value);
    case "string":
      return `"${escapeGodotString(val.value)}"`;
    case "string_name":
      return `&"${escapeGodotString(val.value)}"`;
    case "vector2":
      return `Vector2(${formatCompactNumber(val.x)}, ${formatCompactNumber(val.y)})`;
    case "vector2i":
      return `Vector2i(${Math.trunc(val.x)}, ${Math.trunc(val.y)})`;
    case "color":
      if (val.raw !== undefined) return val.raw;
      return `Color(${formatCompactNumber(val.r)}, ${formatCompactNumber(val.g)}, ${formatCompactNumber(val.b)}, ${formatCompactNumber(val.a)})`;
    case "ext_resource":
      return `ExtResource("${escapeGodotString(val.id)}")`;
    case "sub_resource":
      return `SubResource("${escapeGodotString(val.id)}")`;
    case "array":
      return `[${val.items.map(formatTresValue).join(", ")}]`;
    case "typed_array": {
      const elemStr =
        val.elementType.kind === "ext_resource"
          ? `ExtResource("${escapeGodotString(val.elementType.id)}")`
          : val.elementType.name;
      return `Array[${elemStr}]([${val.items.map(formatTresValue).join(", ")}])`;
    }
    case "dict": {
      if (val.entries.length === 0) return "{}";
      const body = val.entries
        .map((e) => `${formatTresValue(e.key)}: ${formatTresValue(e.value)}`)
        .join(", ");
      return `{${body}}`;
    }
    case "typed_dict": {
      const formatElem = (el: TresTypedElement) =>
        el.kind === "ext_resource"
          ? `ExtResource("${escapeGodotString(el.id)}")`
          : el.name;
      const keyTypeStr = formatElem(val.keyType);
      const valTypeStr = formatElem(val.valueType);
      if (val.entries.length === 0) {
        return `Dictionary[${keyTypeStr}, ${valTypeStr}]({})`;
      }
      const body = val.entries
        .map((e) => `${formatTresValue(e.key)}: ${formatTresValue(e.value)}`)
        .join(", ");
      return `Dictionary[${keyTypeStr}, ${valTypeStr}]({${body}})`;
    }
    case "raw":
      return val.text;
  }
}

/**
 * Collects all SubResource IDs directly referenced inside a TresValue.
 */
export function collectSubResourceRefsInValue(
  val: TresValue,
  out: Set<string>
): void {
  switch (val.kind) {
    case "sub_resource":
      out.add(val.id);
      break;
    case "array":
    case "typed_array":
      for (const item of val.items) collectSubResourceRefsInValue(item, out);
      break;
    case "dict":
    case "typed_dict":
      for (const entry of val.entries) {
        collectSubResourceRefsInValue(entry.key, out);
        collectSubResourceRefsInValue(entry.value, out);
      }
      break;
    case "raw": {
      // Defensive scan for raw expressions that might embed SubResource("...")
      const re = /SubResource\(\s*"([^"]+)"\s*\)/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(val.text)) !== null) {
        out.add(m[1]);
      }
      break;
    }
    default:
      break;
  }
}

export function collectSubResourceRefsInProps(props: TresProperty[]): Set<string> {
  const refs = new Set<string>();
  for (const p of props) {
    collectSubResourceRefsInValue(p.value, refs);
  }
  return refs;
}

/**
 * Collects all ExtResource IDs directly referenced inside a TresValue.
 */
export function collectExtResourceRefsInValue(
  val: TresValue,
  out: Set<string>
): void {
  switch (val.kind) {
    case "ext_resource":
      out.add(val.id);
      break;
    case "typed_array":
      if (val.elementType.kind === "ext_resource") {
        out.add(val.elementType.id);
      }
      for (const item of val.items) collectExtResourceRefsInValue(item, out);
      break;
    case "array":
      for (const item of val.items) collectExtResourceRefsInValue(item, out);
      break;
    case "dict":
      for (const entry of val.entries) {
        collectExtResourceRefsInValue(entry.key, out);
        collectExtResourceRefsInValue(entry.value, out);
      }
      break;
    case "typed_dict":
      if (val.keyType.kind === "ext_resource") {
        out.add(val.keyType.id);
      }
      if (val.valueType.kind === "ext_resource") {
        out.add(val.valueType.id);
      }
      for (const entry of val.entries) {
        collectExtResourceRefsInValue(entry.key, out);
        collectExtResourceRefsInValue(entry.value, out);
      }
      break;
    case "raw": {
      const re = /ExtResource\(\s*"([^"]+)"\s*\)/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(val.text)) !== null) {
        out.add(m[1]);
      }
      break;
    }
    default:
      break;
  }
}

/**
 * Returns reachable sub_resources in topological dependency order
 * (dependencies appear BEFORE dependents; original order is preserved as tie-breaker).
 */
export function gcAndTopoSortSubResources(doc: TresDocument): TresSubResource[] {
  const byId = new Map<string, TresSubResource>();
  const origOrder = new Map<string, number>();
  doc.subResources.forEach((s, idx) => {
    byId.set(s.id, s);
    origOrder.set(s.id, idx);
  });

  // 1. Reachability from [resource]
  const reachable = new Set<string>();
  const queue: string[] = Array.from(
    collectSubResourceRefsInProps(doc.resource.properties)
  );
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (reachable.has(id) || !byId.has(id)) continue;
    reachable.add(id);
    const sub = byId.get(id)!;
    const childRefs = collectSubResourceRefsInProps(sub.properties);
    for (const childId of childRefs) {
      if (!reachable.has(childId) && byId.has(childId)) {
        queue.push(childId);
      }
    }
  }

  // 2. Topological sort (DFS post-order respecting original order for minimal diff)
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const sorted: TresSubResource[] = [];

  const reachableList = doc.subResources.filter((s) => reachable.has(s.id));

  function visit(sub: TresSubResource): void {
    if (visited.has(sub.id) || visiting.has(sub.id)) return;
    visiting.add(sub.id);
    const deps = Array.from(collectSubResourceRefsInProps(sub.properties))
      .filter((id) => reachable.has(id) && id !== sub.id)
      .sort((a, b) => (origOrder.get(a) ?? 0) - (origOrder.get(b) ?? 0));
    for (const depId of deps) {
      const dep = byId.get(depId);
      if (dep) visit(dep);
    }
    visiting.delete(sub.id);
    visited.add(sub.id);
    sorted.push(sub);
  }

  for (const sub of reachableList) {
    visit(sub);
  }

  return sorted;
}

function formatProperty(prop: TresProperty): string {
  if (!prop.modified && prop.rawValue !== undefined) {
    return `${prop.key} = ${prop.rawValue}`;
  }
  return `${prop.key} = ${formatTresValue(prop.value)}`;
}

function formatExtResource(ext: TresExtResource): string {
  const parts: string[] = [
    `type="${escapeGodotString(ext.type)}"`,
  ];
  if (ext.uid) {
    parts.push(`uid="${escapeGodotString(ext.uid)}"`);
  }
  parts.push(`path="${escapeGodotString(ext.path)}"`);
  parts.push(`id="${escapeGodotString(ext.id)}"`);
  if (ext.extraAttrs) {
    for (const [k, v] of Object.entries(ext.extraAttrs)) {
      parts.push(`${k}="${escapeGodotString(v)}"`);
    }
  }
  return `[ext_resource ${parts.join(" ")}]`;
}

function formatSubResource(sub: TresSubResource, eol: string): string {
  const parts: string[] = [
    `type="${escapeGodotString(sub.type)}"`,
    `id="${escapeGodotString(sub.id)}"`,
  ];
  if (sub.extraAttrs) {
    for (const [k, v] of Object.entries(sub.extraAttrs)) {
      parts.push(`${k}="${escapeGodotString(v)}"`);
    }
  }
  const lines = [`[sub_resource ${parts.join(" ")}]`];
  for (const prop of sub.properties) {
    lines.push(formatProperty(prop));
  }
  return lines.join(eol);
}

export interface SerializeTresOptions {
  /** Prune ext_resources not referenced anywhere (default: false to keep minimal diff with Godot) */
  pruneUnusedExtResources?: boolean;
}

/**
 * Serializes a TresDocument into a strictly Godot-4-compatible `.tres` string:
 * - Drops orphaned `[sub_resource]` blocks
 * - Topologically sorts `[sub_resource]` blocks (dependencies before dependents)
 * - Recalculates `load_steps = ext_resource_count + sub_resource_count + 1`
 * - Preserves unmodified properties bit-for-bit
 */
export function serializeTres(
  doc: TresDocument,
  options: SerializeTresOptions = {}
): string {
  const eol = doc.lineEnding || "\n";
  const sortedSubs = gcAndTopoSortSubResources(doc);

  let extResources = doc.extResources;
  if (options.pruneUnusedExtResources) {
    const usedExt = new Set<string>();
    for (const p of doc.resource.properties) {
      collectExtResourceRefsInValue(p.value, usedExt);
    }
    for (const sub of sortedSubs) {
      for (const p of sub.properties) {
        collectExtResourceRefsInValue(p.value, usedExt);
      }
    }
    extResources = extResources.filter((e) => usedExt.has(e.id));
  }

  const loadSteps = extResources.length + sortedSubs.length + 1;

  // Header
  const headerParts: string[] = [
    `type="${escapeGodotString(doc.header.type)}"`,
  ];
  if (doc.header.scriptClass) {
    headerParts.push(`script_class="${escapeGodotString(doc.header.scriptClass)}"`);
  }
  headerParts.push(`load_steps=${loadSteps}`);
  headerParts.push(`format=${doc.header.format || 3}`);
  if (doc.header.uid) {
    headerParts.push(`uid="${escapeGodotString(doc.header.uid)}"`);
  }
  for (const [k, v] of Object.entries(doc.header.extraAttrs)) {
    headerParts.push(`${k}="${escapeGodotString(v)}"`);
  }

  const sections: string[] = [];
  sections.push(`[gd_resource ${headerParts.join(" ")}]`);

  if (extResources.length > 0) {
    sections.push(extResources.map(formatExtResource).join(eol));
  }

  for (const sub of sortedSubs) {
    sections.push(formatSubResource(sub, eol));
  }

  const resourceLines = ["[resource]"];
  for (const prop of doc.resource.properties) {
    resourceLines.push(formatProperty(prop));
  }
  sections.push(resourceLines.join(eol));

  return sections.join(eol + eol) + eol;
}
