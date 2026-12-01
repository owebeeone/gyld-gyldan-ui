import { defineGrip, DESKTOP_OPEN_TOOL, DESKTOP_RETARGET_TAB, grok, main } from '@grythjs/plugin-api';
import { DESKTOP_CURRENT, DESKTOP_WINDOWS } from '@grythjs/desktop';
import { createAtomValueTap } from '@owebeeone/grip-react';
import { CATALOG } from './catalog-connection';
import { TOOL } from './tool-links';

type RecordLink = Readonly<(
  { toolId: typeof TOOL.taskRecord | typeof TOOL.documentRecord; recordId?: string }
  | { toolId: typeof TOOL.sessionInspector; recordId: string }
) & { sourceTabId?: string }>;
export const OPEN_RECORD_LINK = defineGrip<(link: RecordLink) => void>('Gyld.Records.Open');

export function recordNavigationTaps() {
  const catalog = grok.query(CATALOG, main);
  const windows = grok.query(DESKTOP_WINDOWS, main);
  const desktop = grok.query(DESKTOP_CURRENT, main);
  const open = grok.query(DESKTOP_OPEN_TOOL, main);
  const retarget = grok.query(DESKTOP_RETARGET_TAB, main);
  for (const drip of [catalog, windows, desktop, open, retarget]) drip.subscribe(() => {});

  function show({ toolId, recordId, sourceTabId }: RecordLink) {
    const scope = catalog.get();
    if (!scope) return;
    const mountId = scope.mount.mountId;
    const handleId = scope.handle;
    const params = { mountId, handleId, ...(recordId === undefined ? { create: true } : { recordId }),
      ...(sourceTabId === undefined ? {} : { sourceTabId }) };
    if (recordId !== undefined) {
      const layout = windows.get() ?? [];
      const desk = desktop.get() ?? 1;
      for (const frame of [...layout].reverse()) {
        const owner = layout.find(item => item.id === frame.dock?.foundation) ?? frame;
        if (owner.desktop !== desk && !owner.sticky) continue;
        const tab = frame.tabs.find(item => item.facet === toolId && item.params?.recordId === recordId
          && item.params.mountId === mountId && item.params.handleId === handleId);
        if (tab) {
          retarget.get()?.(tab.id, { ...tab.params, ...params });
          return;
        }
      }
    }
    open.get()?.({ toolId, params });
  }

  grok.registerTap(createAtomValueTap(OPEN_RECORD_LINK, { initial: show }));
}
