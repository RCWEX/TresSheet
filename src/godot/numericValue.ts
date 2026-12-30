import type { TresValue } from "./types";

type NumericValue = Extract<TresValue, { kind: "int" | "float" }>;

// Keep the AST JSON-compatible: use the original decimal digits for int64
// values that cannot be round-tripped through a JavaScript number.
export function integerLiteral(text: string): Extract<TresValue, { kind: "int" }> {
  const value = Number(text);
  return Number.isSafeInteger(value)
    ? { kind: "int", value }
    : { kind: "int", value, raw: text };
}

export function numericText(node: TresValue | undefined): string {
  if (node?.kind === "int") return node.raw ?? String(node.value);
  return node?.kind === "float" ? String(node.value) : "0";
}

export function numsEqual(a: number, b: number): boolean {
  if (Number.isNaN(a) && Number.isNaN(b)) return true;
  return Math.abs(a - b) <= 1e-9;
}

export function numericValuesEqual(a: NumericValue, b: NumericValue): boolean {
  const rawA = a.kind === "int" ? a.raw : undefined;
  const rawB = b.kind === "int" ? b.raw : undefined;
  if (rawA === undefined && rawB === undefined) return numsEqual(a.value, b.value);
  // Compare the actual integer represented by a float on mixed numeric keys.
  return (
    Number.isInteger(a.value) &&
    Number.isInteger(b.value) &&
    BigInt(rawA ?? a.value) === BigInt(rawB ?? b.value)
  );
}
