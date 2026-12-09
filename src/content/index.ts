// Content script entry point: runs on supported sites at document_start.
// Wires settings (chrome.storage) and popup messages to the Shield.

import { compileMatcher, compileRelevance, compileBookMentions } from '../core/matcher';
import { loadSettings, onSettingsChanged, effectiveActive, findSeries, PAGE_CMD_KEY, PAGE_REPLY_KEY } from '../core/settings';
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

  // Safari on iPhone: tab messages from the popup arrive empty, so the popup also
  // posts its request in storage. Only the page the reader is looking at answers.
  if (IS_SAFARI_BUILD) {
    chrome.storage.onChanged.addListener((changes, area) => {
      const cmd = area === 'local' ? changes[PAGE_CMD_KEY]?.newValue as { id: number; msg: Request } | undefined : undefined;
      if (!cmd || document.visibilityState !== 'visible') return;
      const reply = answer(cmd.msg);
      if (reply) chrome.storage.local.set({ [PAGE_REPLY_KEY]: { id: cmd.id, reply } });
    });
  }
}
