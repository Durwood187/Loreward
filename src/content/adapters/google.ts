// Google Search adapter (www.google.com/search).
//
// Structure confirmed on the live site (Oct 2026). Google's class names are
// scrambled and change often, so we lean on ids, jscontroller/jsname values
// and long-lived class names instead:
//   #eKIzJc                    the AI Overview block (heading "AI Overview")
//   [data-subtree="aimc"]      one AI Mode answer (the chat-style "AI Mode" tab, udm=50);
//                              one per conversation turn. The AI Overview contains one
//                              too, so those are excluded to avoid a box inside a box.
//   [jscontroller="SC7lYd"]    one regular web result (title + snippet), desktop layout
//   [data-dsrp]                one regular web result, mobile layout (phones / iPhone Safari)
//   [jscontroller="aD8OEe"]:has(heading level 3)
//                              one item in the mobile "Discussions and forums" box (Reddit,
//                              Facebook...). The same controller also wraps the Images box,
//                              which has no level-3 heading, so it isn't a unit.
//   .related-question-pair     one "People also ask" item, in two parts:
//     [role="button"][aria-expanded]   the question (normal checking)
//     [jsname="NRdf4c"]                the answer area; Google fills it with an
//                                      AI-written answer when the question is opened
//
// The question and answer are separate units on purpose: revealing a
// question must not also reveal its answer.
//
// AI answers get stricter treatment (see aiAnswerSelector in types.ts), and
// every unit here also uses the book-name rule (see bookMentionSelector).

import type { SiteAdapter } from './types';

const AI_ANSWERS = [
  '#eKIzJc',
  '[data-subtree="aimc"]:not(#eKIzJc *)',
  '.related-question-pair [jsname="NRdf4c"]',
];
const UNITS = [
  ...AI_ANSWERS,
  '.related-question-pair [role="button"][aria-expanded]',
  '[jscontroller="SC7lYd"]',
  '[data-dsrp]:not(#eKIzJc *)',
  '[jscontroller="aD8OEe"]:has([role="heading"][aria-level="3"]):not(.related-question-pair *):not(#eKIzJc *)',
].join(', ');

export const googleAdapter: SiteAdapter = {
  id: 'google',
  name: 'Google Search',
  matchesHost: (host) => host === 'www.google.com' || host === 'google.com',
  unitSelector: UNITS,
  aiAnswerSelector: AI_ANSWERS.join(', '),
  bookMentionSelector: UNITS,
  /** The search box text, so we know whether this search is about a series. */
  pageContext: (loc) => new URL(loc.href).searchParams.get('q') ?? '',
};
