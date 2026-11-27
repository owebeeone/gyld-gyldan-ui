import { openViewerSession } from './viewer-session';

export async function browserSession() {
  const sessionId = await openViewerSession();
  const key = 'gyld.viewer.private-page';
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  const restoring = navigation?.type === 'reload' || navigation?.type === 'back_forward';
  let pageId: string = crypto.randomUUID();
  try {
    if (restoring && navigator.locks) pageId = sessionStorage.getItem(key) ?? pageId;
    if (navigator.locks && !await hold(pageId)) {
      pageId = crypto.randomUUID();
      await hold(pageId);
    }
    sessionStorage.setItem(key, pageId);
  } catch {
    // Private state remains isolated if browser session storage is unavailable.
  }
  return { sessionId, pageId };
}

function hold(pageId: string): Promise<boolean> {
  return new Promise(resolve => {
    void navigator.locks.request(`gyld.viewer.glial:${pageId}`, { ifAvailable: true }, lock => {
      resolve(lock !== null);
      if (!lock) return;
      return new Promise<void>(release => addEventListener('pagehide', () => release(), { once: true }));
    }).catch(() => resolve(false));
  });
}
