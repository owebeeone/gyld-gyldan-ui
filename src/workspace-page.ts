import type { AsyncRequestState, AsyncTapController } from '@owebeeone/grip-react';
import type { CatalogData } from './catalog-reads';

export function workspacePage<Row>(
  data: CatalogData | undefined,
  name: string,
  status: AsyncRequestState | undefined,
  refresh: AsyncTapController | undefined,
) {
  const state = status?.state;
  return {
    project: data?.workspace?.project as { title?: string } | undefined,
    handle: data?.workspace?.handle as { label?: string } | undefined,
    writable: data?.workspace?.read_only === false,
    rows: data?.[name]?.items as readonly Row[] | undefined,
    hasNext: Boolean(data?.[name]?.next_after),
    busy: state?.type === 'loading' || state?.type === 'stale-while-revalidate',
    error: state?.type === 'error' || state?.type === 'stale-with-error' ? state.error.message : undefined,
    refresh: refresh && (() => refresh.refresh(true)),
  };
}
