const STRICT_INT_RE = /^[+-]?\d+$/;
const STRICT_FLOAT_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const STRICT_HEX_RE = /^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/;

/**
 * Strictly parses an integer string.
 * Rejects empty strings, incomplete signs (`"-"`), floats (`"1.5"`),
 * trailing/leading garbage (`"12abc"`), and non-safe integers.
 */
export function parseStrictInt(raw: string): number | null {
  const s = raw.trim();
  if (!STRICT_INT_RE.test(s)) return null;
  const n = Number(s);
  if (!Number.isSafeInteger(n)) return null;
  return Object.is(n, -0) ? 0 : n;
}

/**
 * Strictly parses a floating-point number string.
 * Rejects empty strings, incomplete intermediate states (`"-"`, `"."`, `"0."`, `"-0."`, `"1e"`),
 * letters/IME text, `NaN`, and `Infinity`.
 */
export function parseStrictFloat(raw: string): number | null {
  const s = raw.trim();
  if (!STRICT_FLOAT_RE.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return Object.is(n, -0) ? 0 : n;
}

/**
 * Strictly parses a float and clamps it to `[min, max]`.
 * Returns `null` if the raw text is not a valid finite float.
 */
export function parseStrictClampedFloat(
  raw: string,
  min: number,
  max: number
): number | null {
  const n = parseStrictFloat(raw);
  if (n === null) return null;
  return Math.max(min, Math.min(max, n));
}

/**
 * Strictly parses a `#RRGGBB`, `RRGGBB`, `#RGB`, or `RGB` hex color string
 * into normalized `[r, g, b]` components in `[0, 1]`.
 */
export function parseStrictHexColor(
  raw: string
): [number, number, number] | null {
  const m = STRICT_HEX_RE.exec(raw.trim());
  if (!m) return null;
  let hex = m[1];
  if (hex.length === 3) {
    hex = `${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`;
  }
  const r = parseInt(hex.slice(0, 2), 16) / 255;
  const g = parseInt(hex.slice(2, 4), 16) / 255;
  const b = parseInt(hex.slice(4, 6), 16) / 255;
  return [
    Number(r.toFixed(4)),
    Number(g.toFixed(4)),
    Number(b.toFixed(4)),
  ];
}
