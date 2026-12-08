// The matcher answers one question: "does this text mention a term from a
// book the reader hasn't reached yet?"
//
// Matching rules:
//   - Whole words only: "Evi" matches "Evi" but not "Evil" or "Devi".
//   - Aliases count the same as the main term.
//   - Possessives and simple plurals match: "Raboniel's", "Raboniel’s", "Fused" → "Fuseds" (harmless),
//     "Everstorm" → "Everstorms", "Oathgate" → "Oathgates".
//   - Case-sensitive by default for characters and places (so "Veil" ≠ "veil"),
//     case-insensitive by default for events and concepts. Each term can override this.
//   - Words in the series allowlist never match on their own.
//   - Spaces inside a multi-word term match any whitespace ("Thaylen  Field", a line break, etc.).
//
// For speed, all blocked terms for a (series, book) setting are compiled into
// at most two regular expressions (one case-sensitive, one not), once.
//
// Events (see SpoilerEvent) are a second, separate check: a subject name and a cue
// word within EVENT_WINDOW words of each other, e.g. "Szeth ... dies". Unlike terms,
// events from the reader's CURRENT book are blocked too: you meet a book's
// characters as you read it, but its plot twists are still ahead of you.

import type { SeriesData, SpoilerEvent, Term } from './types';

export interface MatchHit {
  /** The term's main spelling (not the alias that matched). */
  term: string;
  /** The exact text that matched, e.g. "Raboniel’s". */
  matched: string;
  introducedIn: number;
}

export interface CompiledMatcher {
  /**
   * Returns the first blocked term found in the text, or null if the text is safe.
   * Terms marked needsContext only count when `inContext` is true (the page or
   * text is clearly about the series).
   */
  findSpoiler(text: string, inContext?: boolean): MatchHit | null;
  /** How many terms are being blocked at this setting (handy for tests and the popup). */
  blockedTermCount: number;
  /** How many events are being blocked at this setting. */
  blockedEventCount: number;
}

/** How close (in words) a subject and a cue must be for an event to count. */
export const EVENT_WINDOW = 20;

// Letters, digits, combining marks and underscore count as "part of a word".
const WORD_CHAR = '[\\p{L}\\p{N}\\p{M}_]';
// Optional ending after a term: possessive ('s / ’s / bare apostrophe) or plural (s / es).
const SUFFIX = "(?:['’]s|['’]|es|s)?";

export function isCaseSensitive(term: Term): boolean {
  if (term.caseSensitive !== undefined) return term.caseSensitive;
  return term.type === 'character' || term.type === 'place';
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Turns a term into regex source: escaped, with internal spaces matching any whitespace. */
function toPattern(variant: string): string {
  return variant
    .trim()
    .split(/\s+/)
    .map(escapeRegex)
    .join('\\s+');
}

function normalizeSpaces(s: string): string {
  return s.trim().replace(/\s+/g, ' ');
}

function buildRegex(variants: string[], caseSensitive: boolean): RegExp | null {
  if (variants.length === 0) return null;
  // Longest first so "Battle of Thaylen Field" wins over "Thaylen Field".
  const sorted = [...new Set(variants)].sort((a, b) => b.length - a.length);
  const alternation = sorted.map(toPattern).join('|');
  const source = `(?<!${WORD_CHAR})(${alternation})${SUFFIX}(?!${WORD_CHAR})`;
  return new RegExp(source, caseSensitive ? 'gu' : 'giu');
}

/**
 * Builds a matcher for a reader who is currently on `currentBook`.
 * A term is blocked when its introducedIn is greater than currentBook.
 */
export function compileMatcher(series: SeriesData, currentBook: number): CompiledMatcher {
  const allow = new Set(series.allowlist.map((w) => w.toLowerCase()));
  const blocked = series.terms.filter((t) => t.introducedIn > currentBook);

  // Two groups: ordinary terms, and "needsContext" terms that only count on a
  // page that's clearly about the series (e.g. "Zane", also a common first name).
  const plain = buildGroup(blocked.filter((t) => !t.needsContext), allow);
  const contextual = buildGroup(blocked.filter((t) => t.needsContext), allow);

  const events = buildEvents((series.events ?? []).filter((e) => e.happensIn >= currentBook));

  return {
    blockedTermCount: plain.usableTerms + contextual.usableTerms,
    blockedEventCount: events.count,
    findSpoiler(text: string, inContext = false): MatchHit | null {
      if (!text) return null;
      const normalized = text.normalize('NFC');
      return (
        plain.find(normalized) ??
        (inContext ? contextual.find(normalized) : null) ??
        events.find(normalized, inContext)
      );
    },
  };
}

/** A cue like "convict*" matches any word starting with "convict". */
function cuePattern(cue: string): string {
  const c = cue.trim();
  return c.endsWith('*') ? `${toPattern(c.slice(0, -1))}${WORD_CHAR}*` : toPattern(c);
}

function buildFromPatterns(patterns: string[], caseSensitive: boolean): RegExp | null {
  if (patterns.length === 0) return null;
  const alternation = [...new Set(patterns)].sort((a, b) => b.length - a.length).join('|');
  return new RegExp(`(?<!${WORD_CHAR})(${alternation})${SUFFIX}(?!${WORD_CHAR})`, caseSensitive ? 'gu' : 'giu');
}

/** Word number of each match: the count of words that start before it. */
function wordPositions(re: RegExp, text: string, wordStarts: number[]): number[] {
  const out: number[] = [];
  re.lastIndex = 0;
  for (const m of text.matchAll(re)) {
    let lo = 0, hi = wordStarts.length; // binary search: first word starting after the match
    while (lo < hi) { const mid = (lo + hi) >> 1; if (wordStarts[mid] <= m.index!) lo = mid + 1; else hi = mid; }
    out.push(lo);
  }
  return out;
}

function buildEvents(list: SpoilerEvent[]) {
  const compiled = list
    .map((e) => ({
      e,
      subjects: buildRegex(e.subjects.map(normalizeSpaces).filter(Boolean), true),
      cues: buildFromPatterns(e.cues.filter((c) => c.trim()).map(cuePattern), false),
    }))
    .filter((c) => c.subjects && c.cues);
  // Quick pre-check: most text names no subject at all, so skip the per-event work.
  const anySubject = buildRegex(list.flatMap((e) => e.subjects).map(normalizeSpaces).filter(Boolean), true);

  return {
    count: compiled.length,
    find(text: string, inContext: boolean): MatchHit | null {
      if (!anySubject) return null;
      anySubject.lastIndex = 0;
      if (!anySubject.test(text)) return null;
      const wordStarts = [...text.matchAll(new RegExp(`${WORD_CHAR}+`, 'gu'))].map((m) => m.index!);
      for (const { e, subjects, cues } of compiled) {
        if (e.needsContext && !inContext) continue;
        const s = wordPositions(subjects!, text, wordStarts);
        if (s.length === 0) continue;
        const c = wordPositions(cues!, text, wordStarts);
        if (s.some((i) => c.some((j) => Math.abs(i - j) <= EVENT_WINDOW))) {
          return { term: e.id, matched: `${e.subjects[0]} … ${e.cues[0]}`, introducedIn: e.happensIn };
        }
      }
      return null;
    },
  };
}

/** Compiles a set of terms into (at most) two regexes: case-sensitive and not. */
function buildGroup(terms: Term[], allow: Set<string>) {
  // Lookup from the matched text back to its term. Keys are normalized:
  // exact spelling for case-sensitive variants, lowercase for the rest.
  const exactLookup = new Map<string, Term>();
  const foldedLookup = new Map<string, Term>();
  const exactVariants: string[] = [];
  const foldedVariants: string[] = [];
  let usableTerms = 0;

  for (const term of terms) {
    const cs = isCaseSensitive(term);
    let usable = 0;
    for (const raw of [term.term, ...(term.aliases ?? [])]) {
      const variant = normalizeSpaces(raw);
      if (!variant || allow.has(variant.toLowerCase())) continue; // allowlisted words never match alone
      usable++;
      const [lookup, list, key] = cs
        ? [exactLookup, exactVariants, variant]
        : [foldedLookup, foldedVariants, variant.toLowerCase()];
      // If two terms share a spelling, keep the earlier book (the more conservative label).
      const existing = lookup.get(key);
      if (!existing || term.introducedIn < existing.introducedIn) lookup.set(key, term);
      list.push(variant);
    }
    if (usable > 0) usableTerms++;
  }

  const exactRe = buildRegex(exactVariants, true);
  const foldedRe = buildRegex(foldedVariants, false);

  function firstHit(re: RegExp | null, text: string, lookup: Map<string, Term>, fold: boolean): MatchHit | null {
    if (!re) return null;
    re.lastIndex = 0;
    const m = re.exec(text);
    if (!m) return null;
    const core = normalizeSpaces(m[1]);
    const term = lookup.get(fold ? core.toLowerCase() : core);
    if (!term) return null; // shouldn't happen; defensive
    return { term: term.term, matched: m[0], introducedIn: term.introducedIn };
  }

  return {
    usableTerms,
    find: (text: string) => firstHit(exactRe, text, exactLookup, false) ?? firstHit(foldedRe, text, foldedLookup, true),
  };
}

/**
 * Builds a check for "is this text about the series at all?", e.g. a search
 * query. True if it mentions any keyword, book title (with or without a
 * leading "The"), or term from any book. Always case-insensitive, whole words.
 * Allowlisted words don't count on their own.
 */
export function compileRelevance(series: SeriesData): (text: string) => boolean {
  const allow = new Set(series.allowlist.map((w) => w.toLowerCase()));
  const words = [
    ...(series.keywords ?? []),
    ...series.books.flatMap((b) => [b.title, b.title.replace(/^the\s+/i, '')]),
    // needsContext terms are left out: otherwise "Zane" would vouch for itself.
    ...series.terms.filter((t) => !t.needsContext).flatMap((t) => [t.term, ...(t.aliases ?? [])]),
  ]
    .map(normalizeSpaces)
    .filter((w) => w && !allow.has(w.toLowerCase()));
  const re = buildRegex(words, false);
  // Multi-word names also count when run together, as in subreddit names and hashtags:
  // "r/DungeonCrawlerCarl", "#fourthwing", "r/robinhobb".
  const squash = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const squashed = new Set(words.filter((w) => /\s/.test(w)).map(squash).filter((w) => w.length >= 6));
  return (text: string) => {
    if (!text) return false;
    const normalized = text.normalize('NFC');
    if (re) {
      re.lastIndex = 0;
      if (re.test(normalized)) return true;
    }
    return normalized.toLowerCase().split(/[^\p{L}\p{N}]+/u).some((token) => squashed.has(token));
  };
}

/**
 * Builds a check for "which books of the series does this text name?".
 * Titles match case-insensitively (with or without a leading "The");
 * abbreviations from each book's `aliases` (e.g. "WoR") match case-sensitively,
 * since short all-caps strings are easy to collide with otherwise.
 */
export function compileBookMentions(series: SeriesData): (text: string) => Set<number> {
  const folded = new Map<string, number>();
  const exact = new Map<string, number>();
  for (const b of series.books) {
    for (const t of [b.title, b.title.replace(/^the\s+/i, '')]) folded.set(normalizeSpaces(t).toLowerCase(), b.index);
    for (const a of b.aliases ?? []) exact.set(normalizeSpaces(a), b.index);
  }
  const foldedRe = buildRegex([...folded.keys()], false);
  const exactRe = buildRegex([...exact.keys()], true);
  return (text: string) => {
    const found = new Set<number>();
    if (!text) return found;
    const normalized = text.normalize('NFC');
    for (const [re, lookup, fold] of [[foldedRe, folded, true], [exactRe, exact, false]] as const) {
      if (!re) continue;
      re.lastIndex = 0;
      for (const m of normalized.matchAll(re)) {
        const key = normalizeSpaces(m[1]);
        const index = lookup.get(fold ? key.toLowerCase() : key);
        if (index) found.add(index);
      }
    }
    // "book 7", "books 6 and 7", "book seven", "7th book": on a page about the series these name
    // its books by number (only counted where the series is relevant; see Shield.judge).
    for (const m of normalized.matchAll(BOOK_NUMBER_RE)) {
      for (const tok of m[0].toLowerCase().match(/\d+|[a-z]+/g) ?? []) {
        const n = /^\d+$/.test(tok) ? Number(tok) : (NUMBER_WORDS[tok] ?? ORDINAL_WORDS[tok] ?? 0);
        if (n >= 1 && n <= series.books.length + 5) found.add(n);
      }
    }
    return found;
  };
}

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20 };
const ORDINAL_WORDS: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9,
  tenth: 10, eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15 };
const NUM = `(?:\\d{1,2}|${Object.keys(NUMBER_WORDS).join('|')})`;
const ORD = `(?:\\d{1,2}(?:st|nd|rd|th)|${Object.keys(ORDINAL_WORDS).join('|')})`;
/** "book 7", "books 6 & 7", "books 6-8", "7th book". */
const BOOK_NUMBER_RE = new RegExp(
  `\\bbooks?\\s*#?\\s*${NUM}(?:\\s*(?:,|&|and|or|-|–|to|through)\\s*${NUM})*\\b|\\b${ORD}\\s+book\\b`, 'gi');
