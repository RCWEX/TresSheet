import React, { useEffect, useRef, useState } from "react";

export type CellEditCompleteAction =
  | "enter"
  | "shift-enter"
  | "tab"
  | "shift-tab"
  | "escape"
  | "blur";

export interface DraftParsedInputProps<T> {
  value: T;
  format: (value: T) => string;
  parse: (draft: string) => T | null;
  isEqual?: (a: T, b: T) => boolean;
  onCommit: (nextValue: T) => void;
  /** Auto-focus on mount (used when entering two-stage Editing mode) */
  autoFocus?: boolean;
  /** Optional initial draft text when entering Editing via direct-type overwrite */
  initialDraft?: string;
  /** Place caret at end when auto-focused */
  caretAtEnd?: boolean;
  /** Optional external input ref (e.g. composite cells like Vector2 / Color) */
  inputRefExternal?: React.RefObject<HTMLInputElement | null>;
  /** Called when focus enters this input */
  onFocusEdit?: () => void;
  /** Called after Enter / Shift+Enter / Tab / Shift+Tab / Escape / Blur finishes */
  onEditComplete?: (action: CellEditCompleteAction) => void;
  /** If true, intercept Tab / Shift+Tab to commit & emit tab action instead of native focus move */
  interceptTab?: boolean;
  /** When true (sub-input inside an unselected composite cell), first single click selects outer cell without focusing input */
  deferFocusUntilSelected?: boolean;
  /** Called when a deferred single click intercepts mousedown to select the outer cell */
  onDeferSelectCell?: () => void;
  /** When true (e.g. blank virtual cell), commit valid parsed value even if it equals `value` once edited */
  commitWhenDirtyEvenIfEqual?: boolean;
  /** When true (e.g. blank virtual String cell), explicit Enter/Tab commits even without typing */
  commitOnExplicitConfirm?: boolean;
  /** Optional external blur handler invoked when blur completes */
  className?: string;
  tooltip?: string;
  placeholder?: string;
  inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"];
  ariaLabel?: string;
}

/**
 * Uncontrolled-while-editing parsed text input:
 * - Decouples draft text from committed data so empty strings, minus signs,
 *   incomplete decimals (`0.`), unfinished hex codes, typos, and IME composition
 *   are never blocked or snapped back mid-typing.
 * - Commits strictly on `Enter` / `Tab` (outside IME composition) or `blur`.
 * - Silently restores the pre-edit value on invalid input or `Escape`.
 */
export function DraftParsedInput<T>({
  value,
  format,
  parse,
  isEqual,
  onCommit,
  autoFocus = false,
  initialDraft,
  caretAtEnd = false,
  inputRefExternal,
  onFocusEdit,
  onEditComplete,
  interceptTab = false,
  deferFocusUntilSelected = false,
  onDeferSelectCell,
  commitWhenDirtyEvenIfEqual = false,
  commitOnExplicitConfirm = false,
  className,
  tooltip,
  placeholder,
  inputMode,
  ariaLabel,
}: DraftParsedInputProps<T>): React.ReactElement {
  const internalRef = useRef<HTMLInputElement>(null);
  const inputRef = inputRefExternal ?? internalRef;

  const [editing, setEditing] = useState(() => Boolean(autoFocus));
  const [draft, setDraft] = useState(() =>
    autoFocus && initialDraft !== undefined ? initialDraft : format(value)
  );
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const skipNextBlurRef = useRef(false);
  const composingRef = useRef(false);
  const preserveInitialDraftOnFocusRef = useRef(Boolean(autoFocus));
  const initialHasLocalEdit = Boolean(
    autoFocus && initialDraft !== undefined && initialDraft.length > 0
  );
  const [hasLocalEdit, setHasLocalEdit] = useState(initialHasLocalEdit);
  const hasLocalEditRef = useRef(initialHasLocalEdit);
  hasLocalEditRef.current = hasLocalEdit;
  const didEditRef = useRef(initialHasLocalEdit);
  const [focusInitialDraft, setFocusInitialDraft] = useState(() =>
    autoFocus && initialDraft !== undefined ? initialDraft : format(value)
  );
  const focusInitialDraftRef = useRef(focusInitialDraft);
  focusInitialDraftRef.current = focusInitialDraft;

  const eq = isEqual ?? ((a: T, b: T) => Object.is(a, b));
  const displayValue = editing ? draft : format(value);
  const isDraftClean =
    !hasLocalEdit && (!editing || draft === focusInitialDraft);

  useEffect(() => {
    if (!autoFocus) return;
    const el = inputRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    if (caretAtEnd) {
      const len = el.value.length;
      try {
        el.setSelectionRange(len, len);
      } catch {
        // Ignore selection errors on unsupported input types
      }
    }
    // Only run on mount when entering Editing mode
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const commitDraft = (explicitConfirm = false) => {
    const parsed = parse(draftRef.current);
    setEditing(false);
    const shouldSkipUntouchedBlur =
      !explicitConfirm &&
      !hasLocalEditRef.current &&
      draftRef.current === focusInitialDraftRef.current;
    hasLocalEditRef.current = false;
    setHasLocalEdit(false);
    if (shouldSkipUntouchedBlur) {
      didEditRef.current = false;
      return;
    }
    if (parsed !== null) {
      if (
        !eq(parsed, value) ||
        (commitWhenDirtyEvenIfEqual && didEditRef.current) ||
        (commitOnExplicitConfirm && explicitConfirm)
      ) {
        onCommit(parsed);
      }
    }
    didEditRef.current = false;
  };

  const cancelDraft = () => {
    skipNextBlurRef.current = true;
    setEditing(false);
    hasLocalEditRef.current = false;
    setHasLocalEdit(false);
    didEditRef.current = false;
    const original = format(value);
    draftRef.current = original;
    setDraft(original);
    focusInitialDraftRef.current = original;
    setFocusInitialDraft(original);
    inputRef.current?.blur();
  };

  return (
    <input
      ref={inputRef}
      type="text"
      data-draft-input="true"
      data-draft-clean={isDraftClean ? "true" : undefined}
      inputMode={inputMode}
      spellCheck={false}
      autoComplete="off"
      aria-label={ariaLabel}
      data-tooltip={tooltip}
      placeholder={placeholder}
      value={displayValue}
      onMouseDown={(e) => {
        if (deferFocusUntilSelected && e.button === 0 && e.detail === 1) {
          e.preventDefault();
          e.stopPropagation();
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
          onDeferSelectCell?.();
        }
      }}
      onClick={(e) => {
        e.stopPropagation();
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (inputRef.current && document.activeElement !== inputRef.current) {
          inputRef.current.focus({ preventScroll: true });
        }
      }}
      onFocus={() => {
        skipNextBlurRef.current = false;
        if (preserveInitialDraftOnFocusRef.current) {
          preserveInitialDraftOnFocusRef.current = false;
          focusInitialDraftRef.current = draftRef.current;
          setFocusInitialDraft(draftRef.current);
          setEditing(true);
        } else {
          const formatted = format(value);
          draftRef.current = formatted;
          setDraft(formatted);
          focusInitialDraftRef.current = formatted;
          setFocusInitialDraft(formatted);
          hasLocalEditRef.current = false;
          setHasLocalEdit(false);
          didEditRef.current = false;
          setEditing(true);
        }
        onFocusEdit?.();
      }}
      onChange={(e) => {
        didEditRef.current = true;
        hasLocalEditRef.current = true;
        setHasLocalEdit(true);
        draftRef.current = e.target.value;
        setDraft(e.target.value);
      }}
      onCompositionStart={() => {
        composingRef.current = true;
      }}
      onCompositionEnd={() => {
        composingRef.current = false;
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          if (composingRef.current || e.nativeEvent.isComposing) return;
          e.preventDefault();
          e.stopPropagation();
          e.nativeEvent.stopImmediatePropagation();
          skipNextBlurRef.current = true;
          commitDraft(true);
          inputRef.current?.blur();
          onEditComplete?.(e.shiftKey ? "shift-enter" : "enter");
        } else if (e.key === "Tab" && (interceptTab || onEditComplete)) {
          if (composingRef.current || e.nativeEvent.isComposing) return;
          e.preventDefault();
          e.stopPropagation();
          e.nativeEvent.stopImmediatePropagation();
          skipNextBlurRef.current = true;
          commitDraft(true);
          inputRef.current?.blur();
          onEditComplete?.(e.shiftKey ? "shift-tab" : "tab");
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          e.nativeEvent.stopImmediatePropagation();
          cancelDraft();
          onEditComplete?.("escape");
        }
      }}
      onBlur={() => {
        composingRef.current = false;
        if (skipNextBlurRef.current) {
          skipNextBlurRef.current = false;
          return;
        }
        if (editing) {
          commitDraft();
        } else {
          hasLocalEditRef.current = false;
          setHasLocalEdit(false);
          didEditRef.current = false;
        }
        onEditComplete?.("blur");
      }}
      className={className}
    />
  );
}
