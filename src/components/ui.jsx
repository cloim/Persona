import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { LoaderCircle } from 'lucide-react';
export { default as SelectControl } from './SelectControl';
export { Modal } from './Modal';
export { default as Toast } from './Toast';

export function Button({ children, icon: Icon, busy, className = '', variant = 'secondary', ...props }) {
  return <button {...props} aria-busy={busy || undefined} disabled={props.disabled || busy} className={`button ${variant} ${className}`}>{busy ? <LoaderCircle size={16} className="spin"/> : Icon ? <Icon size={16}/> : null}{children}</button>;
}

export function Field({ label, hint, children, className = '' }) {
  return <label className={`field ${className}`}><span className="field-label">{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}

export function Empty({ icon: Icon, title, children }) {
  return <div className="empty"><Icon size={32}/><h3>{title}</h3>{children && <div className="empty-body">{children}</div>}</div>;
}

// 앵커에 연결된 포털 메뉴. 공간이 부족하면 위로 열고 보이는 뷰포트 안에 유지한다.
// Escape는 window 캡처 단계에서 처리해 열려 있는 Modal보다 먼저 이 메뉴만 닫는다.
export function Popover({ anchorRef, open, onClose, align = 'end', label, children }) {
  const panel = useRef(null);
  useLayoutEffect(() => {
    if (!open || !anchorRef.current || !panel.current) return undefined;
    const viewport = window.visualViewport;
    const place = () => {
      const rect = anchorRef.current.getBoundingClientRect();
      const el = panel.current;
      const gap = 6, margin = 8;
      const left = (viewport?.offsetLeft ?? 0) + margin;
      const top = (viewport?.offsetTop ?? 0) + margin;
      const right = left + (viewport?.width ?? document.documentElement.clientWidth) - margin * 2;
      const bottom = top + (viewport?.height ?? window.innerHeight) - margin * 2;
      el.style.minWidth = `min(200px, ${right - left}px)`;
      el.style.maxWidth = `${right - left}px`;
      el.style.maxHeight = `${bottom - top}px`;
      const below = Math.max(0, bottom - rect.bottom - gap);
      const above = Math.max(0, rect.top - gap - top);
      const openAbove = el.getBoundingClientRect().height > below && above > below;
      el.style.maxHeight = `${Math.min(bottom - top, openAbove ? above : below)}px`;
      const size = el.getBoundingClientRect();
      const x = align === 'end' ? rect.right - size.width : rect.left;
      const y = openAbove ? rect.top - gap - size.height : rect.bottom + gap;
      el.style.top = `${Math.max(top, Math.min(y, bottom - size.height))}px`;
      el.style.left = `${Math.max(left, Math.min(x, right - size.width))}px`;
      el.style.right = 'auto';
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    viewport?.addEventListener('resize', place);
    viewport?.addEventListener('scroll', place);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      viewport?.removeEventListener('resize', place);
      viewport?.removeEventListener('scroll', place);
    };
  }, [open, anchorRef, align]);
  useEffect(() => {
    if (!open) return undefined;
    const key = event => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onClose();
      anchorRef.current?.focus();
    };
    const pointer = event => {
      if (panel.current?.contains(event.target) || anchorRef.current?.contains(event.target)) return;
      onClose();
    };
    window.addEventListener('keydown', key, true);
    document.addEventListener('pointerdown', pointer, true);
    panel.current?.querySelector('[role="menuitem"]:not([disabled])')?.focus();
    return () => { window.removeEventListener('keydown', key, true); document.removeEventListener('pointerdown', pointer, true); };
  }, [open, onClose, anchorRef]);
  if (!open) return null;
  return createPortal(<div ref={panel} className="popover" role="menu" aria-label={label}>{children}</div>, document.body);
}
