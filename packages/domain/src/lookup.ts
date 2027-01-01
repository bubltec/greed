import { type ContentSnapshot, type Status, statusOf } from './entities.js';
import { contentTypes, homeOf } from './content-traits.js';
import { type EntityName, itemsOf } from './entity-defs.js';
import { type ItemEntry, itemEntries } from './publishing.js';

export interface TextField {
  type: EntityName;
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
  for (const { def, traits } of contentTypes()) {
    const rows =
      traits.searchable?.(snapshot).map((row) => ({ ...row, topicId: `${def.name}:${row.id}` })) ??
      itemsOf(snapshot, def).map((item) => ({ id: item.id, topicId: homeOf(def.name, item), status: statusOf(item), texts: traits.texts(item) }));
    for (const { id, topicId, status, texts } of rows) {
      for (const { field, value } of texts) if (value) yield { type: def.name, id, topicId, status, field, value };
    }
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
  types?: readonly EntityName[];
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

export interface ChangeEntry extends ItemEntry {
  status: Status;
  /** `created` and `published` when those happened in the window; otherwise `updated`. */
  changes: ChangeKind[];
}

/**
 * Everything whose last write is at or after `since` (an ISO time), newest first. Rows keep
 * only their latest edit, so this says what differs, not every step; deletions leave no row.
 */
export function changesSince(snapshot: ContentSnapshot, since: string): ChangeEntry[] {
  return itemEntries(snapshot)
    .filter(({ history }) => history.updatedAt >= since)
    .map(({ history, entry }) => {
      const changes: ChangeKind[] = [];
      if (history.createdAt && history.createdAt >= since) changes.push('created');
      if (history.publishedAt && history.publishedAt >= since) changes.push('published');
      return { ...entry, status: history.status, changes: changes.length ? changes : (['updated'] satisfies ChangeKind[]) };
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
}
