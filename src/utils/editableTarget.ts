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
