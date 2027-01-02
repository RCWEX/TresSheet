import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FileImage, X } from "lucide-react";
import { useBackdropDismiss } from "../hooks/useBackdropDismiss";
import { loadProjectImageDataUrl } from "../services/tauriApi";

interface ProjectImageThumbProps {
  projectRoot: string | null;
  resPath: string;
  size?: number; // px (default 20)
  lazy?: boolean;
  enablePreview?: boolean;
  /** Whether clicking the thumbnail opens the fullscreen lightbox (defaults to enablePreview) */
  enableClickLightbox?: boolean;
}

export const ProjectImageThumb: React.FC<ProjectImageThumbProps> = ({
  projectRoot,
  resPath,
  size = 20,
  lazy = false,
  enablePreview = true,
  enableClickLightbox,
}) => {
  const canClickLightbox = enableClickLightbox ?? enablePreview;
  const wrapRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(!lazy);
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);

  // Hover floating preview & click lightbox
  const [hoverPos, setHoverPos] = useState<{ top: number; left: number } | null>(
    null
  );
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const hoverTimerRef = useRef<number | null>(null);
  const lightboxBackdrop = useBackdropDismiss(() => setLightboxOpen(false));

  useEffect(() => {
    if (!lazy || visible) return;
    const el = wrapRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          obs.disconnect();
        }
      },
      { rootMargin: "80px" }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [lazy, visible]);

  useEffect(() => {
    if (!visible || !projectRoot || !resPath) return;
    let cancelled = false;
    setFailed(false);
    loadProjectImageDataUrl(projectRoot, resPath).then((url) => {
      if (cancelled) return;
      if (url) {
        setDataUrl(url);
      } else {
        setDataUrl(null);
        setFailed(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [visible, projectRoot, resPath]);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!lightboxOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setLightboxOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightboxOpen]);

  const handleMouseEnter = () => {
    if (!enablePreview || !dataUrl) return;
    if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = window.setTimeout(() => {
      if (!wrapRef.current) return;
      const r = wrapRef.current.getBoundingClientRect();
      const cardW = 264;
      const cardH = 290;
      const left =
        r.right + 10 + cardW <= window.innerWidth
          ? r.right + 10
          : Math.max(8, r.left - cardW - 10);
      const top = Math.max(
        8,
        Math.min(r.top - 12, window.innerHeight - cardH - 8)
      );
      setHoverPos({ top, left });
    }, 150);
  };

  const handleMouseLeave = () => {
    if (hoverTimerRef.current) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHoverPos(null);
  };

  return (
    <>
      <div
        ref={wrapRef}
        style={{ width: size, height: size, minWidth: size, minHeight: size }}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onClick={(e) => {
          if (canClickLightbox && dataUrl) {
            e.stopPropagation();
            handleMouseLeave();
            setLightboxOpen(true);
          }
        }}
        className={`rounded-[3px] border border-[#3a3a42] ts-checkerboard overflow-hidden flex items-center justify-center shrink-0 ${
          canClickLightbox && dataUrl ? "cursor-zoom-in" : ""
        }`}
      >
        {dataUrl && !failed ? (
          <img
            src={dataUrl}
            alt=""
            onLoad={(e) =>
              setDims({
                w: e.currentTarget.naturalWidth,
                h: e.currentTarget.naturalHeight,
              })
            }
            onError={() => setFailed(true)}
            className="w-full h-full object-contain block pointer-events-none"
          />
        ) : (
          <FileImage className="w-3 h-3 text-[#71717a]" />
        )}
      </div>

      {/* Hover Floating Preview */}
      {hoverPos &&
        dataUrl &&
        !lightboxOpen &&
        createPortal(
          <div
            style={{ top: hoverPos.top, left: hoverPos.left, width: 264 }}
            className="fixed z-[60] pointer-events-none rounded-md border border-[#3c3c46] bg-[#1e1e21] shadow-2xl shadow-black/70 overflow-hidden"
          >
            <div className="w-full h-[220px] ts-checkerboard-lg flex items-center justify-center p-3 border-b border-[#303036]">
              <img
                src={dataUrl}
                alt=""
                className="max-w-full max-h-full object-contain"
              />
            </div>
            <div className="px-2.5 py-2 flex flex-col gap-0.5 bg-[#1e1e21]">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="font-medium text-[#e4e4e7] truncate">
                  {resPath.split("/").pop()}
                </span>
                {dims && (
                  <span className="font-mono tabular-nums text-[#a1a1aa] shrink-0">
                    {dims.w} × {dims.h}
                  </span>
                )}
              </div>
              <div className="text-[10px] font-mono text-[#71717a] truncate">
                {resPath}
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Click Lightbox Preview */}
      {lightboxOpen &&
        dataUrl &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-[70] bg-black/70 flex items-center justify-center p-6"
            onMouseDown={(e) => {
              e.stopPropagation();
              lightboxBackdrop.onMouseDown(e);
            }}
            onMouseUp={(e) => {
              e.stopPropagation();
              lightboxBackdrop.onMouseUp(e);
            }}
            onClick={(e) => {
              e.stopPropagation();
              lightboxBackdrop.onClick(e);
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="rounded-lg border border-[#3e3e48] bg-[#1e1e21] shadow-2xl overflow-hidden max-w-[540px] w-full flex flex-col"
            >
              <div className="px-4 py-2.5 border-b border-[#303036] bg-[#242428] flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#e4e4e7] truncate">
                    {resPath.split("/").pop()}
                  </div>
                  <div className="text-[11px] font-mono text-[#71717a] truncate">
                    {resPath}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {dims && (
                    <span className="text-[11px] font-mono tabular-nums px-1.5 py-0.5 rounded bg-[#2d2d34] text-[#d4d4d8]">
                      {dims.w} × {dims.h} px
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => setLightboxOpen(false)}
                    className="p-1 rounded text-[#8a8a96] hover:text-[#e4e4e7] hover:bg-[#303038]"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
              <div className="p-5 ts-checkerboard-lg flex items-center justify-center min-h-[260px] max-h-[68vh]">
                <img
                  src={dataUrl}
                  alt={resPath}
                  onLoad={(e) =>
                    setDims({
                      w: e.currentTarget.naturalWidth,
                      h: e.currentTarget.naturalHeight,
                    })
                  }
                  className="max-w-full max-h-[60vh] object-contain"
                />
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
};
