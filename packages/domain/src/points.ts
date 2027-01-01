import { contentTypes } from './content-traits.js';
import { type Attachment, type ContentSnapshot, type Point, type Reference, type Topic } from './entities.js';
import { itemsOf } from './entity-defs.js';

/**
 * Checking points against their sources: which text on the record backs each one, and what in
 * the point that text does not show. Everything here reads what is already saved (a source's
 * excerpt, a viral claim's verdict, the text of an archived document), so it can go through the
 * whole record. It finds where to look; whether a point is true is for whoever reads both.
 */

/** Wording that can stop being true without anyone editing it. A point like this should carry an `asOf`. */
export const canGoStale = (text: string): boolean =>
  /\b(as of|pending|awaiting|yet to|still to come|upcoming|scheduled|currently|ongoing|so far|to date)\b/i.test(text);

/** Whole days from a YYYY-MM-DD day to a moment. */
export const daysSince = (day: string, now: Date): number => Math.floor((now.getTime() - Date.parse(day)) / 86_400_000);

/**
 * Names a point within its topic. Points have no ids, and a position moves when another is added,
 * so this is made from the words: a reworded point gets a new key, and an old key stops matching.
 */
export function pointKey(text: string): string {
  let hash = 0x811c9dc5;
  for (const char of text) hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193) >>> 0;
  return `pt_${hash.toString(16).padStart(8, '0')}`;
}

/** Saved text behind one reference. */
export interface SourceText {
  /** The attachment it was read from; absent for the reference's own excerpt and verdict. */
  attachmentId?: string;
  text: string;
}

export interface PointCheck {
  topic: Topic;
  section: string;
  point: Point;
  key: string;
  /** The references it cites, each with the text saved for it. */
  sources: { reference: Reference; texts: SourceText[] }[];
  /** Figures and quotations in the point that none of that text contains. */
  notInSource: string[];
  flags: PointFlag[];
}

/** What can be wrong with a point, as far as the record shows. A new check is a row here. */
const FLAGS = {
  /** Cites nothing. A thesis argues from other entries, so it may. */
  NO_SOURCE: ({ topic, sources }) => topic.kind !== 'thesis' && sources.length === 0,
  /** Cites sources, but no text from any of them is saved. */
  NO_SOURCE_TEXT: ({ sources }) => sources.length > 0 && sources.every((s) => s.texts.length === 0),
  NOT_IN_SOURCE: ({ notInSource }) => notInSource.length > 0,
  NO_DATE: ({ point }) => !point.asOf && canGoStale(point.text),
} satisfies Record<string, (check: Omit<PointCheck, 'flags'>) => boolean>;

export type PointFlag = keyof typeof FLAGS;
export const POINT_FLAGS = Object.keys(FLAGS) as PointFlag[];

/** Every point on the record, in topic and reading order, with what backs it. Edits waiting are read as edited. */
export function checkPoints(snapshot: ContentSnapshot, inScope: (topic: Topic) => boolean = () => true): PointCheck[] {
  const references = new Map(snapshot.references.map((r) => [r.id, r]));
  const evidence = evidenceTexts(snapshot);
  const textsOf = (r: Reference): SourceText[] => [
    ...[r.excerpt, r.verdict].flatMap((text) => (text ? [{ text }] : [])),
    ...(evidence.get(r.id) ?? []),
  ];
  const contentsOf = new Map<string, Contents>();
  const contents = (r: Reference) => {
    const known = contentsOf.get(r.id);
    if (known) return known;
    const read = contentsOfText(textsOf(r).map((t) => t.text).join('\n'));
    contentsOf.set(r.id, read);
    return read;
  };
  return snapshot.topics.filter(inScope).flatMap((topic) =>
    topic.sections.flatMap((section) =>
      section.points.map((point) => {
        const cited = point.refIds.flatMap((id) => references.get(id) ?? []);
        const sources = cited.map((reference) => ({ reference, texts: textsOf(reference) }));
        const read = sources.some((s) => s.texts.length) ? cited.map(contents) : undefined;
        const check = { topic, section: section.label, point, key: pointKey(point.text), sources, notInSource: read ? missingFrom(point.text, read) : [] };
        return { ...check, flags: POINT_FLAGS.filter((flag) => FLAGS[flag](check)) };
      }),
    ),
  );
}

/** Text read out of files, by the reference each file is evidence for. */
function evidenceTexts(snapshot: ContentSnapshot): Map<string, SourceText[]> {
  const byReference = new Map<string, SourceText[]>();
  for (const { def, traits } of contentTypes()) {
    for (const item of traits.supports ? (itemsOf(snapshot, def) as Attachment[]) : []) {
      const texts = traits.texts(item).flatMap((t) => (t.verbatim && t.value ? [{ attachmentId: item.id, text: t.value }] : []));
      for (const id of traits.supports!(item)) byReference.set(id, [...(byReference.get(id) ?? []), ...texts]);
    }
  }
  return byReference;
}

const SMALL = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

/** Text with the differences that don't matter taken out: case, spacing, quote and dash styles. */
const plain = (s: string) =>
  s.replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"').replace(/[‐‑–—]/g, '-').replace(/\s+/g, ' ').trim().toLowerCase();

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
/** Dates and years are left out: an excerpt rarely repeats the date of the story it comes from. */
const DATES = new RegExp(`\\b${MONTH} \\d{1,2}(?:-\\d{1,2})?\\b(?:, \\d{4})?|\\b\\d{4}-\\d{2}-\\d{2}\\b|(?<![$\\d.,])\\b(?:19|20)\\d{2}s?\\b(?![,.]?\\d|%)|'\\d0s\\b`, 'g');
/** A figure with its scale, not the number in a name such as NSPM-7 or F-35. */
const FIGURE = /(?<![\w.]|[a-z]-)\$?(\d+(?:,\d{3})*(?:\.\d+)?)(%|(?: |-)?(?:thousand|million|billion|trillion|mn|bn|tn|[kmbt])\b)?/g;
const SCALE: Record<string, number> = { k: 1e3, t: 1e12, m: 1e6, b: 1e9, thousand: 1e3, million: 1e6, billion: 1e9, trillion: 1e12, mn: 1e6, bn: 1e9, tn: 1e12 };

/** Every figure in a text, as written, bare, and multiplied out: "$1.5 billion" is 1.5 and 1500000000. */
const figuresIn = (text: string) =>
  [...text.matchAll(FIGURE)].map(([written, digits, unit]) => {
    const bare = Number(digits!.replace(/,/g, ''));
    return { written, bare, scaled: Number((bare * (SCALE[unit?.replace(/^[ -]/, '') ?? ''] ?? 1)).toPrecision(12)) };
  });

/** Takes quote marks off and leaves apostrophes, so a quotation inside another reads the same either way round. */
const unquoted = (s: string) => s.replace(/"|(?<!\w)'|'(?!\w)/g, '');
const DOUBLE_QUOTED = /"([^"]+)"/g;
/** 'Like this', past the apostrophes in it. Not a plural's (workers') nor a decade's ('90s). */
const SINGLE_QUOTED = /(?<![\w'])'(?!\s|\d0s)((?:[^']|(?<=\w)'(?=\w))+)'(?!\w)/g;

interface Contents {
  text: string;
  /** Bare and scaled: a source may put the scale elsewhere ("30 to 50 million"). */
  figures: Set<number>;
}

function contentsOfText(text: string): Contents {
  const clean = plain(text);
  const digits = clean.replace(/\b[a-z]+\b/g, (word) => (SMALL.includes(word) ? String(SMALL.indexOf(word)) : word));
  return { text: unquoted(clean), figures: new Set(figuresIn(digits).flatMap((f) => [f.bare, f.scaled])) };
}

/** Figures and quotations in a point that no source text has. */
function missingFrom(point: string, sources: readonly Contents[]): string[] {
  const claim = plain(point.replace(/\]\(https?:\/\/[^\s)]+\)|https?:\/\/\S+|\[\[[^\]]+\]\]/g, ' '));
  const quotes = [...claim.matchAll(DOUBLE_QUOTED), ...claim.replace(DOUBLE_QUOTED, ' ').matchAll(SINGLE_QUOTED)]
    // A quotation may be cut or adjusted: "the … order [was] signed". Each unbroken run has to appear.
    .filter(([, quote]) => quote!.split(/\.{3}|…|\[[^\]]*\]/).some((run) => {
      const words = unquoted(run).trim().replace(/[.,;:!?]+$/, '');
      return words.includes(' ') && !sources.some((s) => s.text.includes(words));
    }))
    .map(([whole]) => whole);
  const figures = figuresIn(claim.replace(DATES, ' ')).filter((f) => !sources.some((s) => s.figures.has(f.scaled))).map((f) => f.written);
  return [...new Set([...quotes, ...figures])];
}

/** The parts of a long text that share most with a claim, in reading order. A short text comes back whole. */
export function passagesFor(claim: string, text: string, { most = 2, size = 600 } = {}): string[] {
  if (text.length <= size) return [text];
  const terms = [...new Set(plain(claim).match(/\d[\d,.]*\d|\d|[a-z']{4,}/g) ?? [])];
  const chunks = text.match(new RegExp(`\\S[\\s\\S]{0,${size - 1}}(?=\\s|$)|\\S{${size}}`, 'g')) ?? [];
  return chunks
    .map((chunk, at) => {
      const words = plain(chunk);
      // A shared figure says more than a shared word.
      return { at, chunk, score: terms.reduce((sum, t) => sum + (words.includes(t) ? (/\d/.test(t) ? 3 : 1) : 0), 0) };
    })
    .filter((c) => c.score > 1)
    .sort((a, b) => b.score - a.score || a.at - b.at)
    .slice(0, most)
    .sort((a, b) => a.at - b.at)
    .map((c) => c.chunk.trim());
}
