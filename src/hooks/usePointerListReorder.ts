import React, { useCallback, useEffect, useRef, useState } from "react";

export interface PointerReorderState {
  draggingIdx: number | null;
  overIdx: number | null;
  setItemRef: (idx: number) => (el: HTMLElement | null) => void;
  startDrag: (idx: number, e: React.PointerEvent) => void;
}

export interface PointerAxisReorderOptions {
  itemCount: number;
  axis: "horizontal" | "vertical";
  thresholdPx?: number;
  scrollContainerRef?: React.RefObject<HTMLElement | null>;
  leadingOffsetPx?: number;
  onReorder: (fromIdx: number, toIdx: number) => void;
}

export interface PointerAxisReorderState {
  draggingIdx: number | null;
  overIdx: number | null;
  pointerPos: { x: number; y: number } | null;
  setItemRef: (idx: number) => (el: HTMLElement | null) => void;
  startDrag: (idx: number, e: React.PointerEvent) => void;
}

/**
 * Pure Pointer-Events vertical list drag-to-reorder hook.
 * Works reliably inside Tauri v2 Windows WebView2 where native HTML5 DnD is intercepted.
 */
export function usePointerListReorder(
  itemCount: number,
  onReorder: (fromIdx: number, toIdx: number) => void
): PointerReorderState {
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);
  const [overIdx, setOverIdx] = useState<number | null>(null);
  const itemRefs = useRef<(HTMLElement | null)[]>([]);
  const dragRef = useRef<{ from: number; over: number } | null>(null);
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;

  const setItemRef = useCallback(
    (idx: number) => (el: HTMLElement | null) => {
      itemRefs.current[idx] = el;
    },
    []
  );

  const startDrag = useCallback(
    (idx: number, e: React.PointerEvent) => {
      if (e.button !== 0 || itemCount <= 1) return;
      e.preventDefault();
      e.stopPropagation();

      dragRef.current = { from: idx, over: idx };
      setDraggingIdx(idx);
      setOverIdx(idx);

      const prevCursor = document.body.style.cursor;
      const prevSelect = document.body.style.userSelect;
      document.body.style.cursor = "grabbing";
      document.body.style.userSelect = "none";

      const handleMove = (me: PointerEvent) => {
        const state = dragRef.current;
        if (!state) return;
        const clientY = me.clientY;

        let target = state.over;
        for (let i = 0; i < itemCount; i++) {
          const el = itemRefs.current[i];
          if (!el) continue;
          const rect = el.getBoundingClientRect();
          if (clientY >= rect.top && clientY <= rect.bottom) {
            target = i;
            break;
          }
          if (i === 0 && clientY < rect.top) {
            target = 0;
            break;
          }
          if (i === itemCount - 1 && clientY > rect.bottom) {
            target = itemCount - 1;
            break;
          }
        }

        if (target !== state.over) {
          state.over = target;
          setOverIdx(target);
        }
      };

      const finish = () => {
        window.removeEventListener("pointermove", handleMove);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevSelect;

        const state = dragRef.current;
        dragRef.current = null;
        setDraggingIdx(null);
        setOverIdx(null);

        if (state && state.from !== state.over) {
          onReorderRef.current(state.from, state.over);
        }
      };

      window.addEventListener("pointermove", handleMove);
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", finish);
    },
    [itemCount]
  );

  return {
    draggingIdx,
    overIdx,
    setItemRef,
    startDrag,
  };
}

/**
 * Pure Pointer-Events horizontal/vertical drag-to-reorder hook with drag threshold
 * and smooth container edge auto-scrolling (safe for Tauri v2 Windows WebView2).
 */
export function usePointerAxisReorder({
  itemCount,
  axis,
  thresholdPx = 5,
  scrollContainerRef,
  leadingOffsetPx = 0,
  onReorder,
}: PointerAxisReorderOptions): PointerAxisReorderState {
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);
  const [overIdx, setOverIdx] = useState<number | null>(null);
  const [pointerPos, setPointerPos] = useState<{ x: number; y: number } | null>(
    null
  );

  const itemRefs = useRef<(HTMLElement | null)[]>([]);
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  const setItemRef = useCallback(
    (idx: number) => (el: HTMLElement | null) => {
      itemRefs.current[idx] = el;
    },
    []
  );

  const startDrag = useCallback(
    (idx: number, e: React.PointerEvent) => {
      if (e.button !== 0 || itemCount <= 1) return;
      const targetEl = e.target as HTMLElement | null;
      if (
        targetEl?.closest("[data-no-drag], button, input, select, textarea, a")
      ) {
        return;
      }

      cleanupRef.current?.();

      const startX = e.clientX;
      const startY = e.clientY;
      let lastX = startX;
      let lastY = startY;
      let activated = false;
      let currentOver = idx;
      let rafId: number | null = null;
      let prevCursor = "";
      let prevSelect = "";

      const updateOver = (clientX: number, clientY: number) => {
        let nextTarget = currentOver;
        let firstIdx = -1;
        let lastIdx = -1;
        for (let i = 0; i < itemCount; i++) {
          if (itemRefs.current[i]) {
            if (firstIdx === -1) firstIdx = i;
            lastIdx = i;
          }
        }
        if (firstIdx === -1) return;

        for (let i = firstIdx; i <= lastIdx; i++) {
          const el = itemRefs.current[i];
          if (!el) continue;
          const rect = el.getBoundingClientRect();
          if (axis === "horizontal") {
            if (clientX >= rect.left && clientX <= rect.right) {
              nextTarget = i;
              break;
            }
            if (i === firstIdx && clientX < rect.left) {
              nextTarget = firstIdx;
              break;
            }
            if (i === lastIdx && clientX > rect.right) {
              nextTarget = lastIdx;
              break;
            }
          } else {
            if (clientY >= rect.top && clientY <= rect.bottom) {
              nextTarget = i;
              break;
            }
            if (i === firstIdx && clientY < rect.top) {
              nextTarget = firstIdx;
              break;
            }
            if (i === lastIdx && clientY > rect.bottom) {
              nextTarget = lastIdx;
              break;
            }
          }
        }

        if (nextTarget !== currentOver) {
          currentOver = nextTarget;
          setOverIdx(nextTarget);
        }
      };

      const autoScrollTick = () => {
        if (!activated) return;
        const container = scrollContainerRef?.current;
        if (container) {
          const rect = container.getBoundingClientRect();
          const edgeZone = 48;
          const maxStep = 14;
          let scrolled = false;

          if (axis === "horizontal") {
            const leftEdge = rect.left + leadingOffsetPx;
            if (lastX < leftEdge + edgeZone && container.scrollLeft > 0) {
              const ratio = Math.min(
                1,
                Math.max(0.15, (leftEdge + edgeZone - lastX) / edgeZone)
              );
              container.scrollLeft -= Math.round(maxStep * ratio);
              scrolled = true;
            } else if (
              lastX > rect.right - edgeZone &&
              container.scrollLeft <
                container.scrollWidth - container.clientWidth
            ) {
              const ratio = Math.min(
                1,
                Math.max(0.15, (lastX - (rect.right - edgeZone)) / edgeZone)
              );
              container.scrollLeft += Math.round(maxStep * ratio);
              scrolled = true;
            }
          } else {
            const topEdge = rect.top + leadingOffsetPx;
            if (lastY < topEdge + edgeZone && container.scrollTop > 0) {
              const ratio = Math.min(
                1,
                Math.max(0.15, (topEdge + edgeZone - lastY) / edgeZone)
              );
              container.scrollTop -= Math.round(maxStep * ratio);
              scrolled = true;
            } else if (
              lastY > rect.bottom - edgeZone &&
              container.scrollTop <
                container.scrollHeight - container.clientHeight
            ) {
              const ratio = Math.min(
                1,
                Math.max(0.15, (lastY - (rect.bottom - edgeZone)) / edgeZone)
              );
              container.scrollTop += Math.round(maxStep * ratio);
              scrolled = true;
            }
          }

          if (scrolled) {
            updateOver(lastX, lastY);
          }
        }
        rafId = window.requestAnimationFrame(autoScrollTick);
      };

      const handleMove = (me: PointerEvent) => {
        lastX = me.clientX;
        lastY = me.clientY;

        if (!activated) {
          if (Math.hypot(lastX - startX, lastY - startY) < thresholdPx) {
            return;
          }
          activated = true;
          prevCursor = document.body.style.cursor;
          prevSelect = document.body.style.userSelect;
          document.body.style.cursor = "grabbing";
          document.body.style.userSelect = "none";
          window.getSelection()?.removeAllRanges();
          setDraggingIdx(idx);
          setOverIdx(idx);
          setPointerPos({ x: lastX, y: lastY });
          rafId = window.requestAnimationFrame(autoScrollTick);
        }

        me.preventDefault();
        setPointerPos({ x: lastX, y: lastY });
        updateOver(lastX, lastY);
      };

      const teardown = () => {
        window.removeEventListener("pointermove", handleMove);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", cancel);
        window.removeEventListener("keydown", handleKeyDown, true);
        window.removeEventListener("blur", cancel);
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        if (activated) {
          document.body.style.cursor = prevCursor;
          document.body.style.userSelect = prevSelect;
          setDraggingIdx(null);
          setOverIdx(null);
          setPointerPos(null);

          // Swallow the synthetic click immediately following pointerup after a real drag
          const suppressClick = (ce: MouseEvent) => {
            ce.preventDefault();
            ce.stopPropagation();
            window.removeEventListener("click", suppressClick, true);
          };
          window.addEventListener("click", suppressClick, true);
          window.setTimeout(() => {
            window.removeEventListener("click", suppressClick, true);
          }, 0);
        }
        cleanupRef.current = null;
      };

      const finish = () => {
        const shouldCommit = activated && idx !== currentOver;
        const target = currentOver;
        teardown();
        if (shouldCommit) {
          onReorderRef.current(idx, target);
        }
      };

      const cancel = () => {
        teardown();
      };

      const handleKeyDown = (ke: KeyboardEvent) => {
        if (ke.key === "Escape" && activated) {
          ke.preventDefault();
          ke.stopPropagation();
          cancel();
        }
      };

      cleanupRef.current = teardown;
      window.addEventListener("pointermove", handleMove);
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", cancel);
      window.addEventListener("keydown", handleKeyDown, true);
      window.addEventListener("blur", cancel);
    },
    [itemCount, axis, thresholdPx, scrollContainerRef, leadingOffsetPx]
  );

  return {
    draggingIdx,
    overIdx,
    pointerPos,
    setItemRef,
    startDrag,
  };
}
