import { GdFieldDef } from "../godot/types";

export interface FieldTooltipAttributes {
  "data-tooltip-kind": "field";
  "data-tooltip-name": string;
  "data-tooltip-type": string;
  "data-tooltip-doc"?: string;
}

/**
 * Structured data attributes for hovering over a GDScript property label:
 * - Row 1: raw variable name + subtle small type badge (e.g. float, String)
 * - Row 2 (optional): docComment in muted text
 */
export function fieldTooltipAttrs(
  field: Pick<GdFieldDef, "name" | "rawType" | "docComment">
): FieldTooltipAttributes {
  const attrs: FieldTooltipAttributes = {
    "data-tooltip-kind": "field",
    "data-tooltip-name": field.name,
    "data-tooltip-type": field.rawType || "",
  };
  const doc = field.docComment?.trim();
  if (doc) {
    attrs["data-tooltip-doc"] = doc;
  }
  return attrs;
}

export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface TooltipPositionResult {
  left: number;
  top: number;
  placement: "bottom" | "top";
}

/**
 * Computes viewport-clamped fixed coordinates for a tooltip relative to its anchor element.
 * Prefers placing below the anchor; flips above when near the bottom viewport edge.
 */
export function computeTooltipPosition(
  anchor: RectLike,
  tipWidth: number,
  tipHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  gap = 6,
  margin = 8
): TooltipPositionResult {
  const spaceBelow = viewportHeight - anchor.bottom - gap - margin;
  const spaceAbove = anchor.top - gap - margin;

  let placement: "bottom" | "top" = "bottom";
  let top = anchor.bottom + gap;

  if (tipHeight > spaceBelow && spaceAbove > spaceBelow) {
    placement = "top";
    top = anchor.top - tipHeight - gap;
  }

  const maxTop = Math.max(margin, viewportHeight - tipHeight - margin);
  top = Math.min(Math.max(margin, top), maxTop);

  let left = anchor.left + anchor.width / 2 - tipWidth / 2;
  const maxLeft = Math.max(margin, viewportWidth - tipWidth - margin);
  left = Math.min(Math.max(margin, left), maxLeft);

  return {
    left: Math.round(left),
    top: Math.round(top),
    placement,
  };
}
