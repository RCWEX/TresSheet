export interface PopoverTriggerRect {
  top: number;
  bottom: number;
  left: number;
  width: number;
}

export interface FixedPopoverLayout {
  top: number;
  left: number;
  width: number;
  height: number;
  placement: "below" | "above";
}

export interface FixedPopoverLayoutOptions {
  minWidth?: number;
  maxWidth?: number;
  defaultHeight?: number;
  minHeight?: number;
  viewportMargin?: number;
  gap?: number;
}

/**
 * Computes a fixed popover box (`top`, `left`, `width`, `height`) when a picker opens.
 * Because `height` is locked at open time (capped only by available viewport space),
 * filtering search results never causes the panel frame or search input to jump or collapse.
 */
export function computeFixedPopoverLayout(
  triggerRect: PopoverTriggerRect,
  viewportWidth: number,
  viewportHeight: number,
  options?: FixedPopoverLayoutOptions
): FixedPopoverLayout {
  const minWidth = options?.minWidth ?? 288;
  const maxWidth = options?.maxWidth ?? 300;
  const defaultHeight = options?.defaultHeight ?? 320;
  const minHeight = options?.minHeight ?? 160;
  const margin = options?.viewportMargin ?? 12;
  const gap = options?.gap ?? 4;

  const maxViewportWidth = Math.max(200, viewportWidth - margin * 2);
  const clampedMaxWidth = Math.max(minWidth, maxWidth);
  const desiredWidth = Math.min(Math.max(minWidth, triggerRect.width), clampedMaxWidth);
  const width = Math.min(desiredWidth, maxViewportWidth);
  const left = Math.max(
    margin,
    Math.min(triggerRect.left, viewportWidth - width - margin)
  );

  const maxViewportHeight = Math.max(120, viewportHeight - margin * 2);
  const targetHeight = Math.min(defaultHeight, maxViewportHeight);
  const effectiveMinHeight = Math.min(minHeight, maxViewportHeight);

  const spaceBelow = Math.max(0, viewportHeight - triggerRect.bottom - margin - gap);
  const spaceAbove = Math.max(0, triggerRect.top - margin - gap);

  if (spaceBelow >= targetHeight) {
    return {
      top: triggerRect.bottom + gap,
      left,
      width,
      height: targetHeight,
      placement: "below",
    };
  }

  if (spaceAbove >= targetHeight) {
    return {
      top: Math.max(margin, triggerRect.top - gap - targetHeight),
      left,
      width,
      height: targetHeight,
      placement: "above",
    };
  }

  if (spaceBelow >= spaceAbove) {
    const height = Math.max(effectiveMinHeight, Math.min(targetHeight, spaceBelow));
    const top = Math.max(
      margin,
      Math.min(triggerRect.bottom + gap, viewportHeight - margin - height)
    );
    return {
      top,
      left,
      width,
      height,
      placement: "below",
    };
  }

  const height = Math.max(effectiveMinHeight, Math.min(targetHeight, spaceAbove));
  const top = Math.max(margin, triggerRect.top - gap - height);
  return {
    top,
    left,
    width,
    height,
    placement: "above",
  };
}

/**
 * Returns true when a capture-phase scroll event originated outside the popover
 * (e.g. DataGrid or SubResourceDrawer scrolling) and should immediately dismiss it.
 */
export function shouldDismissPopoverOnScroll(
  target: EventTarget | null,
  popoverEl: { contains: (node: Node) => boolean } | null
): boolean {
  if (!popoverEl || !target) return true;
  if (typeof Node !== "undefined") {
    if (target instanceof Node) {
      return !popoverEl.contains(target);
    }
    return true;
  }
  return !popoverEl.contains(target as Node);
}
