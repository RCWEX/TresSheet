export interface BackdropDismissController {
  handleMouseDown: (isDirectBackdrop: boolean, button?: number) => void;
  handleMouseUp: (isDirectBackdrop: boolean, button?: number) => void;
  handleClick: (isDirectBackdrop: boolean, enabled?: boolean) => boolean;
  reset: () => void;
}

/**
 * Tracks whether both primary pointer-down and pointer-up occurred directly on a modal
 * backdrop (`e.target === e.currentTarget`), preventing accidental dismissal when the user
 * drags to select text inside an input/textarea and releases the mouse outside the dialog.
 */
export function createBackdropDismissController(): BackdropDismissController {
  let pressedOnBackdrop = false;
  let releasedOnBackdrop = false;

  return {
    handleMouseDown(isDirectBackdrop: boolean, button = 0) {
      pressedOnBackdrop = button === 0 && isDirectBackdrop;
      releasedOnBackdrop = false;
    },
    handleMouseUp(isDirectBackdrop: boolean, button = 0) {
      releasedOnBackdrop = button === 0 && isDirectBackdrop;
    },
    handleClick(isDirectBackdrop: boolean, enabled = true): boolean {
      const shouldDismiss =
        enabled && pressedOnBackdrop && releasedOnBackdrop && isDirectBackdrop;
      pressedOnBackdrop = false;
      releasedOnBackdrop = false;
      return shouldDismiss;
    },
    reset() {
      pressedOnBackdrop = false;
      releasedOnBackdrop = false;
    },
  };
}
