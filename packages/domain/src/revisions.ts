import { type Status, statusOf } from './entities.js';

/**
 * Edits to something published wait beside the live version until they are published.
 *
 * The row itself holds the edited version, so everything an editor uses (search, the
 * audit, validation, partial updates) reads the edit without knowing about it. `live`
 * keeps the fields that differ as readers still see them, and only `publishedOnly`
 * puts them back. Keeping just the differences means a caption edit doesn't store a
 * long extracted text twice.
 */
export interface Revisable {
  status?: Status;
  /** Live values of the fields an edit changed; null where the live version has none. Absent: no edit is waiting. */
  live?: Record<string, unknown>;
}

/** Who wrote a row and when. Never an edit in itself. */
const BOOKKEEPING = new Set(['updatedAt', 'updatedBy', 'createdAt', 'publishedAt', 'status', 'live']);

export const hasEdits = (item: Revisable): boolean => item.live !== undefined;

/** Whether publishing it would change what readers see: it is a draft, or has an edit waiting. */
export const isWaiting = (item: Revisable): boolean => statusOf(item) === 'draft' || hasEdits(item);

/** The item as readers see it. */
export function liveOf<T extends Revisable>(item: T): T {
  if (!item.live) return item;
  const { live, ...edited } = item;
  return Object.fromEntries(Object.entries({ ...edited, ...live }).filter(([, v]) => v !== null && v !== undefined)) as unknown as T;
}

/** The edited version with nothing held back: what it is once published. */
export function withoutLive<T extends Revisable>(item: T): T {
  const { live: _live, ...edited } = item;
  return edited as T;
}

/** `edited`, waiting beside `live`. Just the live version when the edit changes nothing (or was undone by hand). */
export function withLive<T extends Revisable>(edited: T, live: T): T {
  const now = withoutLive(edited) as Record<string, unknown>;
  const before = live as Record<string, unknown>;
  const changed = contentKeys(now, before).filter((k) => canonical(now[k]) !== canonical(before[k]));
  if (!changed.length) return live;
  const kept = [...changed, 'updatedAt', 'updatedBy'].map((k) => [k, before[k] ?? null]);
  return { ...now, live: Object.fromEntries(kept) } as T;
}

/** Each version in existence: the edited one, then the live one when an edit is waiting. */
export const versionsOf = <T extends Revisable>(item: T): T[] => (hasEdits(item) ? [withoutLive(item), liveOf(item)] : [item]);

/**
 * The item without the versions that can no longer stand, e.g. those tied to something deleted.
 * An edit whose live version goes is a draft, since readers have nothing else of it. Undefined: none can stand.
 */
export function keepVersions<T extends Revisable>(item: T, stands: (version: T) => boolean): T | undefined {
  const [edited, live] = versionsOf(item);
  if (!live) return stands(item) ? item : undefined;
  if (stands(live)) return stands(edited!) ? item : live;
  return stands(edited!) ? { ...edited!, status: 'draft' } : undefined;
}

/** Applies a change to both versions, e.g. dropping the citations of a deleted source. */
export const reviseBoth = <T extends Revisable>(item: T, fn: (version: T) => T): T =>
  hasEdits(item) ? withLive(fn(withoutLive(item)), fn(liveOf(item))) : fn(item);

/** One difference between the live and the edited version. Only `live`: removed. Only `edited`: added. */
export interface EditChange {
  /** Dotted path, e.g. `sections.0.points.2.text`, counted in the edited version (in the live one for something removed). */
  field: string;
  live?: unknown;
  edited?: unknown;
}

/** What publishing an item's waiting edit would change, in field order. Empty when nothing is waiting. */
export function compareToLive(item: Revisable): EditChange[] {
  if (!item.live) return [];
  const edited = item as Record<string, unknown>;
  const live = liveOf(item) as Record<string, unknown>;
  return contentKeys(edited, live).flatMap((k) => compare(k, live[k], edited[k]));
}

/** Two texts split around what differs, at word breaks: shared start, live middle, edited middle, shared end. */
export function splitChange(live: string, edited: string): { before: string; live: string; edited: string; after: string } {
  const [a, b] = [live, edited].map((s) => s.split(/(\s+)/)) as [string[], string[]];
  const most = Math.min(a.length, b.length);
  let start = 0;
  while (start < most && a[start] === b[start]) start++;
  let end = 0;
  while (end < most - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return {
    before: a.slice(0, start).join(''),
    live: a.slice(start, a.length - end).join(''),
    edited: b.slice(start, b.length - end).join(''),
    after: a.slice(a.length - end).join(''),
  };
}

const contentKeys = (...versions: object[]) => [...new Set(versions.flatMap(Object.keys))].filter((k) => !BOOKKEEPING.has(k));

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Equal content gives equal text, whatever order the keys were stored in. */
function canonical(v: unknown): string {
  return JSON.stringify(v ?? null, (_, x: unknown) =>
    isObject(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x,
  );
}

function compare(field: string, live: unknown, edited: unknown): EditChange[] {
  if (canonical(live) === canonical(edited)) return [];
  if (isObject(live) && isObject(edited)) return contentKeys(live, edited).flatMap((k) => compare(`${field}.${k}`, live[k], edited[k]));
  if (Array.isArray(live) && Array.isArray(edited) && [...live, ...edited].every(isObject)) return compareLists(field, live, edited);
  return [{ field, live: live ?? undefined, edited: edited ?? undefined }];
}

/**
 * Lists of sections or points. Entries are lined up first (by id, or by being unchanged), so
 * inserting a point shows one addition and not a change to every point after it.
 */
function compareLists(field: string, live: Obj[], edited: Obj[]): EditChange[] {
  const key = (x: Obj) => (typeof x.id === 'string' ? x.id : canonical(x));
  const pairs = aligned(live.map(key), edited.map(key));
  const out: EditChange[] = [];
  let [i, j] = [0, 0];
  for (const [a, b] of [...pairs, [live.length, edited.length] as const]) {
    // Between two lined-up entries, what was there before was reworded, removed or added to.
    while (i < a && j < b && live[i]!.id === edited[j]!.id) out.push(...compare(`${field}.${j}`, live[i++], edited[j++]));
    while (i < a) out.push({ field: `${field}.${i}`, live: live[i++] });
    while (j < b) out.push({ field: `${field}.${j}`, edited: edited[j++] });
    if (a < live.length) out.push(...compare(`${field}.${b}`, live[i++], edited[j++]));
  }
  return out;
}

/** The longest run of entries that keep their order in both lists, as index pairs. */
function aligned(a: string[], b: string[]): (readonly [number, number])[] {
  const best = Array.from({ length: a.length + 1 }, () => Array.from({ length: b.length + 1 }, () => 0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) best[i]![j] = a[i] === b[j] ? best[i + 1]![j + 1]! + 1 : Math.max(best[i + 1]![j]!, best[i]![j + 1]!);
  }
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) pairs.push([i++, j++]);
    else if (best[i + 1]![j]! >= best[i]![j + 1]!) i++;
    else j++;
  }
  return pairs;
}
