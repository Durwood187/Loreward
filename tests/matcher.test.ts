import { describe, it, expect } from 'vitest';
import { compileMatcher, compileRelevance, compileBookMentions } from '../src/core/matcher';
import type { SeriesData } from '../src/core/types';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// A small made-up series so each test is easy to reason about.
const series: SeriesData = {
  id: 'test',
  name: 'Test Series',
  verified: true,
  books: [1, 2, 3, 4, 5].map((index) => ({ index, title: `Book ${index}` })),
  allowlist: ['Storm', 'Light'],
  terms: [
    { term: 'Evi', introducedIn: 4, type: 'character', confidence: 'high' },
    { term: 'Veil', introducedIn: 2, type: 'character', confidence: 'high' },
    { term: 'Raboniel', aliases: ['Lady of Pains'], introducedIn: 5, type: 'character', caseSensitive: false, confidence: 'high' },
    { term: 'Everstorm', introducedIn: 2, type: 'event', confidence: 'high' },
    { term: 'Oathgate', introducedIn: 2, type: 'concept', confidence: 'high' },
    { term: 'Battle of Thaylen Field', aliases: ['Thaylen Field'], introducedIn: 4, type: 'event', confidence: 'high' },
    { term: 'Fused', introducedIn: 4, type: 'concept', caseSensitive: true, confidence: 'high' },
    { term: 'Pattern', introducedIn: 2, type: 'character', confidence: 'high' },
    { term: 'Yelig-nar', aliases: ['Yelignar'], introducedIn: 4, type: 'character', confidence: 'high' },
    { term: 'blade', introducedIn: 3, type: 'concept', confidence: 'low' },
    // Its only alias is an allowlisted word, and the main spelling is too: never matches alone.
    { term: 'Storm', aliases: ['Light'], introducedIn: 3, type: 'concept', confidence: 'low' },
    { term: 'Storm Cellar', introducedIn: 3, type: 'place', confidence: 'low' },
    { term: 'Kadash', introducedIn: 1, type: 'character', confidence: 'high' },
  ],
};

const onBook = (n: number) => compileMatcher(series, n);
const termIn = (n: number, text: string) => onBook(n).findSpoiler(text)?.term ?? null;

describe('which books are blocked', () => {
  it('blocks a term from a later book', () => {
    expect(termIn(3, 'I love Evi so much')).toBe('Evi');
  });
  it('does not block a term from the current book (reader is on it)', () => {
    expect(termIn(4, 'I love Evi so much')).toBeNull();
  });
  it('does not block a term from an earlier book', () => {
    expect(termIn(5, 'I love Evi so much')).toBeNull();
  });
  it('never blocks book-1 terms', () => {
    expect(termIn(1, 'Kadash is here')).toBeNull();
  });
  it('blocks nothing for a reader on the last book', () => {
    expect(onBook(5).blockedTermCount).toBe(0);
  });
  it('counts blocked terms (allowlist-only terms do not count)', () => {
    // Book 1 reader: everything except Kadash, minus the all-allowlisted "Storm" term.
    expect(onBook(1).blockedTermCount).toBe(series.terms.length - 2);
  });
  it('reports the book the term comes from', () => {
    expect(onBook(1).findSpoiler('Raboniel!')).toMatchObject({ term: 'Raboniel', introducedIn: 5 });
  });
});

describe('whole-word matching', () => {
  it.each([
    ['Evil is afoot', null],
    ['Devi went home', null],
    ['Evian water', null],
    ['Evi2 username', null],
    ['my_Evi_tag', null],
    ['Ëvi with an accent before', null],
    ['Shardblade', null], // "blade" inside a longer word
  ])('does not match inside other words: %s', (text, expected) => {
    expect(termIn(1, text)).toBe(expected);
  });

  it.each([
    ['Evi.', 'Evi'],
    ['(Evi)', 'Evi'],
    ['"Evi"', 'Evi'],
    ['Evi-like behaviour', 'Evi'],
    ['—Evi—', 'Evi'],
    ['the blade broke', 'blade'],
  ])('matches next to punctuation: %s', (text, expected) => {
    expect(termIn(1, text)).toBe(expected);
  });
});

describe('aliases', () => {
  it('matches an alias and reports the main term', () => {
    expect(termIn(1, 'the Lady of Pains returns')).toBe('Raboniel');
  });
  it('matches hyphenated names and their hyphen-less alias', () => {
    expect(termIn(1, 'Yelig-nar shows up')).toBe('Yelig-nar');
    expect(termIn(1, 'Yelignar shows up')).toBe('Yelig-nar');
  });
  it('prefers the longest phrase', () => {
    expect(onBook(1).findSpoiler('the Battle of Thaylen Field was wild')?.matched).toBe('Battle of Thaylen Field');
  });
  it('lets multi-word terms span line breaks and extra spaces', () => {
    expect(termIn(1, 'Thaylen\n  Field')).toBe('Battle of Thaylen Field');
  });
});

describe('possessives and plurals', () => {
  it.each([
    ["Raboniel's plan", 'Raboniel'],
    ['Raboniel’s plan', 'Raboniel'], // curly apostrophe, common on phones and Reddit
    ["the Fused' spears", 'Fused'],
    ['the Everstorms came', 'Everstorm'],
    ['two Oathgates', 'Oathgate'],
    ["Lady of Pains's lab", 'Raboniel'],
  ])('%s', (text, expected) => {
    expect(termIn(1, text)).toBe(expected);
  });
});

describe('case sensitivity', () => {
  it('characters are case-sensitive by default', () => {
    expect(termIn(1, 'a bridal veil')).toBeNull();
    expect(termIn(1, 'Veil is Shallan')).toBe('Veil');
  });
  it('events and concepts are case-insensitive by default', () => {
    expect(termIn(1, 'the EVERSTORM is coming')).toBe('Everstorm');
    expect(termIn(1, 'everstorm lol')).toBe('Everstorm');
  });
  it('a term can opt out of case sensitivity', () => {
    expect(termIn(1, 'raboniel did nothing wrong')).toBe('Raboniel');
  });
  it('a concept can opt in to case sensitivity', () => {
    expect(termIn(1, 'fused glass beads')).toBeNull();
    expect(termIn(1, 'the Fused attack')).toBe('Fused');
  });
});

describe('allowlist', () => {
  it('never matches an allowlisted word on its own, even if listed as a term or alias', () => {
    expect(termIn(1, 'Storm and Light')).toBeNull();
    expect(termIn(1, 'storm')).toBeNull();
  });
  it('still matches a multi-word term that contains an allowlisted word', () => {
    expect(termIn(1, 'hide in the Storm Cellar')).toBe('Storm Cellar');
  });
});

describe('known false positives (documented, not bugs)', () => {
  // These show the limits of word matching. Tests pin current behavior so
  // any change is deliberate.
  it('a case-sensitive everyday word still matches at the start of a sentence', () => {
    expect(termIn(1, 'Pattern recognition is hard')).toBe('Pattern');
  });
  it('lowercase everyday use does not match', () => {
    expect(termIn(1, 'a nice pattern on the rug')).toBeNull();
  });
});

describe('robustness', () => {
  it('handles empty text', () => {
    expect(onBook(1).findSpoiler('')).toBeNull();
  });
  it('can be called repeatedly (no leftover regex state)', () => {
    const m = onBook(1);
    expect(m.findSpoiler('Evi')?.term).toBe('Evi');
    expect(m.findSpoiler('Evi')?.term).toBe('Evi');
    expect(m.findSpoiler('nothing here')).toBeNull();
  });
  it('treats regex characters in terms literally', () => {
    const odd: SeriesData = { ...series, allowlist: [], terms: [{ term: 'Mr. T', introducedIn: 2, type: 'character', confidence: 'low' }] };
    const m = compileMatcher(odd, 1);
    expect(m.findSpoiler('Mr. T is great')?.term).toBe('Mr. T');
    expect(m.findSpoiler('Mrx T is great')).toBeNull();
  });
  it('uses the earlier book when two terms share a spelling', () => {
    const dup: SeriesData = {
      ...series,
      allowlist: [],
      terms: [
        { term: 'Twin', introducedIn: 4, type: 'concept', confidence: 'low' },
        { term: 'Other', aliases: ['twin'], introducedIn: 2, type: 'concept', confidence: 'low' },
      ],
    };
    expect(compileMatcher(dup, 1).findSpoiler('twin')?.introducedIn).toBe(2);
  });
});

describe('everyday-word terms in the real series data', () => {
  // Guards the review decisions for Sibling, Diagram, Testament, Lift, and dropping Pattern.
  const real: SeriesData = JSON.parse(readFileSync(join(__dirname, '..', 'data', 'series', 'stormlight.json'), 'utf8'));
  const m = compileMatcher(real, 1);
  it.each([
    'my sibling and I', 'My Sibling is visiting', 'a sibling rivalry',
    'draw a diagram', 'This Diagram shows the flow',
    'a testament to her skill', 'a nice pattern', 'Pattern matching in Rust', 'give me a lift',
  ])('ignores everyday use: %s', (text) => {
    expect(m.findSpoiler(text)).toBeNull();
  });
  it('Pattern is context-only: blurred on Stormlight pages, not in ordinary text', () => {
    expect(m.findSpoiler('Pattern matching in Rust', false)).toBeNull();
    expect(m.findSpoiler('Shallan and Pattern', true)?.term).toBe('Pattern');
  });
  it.each([
    ['what does the Sibling want', 'the Sibling'],
    ['The Sibling withdrew', 'the Sibling'],
    ["the Diagram's plan", 'the Diagram'],
  ])('matches the capitalized name: %s', (text, term) => {
    expect(m.findSpoiler(text)?.term).toBe(term);
  });
  it.each([
    ['I love Lift', 'Lift'],
    ['he drew Testament', 'Testament'],
  ])('context-only names blur on Stormlight pages, not in ordinary text: %s', (text, term) => {
    expect(m.findSpoiler(text, false)).toBeNull(); // e.g. "Lift up thine eyes", "the Old Testament"
    expect(m.findSpoiler(text, true)?.term).toBe(term);
  });
});

describe('compileRelevance (is a search about the series?)', () => {
  const s: SeriesData = { ...series, keywords: ['Kaladin', 'Stormlight Archive'] };
  const about = compileRelevance(s);
  it.each([
    'what happens to kaladin in wind and truth',
    'KALADIN fourth ideal',
    'stormlight archive book order',
    'book 3 title ending',    // a book title ("Book 3")
    'who is raboniel',        // a term, any book, any case
    'evi dalinar wife',       // terms count even from early books
  ])('related: %s', (q) => expect(about(q)).toBe(true));
  it.each([
    'how tall is the eiffel tower',
    'storm forecast indianapolis', // allowlisted word alone doesn't count
    'kaladinx',                    // whole words only
  ])('unrelated: %s', (q) => expect(about(q)).toBe(false));
});

describe('compileBookMentions (which books does this text name?)', () => {
  const s: SeriesData = {
    ...series,
    books: [
      { index: 1, title: 'The Way of Kings', aliases: ['WoK'] },
      { index: 2, title: 'Words of Radiance', aliases: ['WoR'] },
      { index: 3, title: 'Oathbringer' },
    ],
  };
  const books = compileBookMentions(s);
  const named = (t: string) => [...books(t)].sort();
  it('finds full titles in any case, with or without "The"', () => {
    expect(named('I loved the way of kings')).toEqual([1]);
    expect(named('WORDS OF RADIANCE chapter 86')).toEqual([2]);
  });
  it('finds every book named, not just the first', () => {
    expect(named('Way of Kings vs Oathbringer vs WoR')).toEqual([1, 2, 3]);
  });
  it('matches abbreviations case-sensitively and as whole words', () => {
    expect(named('WoR spoilers')).toEqual([2]);
    expect(named('wor spoilers, WoRx, WoK2')).toEqual([]);
  });
  it('handles possessives', () => {
    expect(named("Oathbringer's ending")).toEqual([3]);
  });
});

describe('needsContext terms (common names elsewhere)', () => {
  const s: SeriesData = {
    ...series,
    allowlist: [],
    keywords: ['Mistborn'],
    terms: [
      { term: 'Zane', introducedIn: 2, type: 'character', needsContext: true, confidence: 'high' },
      { term: 'Elend', introducedIn: 1, type: 'character', confidence: 'high' },
      { term: 'Raboniel', introducedIn: 3, type: 'character', confidence: 'high' },
    ],
  };
  const m = compileMatcher(s, 1);
  const about = compileRelevance(s);
  it('does not match without context', () => {
    expect(m.findSpoiler('Zane Lowe has a new show')).toBeNull();
    expect(m.findSpoiler('Zane Lowe has a new show', false)).toBeNull();
  });
  it('matches when the caller says the page is about the series', () => {
    expect(m.findSpoiler('Zane is my favorite villain', true)?.term).toBe('Zane');
  });
  it('ordinary terms still match without context', () => {
    expect(m.findSpoiler('Raboniel')?.term).toBe('Raboniel');
  });
  it('a context-only term does not make text "about the series" by itself', () => {
    expect(about('Zane is great')).toBe(false);
    expect(about('Zane and Elend')).toBe(true); // another series name provides the context
  });
  it('counts context-only terms as blocked terms', () => {
    expect(m.blockedTermCount).toBe(2);
  });
});

describe('compileRelevance: run-together names (subreddits, hashtags)', () => {
  const s: SeriesData = { ...series, keywords: ['Dungeon Crawler Carl', 'Robin Hobb'], books: [{ index: 1, title: 'Fourth Wing' }] };
  const about = compileRelevance(s);
  it.each(['r DungeonCrawlerCarl comments', 'r dungeoncrawlercarl', '#fourthwing', 'r robinhobb'])('related: %s', (t) => {
    expect(about(t)).toBe(true);
  });
  it('still needs the whole squashed name', () => {
    expect(about('dungeoncrawler')).toBe(false);
  });
});

describe('events (subject + cue close together)', () => {
  const withEvents: SeriesData = {
    ...series,
    events: [
      { id: 'Kadash is convicted', subjects: ['Kadash'], cues: ['convict*', 'sentenced'], happensIn: 3, confidence: 'high' },
      { id: 'Lirin dies', subjects: ['Lirin', 'Lord Lirin'], cues: ['dies', 'died', 'death'], happensIn: 5, confidence: 'high' },
      { id: 'Carl wins', subjects: ['Carl'], cues: ['wins'], happensIn: 4, needsContext: true, confidence: 'high' },
    ],
  };
  const ev = (book: number, text: string, ctx = false) => compileMatcher(withEvents, book).findSpoiler(text, ctx)?.term ?? null;

  it('fires when a subject and a cue are close', () => {
    expect(ev(1, 'Did Kadash get convicted in the end?')).toBe('Kadash is convicted');
  });
  it('matches cue word forms through the trailing *', () => {
    expect(ev(1, "Kadash's conviction was brutal")).toBe('Kadash is convicted');
  });
  it('needs both: a subject alone or a cue alone is safe', () => {
    expect(ev(1, 'Kadash is my favourite')).toBeNull();
    expect(ev(1, 'he was convicted of fraud')).toBeNull();
  });
  it('ignores pairs more than 20 words apart', () => {
    const filler = Array(25).fill('word').join(' ');
    expect(ev(1, `Kadash ${filler} convicted`)).toBeNull();
    expect(ev(1, `Kadash ${Array(15).fill('word').join(' ')} convicted`)).toBe('Kadash is convicted');
  });
  it('blocks events in the CURRENT book too, but not earlier ones', () => {
    expect(ev(3, 'Kadash was convicted')).toBe('Kadash is convicted');
    expect(ev(4, 'Kadash was convicted')).toBeNull();
  });
  it('subjects are case-sensitive, cues are not', () => {
    expect(ev(1, 'the lirin died down')).toBeNull();
    expect(ev(1, 'Lirin DIED')).toBe('Lirin dies');
  });
  it('cues match whole words only', () => {
    expect(ev(1, 'Lirin studies hard')).toBeNull();
  });
  it('needsContext events only count on pages about the series', () => {
    expect(ev(1, 'Carl wins the lottery')).toBeNull();
    expect(ev(1, 'Carl wins the lottery', true)).toBe('Carl wins');
  });
  it('counts blocked events', () => {
    expect(compileMatcher(withEvents, 1).blockedEventCount).toBe(3);
    expect(compileMatcher(withEvents, 5).blockedEventCount).toBe(1);
    expect(compileMatcher(series, 1).blockedEventCount).toBe(0);
  });
  it('terms still win when both match', () => {
    expect(ev(1, 'Raboniel died near Kadash, convicted')).toBe('Raboniel');
  });
});

describe('book mentions by number', () => {
  const s = { id: 'x', name: 'X', shortName: 'X', verified: true, allowlist: [], keywords: [], terms: [],
    books: [1, 2, 3, 4, 5, 6, 7].map((index) => ({ index, title: `Title ${index}` })) } as unknown as import('../src/core/types').SeriesData;
  const named = (t: string) => [...compileBookMentions(s)(t)].sort((a, b) => a - b);
  it('reads "book 7", "book seven", "7th book", "seventh book"', () => {
    expect(named('A lot gets cleared up in book 7 early')).toEqual([7]);
    expect(named('wait until book seven')).toEqual([7]);
    expect(named('the 7th book is wild')).toEqual([7]);
    expect(named('by the seventh book')).toEqual([7]);
  });
  it('reads lists and ranges', () => {
    expect(named('books 5 and 6')).toEqual([5, 6]);
    expect(named('Books 2-4 drag')).toEqual([2, 4]); // ends of a range are enough to judge
  });
  it('ignores unrelated numbers', () => {
    expect(named('I read 7 books this year')).toEqual([]);
    expect(named('booked 7 rooms')).toEqual([]);
  });
});
