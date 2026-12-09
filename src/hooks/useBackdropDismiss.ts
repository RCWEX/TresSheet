import React, { useCallback, useRef } from "react";
import { createBackdropDismissController } from "../utils/modalBackdrop";

export interface BackdropDismissHandlers {
  onMouseDown: (e: React.MouseEvent<HTMLElement>) => void;
  onMouseUp: (e: React.MouseEvent<HTMLElement>) => void;
  onClick: (e: React.MouseEvent<HTMLElement>) => void;
}

/**
 * Returns backdrop mouse handlers that invoke `onDismiss` only when both `mousedown`
 * and `mouseup`/`click` occur directly on the backdrop element (`e.target === e.currentTarget`).
 */
export function useBackdropDismiss(
  onDismiss: () => void,
  enabled = true
): BackdropDismissHandlers {
  const controllerRef = useRef(createBackdropDismissController());

  const onMouseDown = useCallback((e: React.MouseEvent<HTMLElement>) => {
    controllerRef.current.handleMouseDown(
      e.target === e.currentTarget,
      e.button
    );
  }, []);

  const onMouseUp = useCallback((e: React.MouseEvent<HTMLElement>) => {
    controllerRef.current.handleMouseUp(
      e.target === e.currentTarget,
      e.button
    );
  }, []);

  const onClick = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      if (
        controllerRef.current.handleClick(
          e.target === e.currentTarget,
          enabled
        )
      ) {
        onDismiss();
      }
    },
    [enabled, onDismiss]
  );

  return { onMouseDown, onMouseUp, onClick };
}
