// Welcome page, opened once on install: pick series + book, learn the labels.
// Pro readers (Safari) get the same several-series list as the popup.

import { loadSettings, saveSettings, type Settings } from '../core/settings';
import { renderPickers, renderSeriesList, pickSeries, pickBook } from '../ui/pickers';
import { initGate, allowPick, isProUser, gateReady } from '../ui/gate';
import { IS_SAFARI_BUILD } from '../core/native';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const seriesEl = $<HTMLSelectElement>('series');
const bookEl = $<HTMLSelectElement>('book');
const singleEl = $('single');
const multiEl = $('multi');
const listEl = $('series-list');
const addEl = $<HTMLSelectElement>('add-series');
const savedEl = $('saved');
let settings: Settings;

if (IS_SAFARI_BUILD) {
  $('allow-note').hidden = false;
  $('change-hint').textContent = 'You can change this any time from Loreward in Safari.';
  $('step3-title').textContent = 'Find it in Safari';
  $('step3-body').textContent =
    "In Safari, tap the Page Menu button in the address bar (aA or the puzzle piece), then Loreward. From there you can switch it off for a site, or reveal everything on a page.";
}

function render() {
  const multi = isProUser();
  singleEl.hidden = multi;
  multiEl.hidden = !multi;
  if (multi) renderSeriesList(listEl, addEl, settings.active, (active) => save({ active }));
  else renderPickers(seriesEl, bookEl, settings);
  savedEl.hidden = settings.active.length === 0;
}

async function save(patch: Partial<Settings>) {
  settings = { ...settings, ...patch };
  render();
  await saveSettings(patch);
}

seriesEl.addEventListener('change', async () => {
  const picked = seriesEl.value;
  render(); // put the dropdown back until the pick is allowed
  if (await allowPick(picked)) save(pickSeries(picked));
});
bookEl.addEventListener('change', () => {
  const patch = pickBook(settings, Number(bookEl.value));
  if (patch) save(patch);
});

(async () => {
  settings = await loadSettings();
  await initGate();
  // Same rule as the popup: follow the App Store, but only when the app answered.
  if (IS_SAFARI_BUILD && gateReady() && settings.isPro !== isProUser()) await save({ isPro: isProUser() });
  render();
})();
