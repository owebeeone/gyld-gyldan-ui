import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import './graph-menu.css';

export interface GraphMenuTarget {
  id: string;
  label: string;
  button: HTMLButtonElement;
  x: number;
  y: number;
}

export interface GraphMenuAction {
  label: string;
  run: (id: string) => void;
}

export function GraphMenu({ id, target, actions, onClose }: {
  id: string;
  target: GraphMenuTarget;
  actions: readonly GraphMenuAction[];
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const itemCount = actions.length;
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) {
      return;
    }

    if (!menu.matches(':popover-open')) {
      target.button.focus({ preventScroll: true });
      menu.showPopover();
    }
    const { width, height } = menu.getBoundingClientRect();
    const zoom = menu.currentCSSZoom || 1;
    const edge = 4;
    const left = Math.max(edge, Math.min(target.x, window.innerWidth - width - edge));
    const top = Math.max(edge, Math.min(target.y, window.innerHeight - height - edge));
    menu.style.left = `${left / zoom}px`;
    menu.style.top = `${top / zoom}px`;
    menu.querySelector('button')?.focus({ preventScroll: true });
  }, [target, itemCount]);

  function dismiss() {
    ref.current?.hidePopover();
    onClose();
    target.button.focus({ preventScroll: true });
  }

  function choose(action: (id: string) => void) {
    dismiss();
    action(target.id);
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.stopPropagation();
      if (event.key === 'Escape') {
        event.preventDefault();
      }
      dismiss();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const items = [...event.currentTarget.querySelectorAll('button')];
    const current = items.findIndex(item => item === document.activeElement);
    let next = 0;
    if (event.key === 'ArrowDown') {
      next = (current + 1) % items.length;
    } else if (event.key === 'ArrowUp') {
      next = (current + items.length - 1) % items.length;
    } else if (event.key === 'End') {
      next = items.length - 1;
    }
    items[next]?.focus({ preventScroll: true });
  }

  return <div id={id} className="gyld-graph-menu" ref={ref} popover="auto" role="menu"
    aria-label={`Actions for ${target.label}`} onKeyDown={navigate}
    onToggle={event => {
      if (event.newState === 'closed' && !event.currentTarget.matches(':popover-open')) {
        onClose();
      }
    }}>
    {actions.map(({ label, run }) =>
      <button key={label} type="button" role="menuitem" tabIndex={-1} onClick={() => choose(run)}>{label}</button>)}
  </div>;
}
