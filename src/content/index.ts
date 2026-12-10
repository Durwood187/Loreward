// Content script entry point: runs on supported sites at document_start.
// Wires settings (chrome.storage) and popup messages to the Shield.

import { compileMatcher, compileRelevance, compileBookMentions } from '../core/matcher';
import { loadSettings, onSettingsChanged, effectiveActive, findSeries, PAGE_CMD_KEY, PAGE_STATUS_KEY } from '../core/settings';
import type { Request, StatusReply, RevealAllReply } from '../core/messages';
import { adapterForHost } from './adapters';
import { Shield, type ActiveMatcher } from './shield';
import { IS_SAFARI_BUILD } from '../core/native';

const adapter = adapterForHost(location.hostname);

if (adapter) {
  const shield = new Shield(adapter);

  async function applySettings() {
    const settings = await loadSettings();
    const siteOn = settings.enabled && !settings.disabledSites.includes(adapter!.id);
    const matchers: ActiveMatcher[] = effectiveActive(settings).map(({ seriesId, currentBook, notStarted }) => {
      const series = findSeries(seriesId)!;
      return {
        bookTitle: series.books[currentBook - 1].title,
        currentBook,
        notStarted,
        booksMentioned: compileBookMentions(series),
        seriesName: series.shortName ?? series.name,
        matcher: compileMatcher(series, currentBook),
        isRelevant: compileRelevance(series),
      };
    });
    shield.configure(matchers, siteOn);
  }

  // Start observing immediately so nothing added during page load is missed;
  // queued nodes are scanned once settings arrive (configure() scans the whole page anyway).
  shield.start();
  applySettings();
  onSettingsChanged(applySettings);

  const answer = (msg: Request): StatusReply | RevealAllReply | undefined => {
    if (msg?.type === 'ss:getStatus') return { siteId: adapter.id, siteName: adapter.name, blockedCount: shield.blockedCount() };
    if (msg?.type === 'ss:revealAll') return { revealed: shield.revealAll() };
    return undefined;
  };

  chrome.runtime.onMessage.addListener((msg: Request, _sender, sendResponse) => {
    const reply = answer(msg);
    if (reply) sendResponse(reply);
  });

  if (IS_SAFARI_BUILD) {
    // Safari on iPhone pauses the page while the popup is open, so the page can't answer it.
    // Instead the page posts its own status to storage whenever it changes (and as it's
    // paused), and picks up "reveal all" requests from storage once it's showing again.
    let lastPosted = '';
    let lastPostedAt = 0;
    let lastReveal = 0;
    const post = (why: string) => {
      const status = { siteId: adapter.id, siteName: adapter.name, blockedCount: shield.blockedCount() };
      const key = JSON.stringify(status) + document.visibilityState;
      // While nothing changes, re-post every few seconds so the popup knows the post is current.
      if (why === 'tick' && key === lastPosted && Date.now() - lastPostedAt < 3000) return;
      lastPosted = key;
      lastPostedAt = Date.now();
      chrome.storage.local.set({ [PAGE_STATUS_KEY]: { ...status, at: lastPostedAt, vis: document.visibilityState, why } });
    };
    const handleCmd = (cmd: { id: number; msg: Request } | undefined) => {
      if (!cmd || cmd.id <= lastReveal) return;
      lastReveal = cmd.id;
      answer(cmd.msg);
      post('cmd');
    };
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || document.visibilityState !== 'visible') return;
      handleCmd(changes[PAGE_CMD_KEY]?.newValue as { id: number; msg: Request } | undefined);
    });
    document.addEventListener('visibilitychange', async () => {
      post('vis');
      if (document.visibilityState !== 'visible') return;
      // A reveal asked for in the last minute, while this page was paused behind the popup.
      const cmd = (await chrome.storage.local.get(PAGE_CMD_KEY))[PAGE_CMD_KEY] as { id: number; msg: Request } | undefined;
      if (cmd?.msg?.type === 'ss:revealAll' && Date.now() - cmd.id < 60_000) handleCmd(cmd);
    });
    lastReveal = Date.now(); // ignore requests from before this page loaded
    post('load');
    setInterval(() => { if (document.visibilityState === 'visible') post('tick'); }, 1500);
  }
}
