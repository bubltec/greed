import { type ContentSnapshot, type Status, statusOf } from './entities.js';
import { PAGE_IDS, workingPage, publicPage } from './pages.js';
import { type ItemType, itemEntries } from './publishing.js';

/** What a text search looks through. */
export const TEXT_TYPES = ['topic', 'reference', 'perspective', 'relation', 'attachment', 'outlet', 'page'] as const;
export type TextType = (typeof TEXT_TYPES)[number];

export interface TextField {
  type: TextType;
  id: string;
  /** The topic it belongs to; an outlet or page stands for itself (`outlet:npr-org`, `page:about`). */
  topicId: string;
  status: Status;
  /** Dotted path, the same form the audit uses, e.g. `sections.0.points.2.text`. */
  field: string;
  value: string;
}

export interface TextMatch extends TextField {
  /** How many times the field matches. */
  count: number;
  /** The first match with a little text either side. */
  snippet: string;
}

/** Every piece of prose on the record, one entry per field. */
export function* textFields(snapshot: ContentSnapshot): Generator<TextField> {
  const fields = function* (base: Omit<TextField, 'field' | 'value'>, values: [string, string | undefined][]): Generator<TextField> {
    for (const [field, value] of values) if (value) yield { ...base, field, value };
  };
  for (const t of snapshot.topics) {
    yield* fields({ type: 'topic', id: t.id, topicId: t.id, status: statusOf(t) }, [
      ['title', t.title],
      ['summary', t.summary],
      ...t.sections.flatMap((s, i): [string, string][] => [
        [`sections.${i}.label`, s.label],
        ...s.points.map((p, j): [string, string] => [`sections.${i}.points.${j}.text`, p.text]),
      ]),
      ['disputed', t.disputed],
      ['notes', t.notes],
      ...t.tags.map((tag, i): [string, string] => [`tags.${i}`, tag]),
    ]);
  }
  for (const r of snapshot.references) {
    yield* fields({ type: 'reference', id: r.id, topicId: r.topicId, status: statusOf(r) }, [
      ['label', r.label], ['url', r.url], ['excerpt', r.excerpt], ['note', r.note], ['verdict', r.verdict],
    ]);
  }
  for (const p of snapshot.perspectives) {
    yield* fields({ type: 'perspective', id: p.id, topicId: p.topicId, status: statusOf(p) }, [['holder', p.holder], ['body', p.body]]);
  }
  for (const r of snapshot.relations) {
    yield* fields({ type: 'relation', id: r.id, topicId: r.fromId, status: statusOf(r) }, [['note', r.note]]);
  }
  for (const a of snapshot.attachments ?? []) {
    yield* fields({ type: 'attachment', id: a.id, topicId: a.topicId, status: statusOf(a) }, [
      ['caption', a.caption], ['altText', a.altText], ['sourceUrl', a.sourceUrl], ['extractedText', a.extractedText],
    ]);
  }
  for (const o of snapshot.outlets ?? []) {
    yield* fields({ type: 'outlet', id: o.id, topicId: `outlet:${o.id}`, status: statusOf(o) }, [['name', o.name], ['domain', o.domain], ['note', o.note]]);
  }
  for (const id of PAGE_IDS) {
    // A page never edited still shows its default copy, so search what readers see as well as the working copy.
    const page = snapshot.pages?.find((p) => p.id === id);
    const live = publicPage(id, page);
    const working = workingPage(id, page);
    const base = { type: 'page' as const, id, topicId: `page:${id}` };
    yield* fields({ ...base, status: 'published' }, [['published.title', live.title], ['published.body', live.body]]);
    yield* fields({ ...base, status: 'draft' }, [
      ['draft.title', working.title === live.title ? undefined : working.title],
      ['draft.body', working.body === live.body ? undefined : working.body],
    ]);
  }
}

const LOOKALIKES: [RegExp, string][] = [
  [/['‘’ʼ]/u, "['‘’ʼ]"],
  [/["“”]/u, '["“”]'],
  [/[-‐‑–—]/u, '[-‐‑–—]'],
];

/** One search term as a pattern: any case, any run of whitespace, straight or curly quotes, any dash. */
function pattern(term: string): RegExp {
  const source = [...term.trim().replace(/\s+/g, ' ')]
    .map((c) => (c === ' ' ? '\\s+' : (LOOKALIKES.find(([is]) => is.test(c))?.[1] ?? c.replace(/[\\^$.*+?()[\]{}|/]/, '\\$&'))))
    .join('');
  return new RegExp(source, 'giu');
}

export interface TextSearch {
  query: string;
  /** `phrase` (default): the words together, in order. `words`: every word somewhere in the same field. */
  match?: 'phrase' | 'words';
  types?: readonly TextType[];
  status?: Status;
}

/** Fields whose text matches, in record order. An empty query matches nothing. */
export function searchText(snapshot: ContentSnapshot, { query, match = 'phrase', types, status }: TextSearch): TextMatch[] {
  if (!query.trim()) return [];
  const patterns = (match === 'words' ? query.trim().split(/\s+/) : [query]).map(pattern);
  const found: TextMatch[] = [];
  for (const f of textFields(snapshot)) {
    if ((types && !types.includes(f.type)) || (status && f.status !== status)) continue;
    const hits = patterns.map((p) => [...f.value.matchAll(p)]);
    if (hits.some((h) => h.length === 0)) continue;
    const first = hits[0]![0]!;
    found.push({ ...f, count: Math.max(...hits.map((h) => h.length)), snippet: around(f.value, first.index, first[0].length) });
  }
  return found;
}

const CONTEXT = 60;

function around(value: string, at: number, length: number): string {
  const from = Math.max(at - CONTEXT, 0);
  const to = Math.min(at + length + CONTEXT, value.length);
  return `${from > 0 ? '…' : ''}${value.slice(from, to).replace(/\s+/g, ' ').trim()}${to < value.length ? '…' : ''}`;
}

export type ChangeKind = 'created' | 'published' | 'updated';

export interface ChangeEntry {
  type: ItemType | 'page';
  id: string;
  topicId: string;
  topicTitle: string;
  label: string;
  status: Status;
  /** `created` and `published` when those happened in the window; otherwise `updated`. */
  changes: ChangeKind[];
  updatedAt: string;
  updatedBy?: string;
}

/**
 * Everything whose last write is at or after `since` (an ISO time), newest first. Rows keep
 * only their latest edit, so this says what differs, not every step; deletions leave no row.
 */
export function changesSince(snapshot: ContentSnapshot, since: string): ChangeEntry[] {
  const kinds = (created: string | undefined, published: string | undefined): ChangeKind[] => {
    const out: ChangeKind[] = [];
    if (created && created >= since) out.push('created');
    if (published && published >= since) out.push('published');
    return out.length ? out : ['updated'];
  };
  const entries: ChangeEntry[] = itemEntries(snapshot)
    .filter(({ item }) => item.updatedAt >= since)
    .map(({ item, entry }) => ({
      type: entry.type,
      id: entry.id,
      topicId: entry.topicId,
      topicTitle: entry.topicTitle,
      label: entry.label,
      status: statusOf(item),
      changes: kinds(item.createdAt, statusOf(item) === 'published' ? item.publishedAt : undefined),
      updatedAt: entry.updatedAt,
      updatedBy: entry.updatedBy,
    }));
  for (const p of snapshot.pages ?? []) {
    const published = p.published?.publishedAt;
    const updatedAt = published && published > p.draft.updatedAt ? published : p.draft.updatedAt;
    if (updatedAt < since) continue;
    entries.push({
      type: 'page', id: p.id, topicId: `page:${p.id}`, topicTitle: p.draft.title, label: p.draft.title,
      status: p.published ? 'published' : 'draft', changes: kinds(undefined, published), updatedAt, updatedBy: p.draft.updatedBy,
    });
  }
  return entries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
}
