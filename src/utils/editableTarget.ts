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
