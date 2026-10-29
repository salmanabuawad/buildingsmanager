/**
 * Reload open tabs onto a newer deploy.
 *
 * Each build writes version.json ({ buildId }) next to index.html and bakes the same
 * id into the bundle. A tab that stays open across a deploy keeps running the old
 * code (which is how a fixed upload bug kept corrupting files in one browser). We
 * re-check version.json when the tab is shown or focused and every few minutes:
 * - tab hidden / just shown or focused → reload right away
 * - tab visible and in use → show a banner with a reload button, and reload the
 *   next time the user comes back to the tab (at most one automatic reload per build)
 */

declare const __APP_BUILD_ID__: string;

const CHECK_INTERVAL_MS = 5 * 60 * 1000;
const BANNER_ID = 'app-update-banner';
const RELOAD_KEY = 'app-version-reloaded-for';

let checking = false;

async function fetchLatestBuildId(): Promise<string | null> {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}version.json?_=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return null;
    const data = (await res.json()) as { buildId?: string };
    return data?.buildId ? String(data.buildId) : null;
  } catch {
    return null;
  }
}

function showBanner() {
  if (document.getElementById(BANNER_ID)) return;
  const bar = document.createElement('div');
  bar.id = BANNER_ID;
  bar.dir = 'rtl';
  bar.style.cssText =
    'position:fixed;bottom:16px;left:50%;transform:translateX(-50%);z-index:2147483646;' +
    'background:#1e3a5f;color:#fff;padding:10px 16px;border-radius:10px;box-shadow:0 4px 16px rgba(0,0,0,.25);' +
    'display:flex;gap:12px;align-items:center;font-size:14px;max-width:calc(100vw - 32px)';
  const text = document.createElement('span');
  text.textContent = 'גרסה חדשה של המערכת זמינה. שמור את השינויים ורענן.';
  const btn = document.createElement('button');
  btn.textContent = 'רענן עכשיו';
  btn.style.cssText = 'background:#fff;color:#1e3a5f;border:0;border-radius:6px;padding:6px 12px;font-weight:600;cursor:pointer';
  btn.onclick = () => window.location.reload();
  bar.append(text, btn);
  document.body.appendChild(bar);
}

async function check(reloadIfNew: boolean) {
  if (checking) return;
  checking = true;
  try {
    const latest = await fetchLatestBuildId();
    if (!latest || latest === __APP_BUILD_ID__) return;
    // Reload at most once per new build id: if the reload still served old code
    // (e.g. a cache in the way), fall back to the banner instead of looping.
    let alreadyTried = false;
    try {
      alreadyTried = sessionStorage.getItem(RELOAD_KEY) === latest;
      if (!alreadyTried) sessionStorage.setItem(RELOAD_KEY, latest);
    } catch {
      /* storage unavailable: banner only */
      alreadyTried = true;
    }
    if (!alreadyTried && (reloadIfNew || document.hidden)) window.location.reload();
    else showBanner();
  } finally {
    checking = false;
  }
}

export function startVersionCheck() {
  if (__APP_BUILD_ID__ === 'dev') return;

  // Returning to the tab is a safe moment to reload: the user isn't mid-edit.
  const onReturn = () => {
    if (document.hidden) return;
    void check(true);
  };
  document.addEventListener('visibilitychange', onReturn);
  window.addEventListener('focus', onReturn);

  void check(true);
  window.setInterval(() => void check(false), CHECK_INTERVAL_MS);
}
