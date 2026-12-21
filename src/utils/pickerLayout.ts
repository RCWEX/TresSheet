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
    const height =
      spaceBelow >= effectiveMinHeight
        ? Math.min(targetHeight, spaceBelow)
        : spaceBelow >= 96
        ? spaceBelow
        : Math.min(effectiveMinHeight, maxViewportHeight);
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

  const height =
    spaceAbove >= effectiveMinHeight
      ? Math.min(targetHeight, spaceAbove)
      : spaceAbove >= 96
      ? spaceAbove
      : Math.min(effectiveMinHeight, maxViewportHeight);
  const top = Math.max(
    margin,
    Math.min(triggerRect.top - gap - height, viewportHeight - margin - height)
  );
  return {
    top,
    left,
    width,
    height,
    placement: "above",
  };
}

export interface AnchoredPopoverLayout {
  top?: number;
  bottom?: number;
  left: number;
  maxHeight: number;
  placement: "below" | "above";
}

export interface AnchoredPopoverLayoutOptions {
  width: number;
  preferredHeight?: number;
  maxHeight?: number;
  minHeight?: number;
  viewportMargin?: number;
  gap?: number;
}

/**
 * Computes viewport-clamped anchor coordinates (`top` or `bottom`, `left`, `maxHeight`)
 * for variable-height popovers (e.g. Array editors and Flags menus).
 * Automatically flips upward when below-trigger space is insufficient and above has more room.
 */
export function computeAnchoredPopoverLayout(
  triggerRect: PopoverTriggerRect,
  viewportWidth: number,
  viewportHeight: number,
  options: AnchoredPopoverLayoutOptions
): AnchoredPopoverLayout {
  const margin = options.viewportMargin ?? 8;
  const gap = options.gap ?? 4;
  const preferredHeight = options.preferredHeight ?? 280;
  const preferredMaxHeight = options.maxHeight ?? 420;
  const minHeight = options.minHeight ?? 120;

  const left = Math.max(
    margin,
    Math.min(triggerRect.left, viewportWidth - options.width - margin)
  );
  const spaceBelow = Math.max(0, viewportHeight - triggerRect.bottom - margin - gap);
  const spaceAbove = Math.max(0, triggerRect.top - margin - gap);

  if (spaceBelow < preferredHeight && spaceAbove > spaceBelow) {
    const maxHeight = Math.max(
      Math.min(minHeight, spaceAbove),
      Math.min(preferredMaxHeight, spaceAbove)
    );
    return {
      bottom: Math.max(margin, viewportHeight - triggerRect.top + gap),
      left,
      maxHeight: Math.max(96, maxHeight),
      placement: "above",
    };
  }

  const maxHeight = Math.max(
    Math.min(minHeight, spaceBelow),
    Math.min(preferredMaxHeight, spaceBelow)
  );
  return {
    top: Math.max(margin, triggerRect.bottom + gap),
    left,
    maxHeight: Math.max(96, maxHeight),
    placement: "below",
  };
}

/**
 * Returns true when an event target resides inside the popover itself, its trigger,
 * or any nested portal popover explicitly owned by `ownerPopoverId` (e.g. a CompactEnumSelect
 * dropdown opened inside PrimitiveOrPathArrayEditor).
 */
export function isInsideOwnedPopover(
  target: EventTarget | null,
  popoverEl: { contains: (node: Node) => boolean } | null,
  triggerEl: { contains: (node: Node) => boolean } | null,
  ownerPopoverId?: string
): boolean {
  if (!target) return false;
  if (popoverEl && popoverEl.contains(target as Node)) return true;
  if (triggerEl && triggerEl.contains(target as Node)) return true;
  if (ownerPopoverId && typeof (target as Element).closest === "function") {
    const owned = (target as Element).closest(
      `[data-owner-popover="${ownerPopoverId}"]`
    );
    if (owned) return true;
  }
  return false;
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
