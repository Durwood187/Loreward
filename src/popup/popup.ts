// The toolbar popup: pick series + book, master switch, per-site switch,
// and "reveal all on this page".

import { ALL_SERIES } from '../generated/series-index';
import { PAGE_CMD_KEY, PAGE_REPLY_KEY, PAGE_STATUS_KEY, loadSettings, saveSettings, maxActiveSeries, shouldShowRatingPrompt, PAYMENTS_ENABLED, type Settings } from '../core/settings';
import { REVIEWS_URL } from '../core/links';
import { renderPickers, renderSeriesList, pickSeries, pickBook } from '../ui/pickers';
import { initGate, allowPick, isProUser, gateReady } from '../ui/gate';
import { IS_SAFARI_BUILD } from '../core/native';
import type { Request, StatusReply, RevealAllReply } from '../core/messages';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const enabledEl = $<HTMLInputElement>('enabled');
const seriesEl = $<HTMLSelectElement>('series');
const bookEl = $<HTMLSelectElement>('book');
const tierNote = $('tier-note');
const singleEl = $('single');
const multiEl = $('multi');
const listEl = $('series-list');
const addEl = $<HTMLSelectElement>('add-series');
const rateEl = $('rate');
const rateLink = $<HTMLAnchorElement>('rate-link');
const rateDismiss = $<HTMLButtonElement>('rate-dismiss');
rateLink.href = REVIEWS_URL;
const siteStatus = $('site-status');
const siteControls = $('site-controls');
const siteName = $('site-name');
const siteEnabled = $<HTMLInputElement>('site-enabled');
const revealBtn = $<HTMLButtonElement>('reveal-all');

if (IS_SAFARI_BUILD) document.documentElement.classList.add('safari');

let settings: Settings;
let site: StatusReply | null = null;

function render() {
  document.body.classList.toggle('off', !settings.enabled);
  enabledEl.checked = settings.enabled;

  // Pro (Safari) gets a list of series; everyone else edits one series slot.
  const multi = isProUser();
  singleEl.hidden = multi;
  multiEl.hidden = !multi;
  if (multi) renderSeriesList(listEl, addEl, settings.active, (active) => save({ active }));
  else renderPickers(seriesEl, bookEl, settings);

  tierNote.hidden = !PAYMENTS_ENABLED || ALL_SERIES.length < 2 || maxActiveSeries(settings.isPro) > 1;
  rateEl.hidden = !shouldShowRatingPrompt(settings, Date.now());

  if (site) {
    siteName.textContent = site.siteName;
    siteEnabled.checked = !settings.disabledSites.includes(site.siteId);
    revealBtn.disabled = site.blockedCount === 0;
    revealBtn.textContent = site.blockedCount > 0 ? `Reveal all on this page (${site.blockedCount})` : 'Nothing hidden on this page';
  }
}

async function save(patch: Partial<Settings>) {
  settings = { ...settings, ...patch };
  render();
  await saveSettings(patch);
  // Content script rescans on storage change; refresh the count shortly after.
  setTimeout(refreshSite, 250);
}

// TEMP diagnostics for Safari on iPhone: what each step returned. Remove before release.
const diag: string[] = [];
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 80);

async function activeTabId(): Promise<number | undefined> {
  // Safari on iPhone doesn't always report a "current window" to the popup; fall back to the last focused one.
  const queries: [string, chrome.tabs.QueryInfo][] = [
    ['cur', { active: true, currentWindow: true }],
    ['last', { active: true, lastFocusedWindow: true }],
    ['any', { active: true }],
  ];
  for (const [name, q] of queries) {
    try {
      const tabs = await chrome.tabs.query(q);
      diag.push(`${name}:${tabs.length}${tabs[0] ? ` id=${tabs[0].id}` : ''}`);
      if (tabs[0]?.id !== undefined) return tabs[0].id;
    } catch (e) { diag.push(`${name}:err ${errText(e)}`); }
  }
  return undefined;
}

/** Callback style, which some Safari versions handle better than the promise style. */
function sendWithCallback<T>(id: number, msg: Request): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(id, msg, (reply) => {
      const err = chrome.runtime.lastError;
      if (err) reject(new Error(err.message)); else resolve(reply as T);
    });
  });
}

/** Safari fallback: post the request in storage and wait briefly for the visible page to answer. */
function sendViaStorage<T>(msg: Request): Promise<T | null> {
  const id = Date.now() + Math.random();
  return new Promise((resolve) => {
    const done = (reply: T | null) => {
      chrome.storage.onChanged.removeListener(listener);
      clearTimeout(timer);
      resolve(reply);
    };
    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      const r = area === 'local' ? changes[PAGE_REPLY_KEY]?.newValue as { id: number; reply: T } | undefined : undefined;
      if (r?.id === id) done(r.reply);
    };
    const timer = setTimeout(() => done(null), 1200);
    chrome.storage.onChanged.addListener(listener);
    chrome.storage.local.set({ [PAGE_CMD_KEY]: { id, msg } });
  });
}

async function sendToTab<T>(msg: Request): Promise<T | null> {
  diag.length = 0;
  // Two tries: the page can still be starting up when the popup opens.
  for (let attempt = 0; attempt < 2; attempt++) {
    const id = await activeTabId();
    if (id !== undefined) {
      const ways: [string, () => Promise<T | undefined>][] = [
        ['promise', () => chrome.tabs.sendMessage(id, msg) as Promise<T | undefined>],
        ['callback', () => sendWithCallback<T>(id, msg)],
      ];
      const b = (globalThis as { browser?: typeof chrome }).browser;
      if (b?.tabs?.sendMessage) ways.push(['browser', () => b.tabs.sendMessage(id, msg) as Promise<T | undefined>]);
      for (const [name, send] of ways) {
        try {
          const reply = await send();
          diag.push(`${name}:${reply ? 'ok' : 'empty'}`);
          if (reply) return reply;
        } catch (e) { diag.push(`${name}:err ${errText(e)}`); }
      }
    }
    if (IS_SAFARI_BUILD) {
      const reply = await sendViaStorage<T>(msg);
      diag.push(`storage:${reply ? 'ok' : 'none'}`);
      if (reply) return reply;
    }
    if (attempt === 0) await new Promise((r) => setTimeout(r, 400));
  }
  return null; // not a supported site, or Safari isn't letting Loreward run here
}

/** Safari: the status the page last posted, if it's recent enough to be the page under this popup. */
async function postedStatus(): Promise<StatusReply | null> {
  const p = (await chrome.storage.local.get(PAGE_STATUS_KEY))[PAGE_STATUS_KEY] as
    (StatusReply & { at: number; vis: string; why: string }) | undefined;
  if (!p) { diag.push('posted:none'); return null; }
  const age = Math.round((Date.now() - p.at) / 1000);
  diag.push(`posted:${p.siteId} n=${p.blockedCount} ${age}s ${p.vis} ${p.why}`);
  // The page re-posts every 1.5s while visible and again when it's paused, so a fresh post is this page.
  return age <= 5 ? { siteId: p.siteId, siteName: p.siteName, blockedCount: p.blockedCount } : null;
}

async function refreshSite() {
  site = await sendToTab<StatusReply>({ type: 'ss:getStatus' });
  if (!site && IS_SAFARI_BUILD) site = await postedStatus();
  siteControls.hidden = !site;
  siteStatus.hidden = !!site;
  if (!site) {
    siteStatus.textContent = IS_SAFARI_BUILD
      ? 'Not seeing blurs on Google or Reddit? Safari may be blocking Loreward. Go to Settings → Apps → Safari → Extensions → Loreward and set Google and Reddit to Allow.'
      : "Loreward doesn't run on this page.";
    siteStatus.className = IS_SAFARI_BUILD ? 'note' : 'hint';
    if (IS_SAFARI_BUILD) siteStatus.textContent += `  [test: ${diag.join(' | ')}]`;
  }
  render();
}

enabledEl.addEventListener('change', () => save({ enabled: enabledEl.checked }));

seriesEl.addEventListener('change', async () => {
  const picked = seriesEl.value;
  render(); // put the dropdown back until the pick is allowed
  if (await allowPick(picked)) save(pickSeries(picked));
});

bookEl.addEventListener('change', () => {
  const patch = pickBook(settings, Number(bookEl.value));
  if (patch) save(patch);
});

siteEnabled.addEventListener('change', () => {
  if (!site) return;
  const others = settings.disabledSites.filter((s) => s !== site!.siteId);
  save({ disabledSites: siteEnabled.checked ? others : [...others, site.siteId] });
});

// Either choice retires the rating prompt for good.
rateLink.addEventListener('click', () => save({ ratingPrompt: 'done' }));
rateDismiss.addEventListener('click', () => save({ ratingPrompt: 'done' }));

revealBtn.addEventListener('click', async () => {
  await sendToTab<RevealAllReply>({ type: 'ss:revealAll' });
  await refreshSite();
});

(async () => {
  settings = await loadSettings();
  await initGate();
  // Keep the stored Pro flag in step with the App Store (it decides how many series the page shields).
  // Only when the app answered, so an unreachable app never downgrades a Pro reader.
  if (IS_SAFARI_BUILD && gateReady() && settings.isPro !== isProUser()) await save({ isPro: isProUser() });
  render();
  await refreshSite();
})();
