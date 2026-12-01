import { defineGrip } from '@grythjs/plugin-api';
import { createAtomValueTap, createFunctionTap } from '@owebeeone/grip-react';
import { CATALOG } from '../catalog-connection';
import { READ_PLAN, READ_REFRESH, READ_RESULT, READ_STATUS, type ReadPlan } from '../catalog-reads';
import { catalogMatchesLocation, LOCATION } from '../tool-links';

export interface RecordValue extends Record<string, unknown> {
  title?: string;
  concept?: string;
  fields?: Record<string, unknown>;
}
export interface SessionRecord {
  kind: 'task' | 'record';
  source: string;
  id: string;
  change: 'included' | 'added' | 'changed' | 'removed';
  before: RecordValue | null;
  after: RecordValue | null;
}
export interface Context {
  records: SessionRecord[];
  coverage?: { partial: boolean; limits: string[] };
}
export interface Message {
  sequence: number;
  direction: 'in' | 'out';
  kind: string;
  payload: unknown;
}
interface Inspection {
  title: string;
  acknowledged: (Context & { sequence: number }) | null;
  awaiting: (Context & { sequence: number; mode: 'full' | 'delta' }) | null;
  pending: Context & { changed: boolean };
  history: Message[];
  next_after: string | null;
}
export interface InspectorData extends Omit<Inspection, 'history'> {
  activity: readonly Message[];
  deliveries: readonly Message[];
}

// History page demand is private to this inspector tab and its selected session.
const PAGES = defineGrip<{ key: string; count: number }>('Gyld.SessionInspector.Pages');
type Scope = 'offline' | 'choose' | 'different-handle' | 'selected';
const SESSION_INSPECTOR_SCOPE = defineGrip<Scope>('Gyld.SessionInspector.Scope');
const MORE_SESSION_HISTORY = defineGrip<() => void>('Gyld.SessionInspector.More');
export const INSPECTOR_VIEW = defineGrip<{
  scope?: Scope; data?: InspectorData; busy: boolean; error?: string; refresh?: () => void; older?: () => void;
}>('Gyld.SessionInspector.View');

export function sessionInspectorTaps() {
  const pages = createAtomValueTap(PAGES);
  return [pages, createFunctionTap<{
    plan: typeof READ_PLAN; scope: typeof SESSION_INSPECTOR_SCOPE; more: typeof MORE_SESSION_HISTORY;
  }, { catalog: typeof CATALOG; location: typeof LOCATION; pages: typeof PAGES }>({
    provides: [READ_PLAN, SESSION_INSPECTOR_SCOPE, MORE_SESSION_HISTORY],
    homeParamGrips: [CATALOG, LOCATION, PAGES],
    compute({ getHomeParam: get }) {
      const catalog = get<'catalog'>(CATALOG);
      const location = get<'location'>(LOCATION);
      const id = location?.recordId;
      const scope: Scope = !catalog ? 'offline' : !id ? 'choose'
        : !catalogMatchesLocation(location, catalog) ? 'different-handle' : 'selected';
      type Output = typeof READ_PLAN | typeof SESSION_INSPECTOR_SCOPE | typeof MORE_SESSION_HISTORY;
      const result = new Map<Output, ReadPlan | Scope | (() => void)>([[SESSION_INSPECTOR_SCOPE, scope]]);
      if (!catalog || !id || scope !== 'selected') return result;
      const key = JSON.stringify([catalog.key, id]);
      const count = get<'pages'>(PAGES);
      result.set(READ_PLAN, { inspector: { request: { op: 'session.inspect', args: { record_id: id } },
        rows: 'history', pages: count?.key === key ? count.count : 1 } });
      result.set(MORE_SESSION_HISTORY, () => {
        if (get<'catalog'>(CATALOG)?.key !== catalog.key || get<'location'>(LOCATION)?.recordId !== id) return;
        pages.update(current => ({ key, count: current?.key === key ? current.count + 1 : 2 }));
      });
      return result;
    },
  }), createFunctionTap<{ view: typeof INSPECTOR_VIEW }, {
    scope: typeof SESSION_INSPECTOR_SCOPE; result: typeof READ_RESULT; status: typeof READ_STATUS;
    refresh: typeof READ_REFRESH; more: typeof MORE_SESSION_HISTORY;
  }>({
    provides: [INSPECTOR_VIEW],
    homeParamGrips: [SESSION_INSPECTOR_SCOPE, READ_RESULT, READ_STATUS, READ_REFRESH, MORE_SESSION_HISTORY],
    compute({ getHomeParam: get }) {
      const scope = get<'scope'>(SESSION_INSPECTOR_SCOPE);
      const row = scope === 'selected'
        ? get<'result'>(READ_RESULT)?.inspector as (Inspection & Record<string, unknown>) | undefined : undefined;
      const state = get<'status'>(READ_STATUS)?.state;
      const refresh = get<'refresh'>(READ_REFRESH);
      const data: InspectorData | undefined = row && {
        title: row.title, acknowledged: row.acknowledged, awaiting: row.awaiting,
        pending: row.pending, next_after: row.next_after,
        deliveries: row.history.filter(message => message.kind === 'context' || message.kind === 'ack'),
        activity: row.history.filter(message => message.kind !== 'context' && message.kind !== 'ack'),
      };
      return new Map([[INSPECTOR_VIEW, {
        scope, data,
        busy: state?.type === 'loading' || state?.type === 'stale-while-revalidate',
        error: state?.type === 'error' || state?.type === 'stale-with-error' ? state.error.message : undefined,
        refresh: refresh && (() => refresh.refresh(true)),
        older: get<'more'>(MORE_SESSION_HISTORY),
      }]]);
    },
  })];
}
