import type { ReactNode } from 'react';
import { useOpenView, type GyldTool, type Location } from './links';

export function View({ title, subtitle, actions, children }: {
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <article className="gyld-view">
      <header className="gyld-view-header">
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
        {actions && <div className="gyld-view-controls">{actions}</div>}
      </header>
      <div className="gyld-view-body">{children}</div>
    </article>
  );
}

export function LinkButton({ tool, location, children }: {
  tool: GyldTool;
  location: Location;
  children: ReactNode;
}) {
  const open = useOpenView();
  return (
    <button type="button" className="gyld-link" disabled={!open} onClick={() => open?.(tool, location)}>
      {children}
    </button>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="gyld-empty">{children}</p>;
}

export function Badge({ status }: { status: string }) {
  return <span className="gyld-badge" data-status={status.toLowerCase()}>{status}</span>;
}
