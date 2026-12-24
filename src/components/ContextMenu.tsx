import React, { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

interface ContextMenuProps {
  x: number;
  y: number;
  widthClass?: string;
  children: React.ReactNode;
}

/**
 * Unified dark desktop context menu container used across the entire app
 * (Sidebar sheet entries, DataGrid files, fields, groups, and cells).
 */
export const ContextMenu: React.FC<ContextMenuProps> = ({
  x,
  y,
  widthClass = "min-w-44 w-max max-w-[280px]",
  children,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    const margin = 8;
    const left = Math.max(
      margin,
      Math.min(x, window.innerWidth - rect.width - margin)
    );
    const top = Math.max(
      margin,
      Math.min(y, window.innerHeight - rect.height - margin)
    );
    setPos({ left: Math.round(left), top: Math.round(top) });
  }, [x, y]);

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      style={{
        left: pos ? pos.left : x,
        top: pos ? pos.top : y,
        opacity: pos ? 1 : 0,
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      className={`fixed z-50 ${widthClass} rounded-md border border-[#3a3a42] bg-[#1e1e21] shadow-xl shadow-black/55 py-1 text-[11px] leading-[15px] text-[#d4d4d8] select-none`}
    >
      {children}
    </div>,
    document.body
  );
};

interface ContextMenuHeaderProps {
  icon?: React.ReactNode;
  mono?: boolean;
  children: React.ReactNode;
}

export const ContextMenuHeader: React.FC<ContextMenuHeaderProps> = ({
  icon,
  mono = false,
  children,
}) => (
  <div
    className={`px-2.5 pt-0.5 pb-1.5 mb-0.5 text-[10.5px] leading-tight text-[#8a8a96] border-b border-[#303036] truncate flex items-center gap-1.5 ${
      mono ? "font-mono" : ""
    }`}
  >
    {icon && <span className="shrink-0 flex items-center">{icon}</span>}
    <span className="truncate">{children}</span>
  </div>
);

interface ContextMenuItemProps {
  icon?: React.ReactNode;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}

export const ContextMenuItem: React.FC<ContextMenuItemProps> = ({
  icon,
  shortcut,
  danger = false,
  disabled = false,
  onClick,
  children,
}) => {
  const toneCls = disabled
    ? "text-[#63636e] cursor-not-allowed"
    : danger
    ? "text-[#e58585] hover:bg-[#322426]"
    : "text-[#d4d4d8] hover:bg-[#2a2a31]";

  const iconToneCls = disabled
    ? "text-[#52525c]"
    : danger
    ? "text-[#e58585]"
    : "text-[#a1a1aa]";

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`w-full px-2.5 py-[5px] text-left text-[11px] leading-[15px] flex items-center gap-2 transition-colors ${toneCls}`}
    >
      {icon && (
        <span className={`shrink-0 flex items-center ${iconToneCls}`}>
          {icon}
        </span>
      )}
      <span className="truncate">{children}</span>
      {shortcut && (
        <span className="ml-auto pl-3 text-[10px] leading-none font-mono text-[#71717a] shrink-0">
          {shortcut}
        </span>
      )}
    </button>
  );
};

export const ContextMenuSeparator: React.FC = () => (
  <div className="my-1 border-t border-[#303036]" />
);
