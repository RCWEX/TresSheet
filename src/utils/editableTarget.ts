const NON_TEXT_INPUT_TYPES = new Set([
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
  "color",
  "range",
  "file",
  "image",
  "hidden",
]);

export type GlobalUndoTargetAction = "allow" | "blur_and_allow" | "block";

/**
 * Decides whether a global Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z shortcut should be
 * handled by the application's Undo/Redo stack or left to the focused element's
 * native editing history:
 * - Non-text controls (buttons, checkboxes, document body, hidden IME proxy) -> "allow"
 * - Managed editor draft inputs (`DraftParsedInput`, `TypedDictKeyControl`,
 *   `InPlaceMultilineTextarea`) that are still in an unmodified/clean state
 *   (`data-draft-clean="true"`) -> "blur_and_allow"
 * - Any other text `<input>`, `<textarea>`, or `contenteditable` -> "block"
 */
export function resolveGlobalUndoTargetAction(
  activeEl: Element | null
): GlobalUndoTargetAction {
  if (!activeEl) return "allow";

  const htmlEl = activeEl as HTMLElement;
  if (htmlEl.dataset?.imeProxy === "true") {
    return "allow";
  }

  const tag = (activeEl.tagName || "").toLowerCase();
  if (tag === "textarea") {
    return htmlEl.dataset?.draftClean === "true" ? "blur_and_allow" : "block";
  }

  if (tag === "input") {
    const inputType = ((activeEl as HTMLInputElement).type || "text").toLowerCase();
    if (NON_TEXT_INPUT_TYPES.has(inputType)) {
      return "allow";
    }
    return htmlEl.dataset?.draftClean === "true" ? "blur_and_allow" : "block";
  }

  if (htmlEl.isContentEditable) {
    return htmlEl.dataset?.draftClean === "true" ? "blur_and_allow" : "block";
  }

  return "allow";
}

/**
 * Returns true if the event target is inside an editable text control
 * (`<input>` text-like, `<textarea>`, or `contenteditable`) where the
 * browser's native text-editing context menu should remain accessible.
 */
export function isEditableContextMenuTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;

  const editable = target.closest("input, textarea, [contenteditable]");
  if (!editable) return false;

  if (editable instanceof HTMLTextAreaElement) {
    return true;
  }
  if (editable instanceof HTMLInputElement) {
    const t = (editable.type || "text").toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(t);
  }
  if (editable instanceof HTMLElement && editable.isContentEditable) {
    return true;
  }
  return false;
}

/**
 * Returns true if `activeEl` is currently an active text-editing control
 * (text-like `<input>`, `<textarea>`, or `contenteditable`) where an automatic
 * background refresh should be deferred.
 *
 * Crucially excludes DataGrid's hidden IME capture proxy (`[data-ime-proxy="true"]`)
 * when idle (`value === ""`), since DataGrid keeps it focused whenever a cell is
 * merely selected. If the IME proxy has buffered text (`value !== ""`), it is
 * treated as active text editing.
 */
export function isActiveElementTextEditing(activeEl: Element | null): boolean {
  if (!activeEl) return false;

  const htmlEl = activeEl as HTMLElement;
  if (htmlEl.dataset?.imeProxy === "true") {
    const val = (activeEl as HTMLInputElement).value ?? "";
    return val.length > 0;
  }

  const tag = (activeEl.tagName || "").toLowerCase();
  if (tag === "textarea") {
    return true;
  }

  if (tag === "input") {
    const inputType = ((activeEl as HTMLInputElement).type || "text").toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(inputType);
  }

  if (htmlEl.isContentEditable) {
    return true;
  }

  return false;
}
