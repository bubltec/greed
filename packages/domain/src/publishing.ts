import { contentTypes, headingOf, type History, historyOf, homeOf, publicAuthor } from './content-traits.js';
import { type ContentSnapshot, statusOf } from './entities.js';
import { type AnyEntity, ENTITY_DEFS, type EntityName, type ItemType, itemsOf } from './entity-defs.js';
import { hasEdits, isWaiting, liveOf } from './revisions.js';

const published = (x: { status?: 'draft' | 'published' }) => statusOf(x) === 'published';

const anon = <T extends { updatedBy?: string }>(x: T): T =>
  x.updatedBy?.includes('@') ? { ...x, updatedBy: publicAuthor(x.updatedBy) } : x;

/**
 * What the public sees: published rows only, without the edits waiting on them. An item also needs every topic it
 * belongs to, and any reference it is evidence for, to be public. Citations of draft
 * references are dropped so a published point never shows a footnote to something hidden.
 */
export function publishedOnly(snapshot: ContentSnapshot): ContentSnapshot {
  const live = new Set(snapshot.topics.filter(published).map((t) => t.id));
  const references = new Set(snapshot.references.filter((r) => published(r) && live.has(r.topicId)).map((r) => r.id));
  const keep = (ids: string[]) => ids.filter((id) => references.has(id));
  const out: Record<string, unknown[]> = {};
  for (const { def, traits } of contentTypes()) {
    const publicCopy = traits.publicCopy ?? ((item) => (published(item) ? liveOf(item) : undefined));
    out[def.collection] = itemsOf(snapshot, def).flatMap((item) => {
      const copy = publicCopy(item);
      if (!copy) return [];
      const ready = traits.topics(copy).every((id) => live.has(id)) && (traits.supports?.(copy) ?? []).every((id) => references.has(id));
      if (!ready) return [];
      return [anon(traits.mapCitations ? traits.mapCitations(copy, keep) : copy)];
    });
  }
  return out as unknown as ContentSnapshot;
}

/** The line an editor's list shows for an item. */
export interface ItemEntry {
  type: EntityName;
  id: string;
  topicId: string;
  topicTitle: string;
  label: string;
  updatedAt: string;
  updatedBy?: string;
}

export interface DraftEntry extends ItemEntry {
  type: ItemType;
  /** Whether every topic it belongs to is itself published (so publishing this makes it visible). */
  topicPublished: boolean;
  /** `new`: readers have never seen it. `edit`: they still see the version before this edit. */
  change: 'new' | 'edit';
}

/** Every item on the record: its line, when it was written, and whether its topics are all published. */
export function itemEntries(snapshot: ContentSnapshot): { item: AnyEntity; entry: ItemEntry; history: History; topicPublished: boolean }[] {
  const topics = new Map(snapshot.topics.map((t) => [t.id, t]));
  const titleOf = (id: string) => topics.get(id)?.title ?? id;
  const topicPublished = (id: string) => {
    const t = topics.get(id);
    return !!t && published(t);
  };
  return contentTypes().flatMap(({ def, traits }) =>
    itemsOf(snapshot, def).map((item) => {
      const history = historyOf(def.name, item);
      return {
        item,
        history,
        topicPublished: traits.topics(item).every(topicPublished),
        entry: {
          type: def.name,
          id: item.id,
          topicId: homeOf(def.name, item),
          topicTitle: headingOf(def.name, item, titleOf),
          label: traits.label(item, titleOf),
          updatedAt: history.updatedAt,
          updatedBy: history.updatedBy,
        },
      };
    }),
  );
}

/** Everything waiting to be published, drafts and edits, newest first: the review queue. A page's working copy has its own screen. */
export function drafts(snapshot: ContentSnapshot): DraftEntry[] {
  return itemEntries(snapshot)
    .filter(({ item, entry }) => ENTITY_DEFS[entry.type].lifecycle === 'status' && isWaiting(item))
    .map(({ item, entry, topicPublished }) => ({ ...entry, type: entry.type as ItemType, topicPublished, change: hasEdits(item) ? ('edit' as const) : ('new' as const) }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
