export const VIEWER_SESSION_HEADER = 'x-gyld-viewer-session';
const sessionStorageKey = 'gyld.viewer.session';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function tabSession(): string | null {
  try {
    return sessionStorage.getItem(sessionStorageKey);
  } catch {
    return null;
  }
}

function claim(id: string): Promise<boolean> {
  return new Promise(resolve => {
    void navigator.locks.request(`gyld.viewer.session:${id}`, { ifAvailable: true }, lock => {
      resolve(lock !== null);
      if (lock === null) return;
      return new Promise<void>(release => {
        function onHide(event: PageTransitionEvent) {
          if (!event.persisted) {
            window.removeEventListener('pagehide', onHide);
            release();
          }
        }
        window.addEventListener('pagehide', onHide);
      });
    }).catch(() => resolve(false));
  });
}

export async function openViewerSession(): Promise<string> {
  const supplied = new URL(window.location.href).searchParams.get('session');
  if (supplied && uuid.test(supplied)) return supplied.toLowerCase();

  const [navigation] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  const saved = navigation?.type === 'reload' || navigation?.type === 'back_forward' ? tabSession() : null;
  let id = saved && uuid.test(saved) ? saved : crypto.randomUUID();
  if (navigator.locks && !await claim(id)) {
    // Some browsers copy sessionStorage when duplicating a tab. The original
    // document's lock keeps the duplicate from adopting its private session.
    id = crypto.randomUUID();
    await claim(id);
  }
  try {
    sessionStorage.setItem(sessionStorageKey, id);
  } catch {
    // A session still works for the lifetime of the page without storage.
  }
  return id;
}

export function viewerSessionLink(id: string): string {
  const url = new URL(window.location.href);
  url.searchParams.set('session', id);
  return url.href;
}
