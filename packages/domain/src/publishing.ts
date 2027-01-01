import { contentTypes, headingOf, type History, historyOf, homeOf, publicAuthor } from './content-traits.js';
import { type ContentSnapshot, statusOf } from './entities.js';
import { ENTITY_DEFS, type EntityName, type ItemType, itemsOf } from './entity-defs.js';

const published = (x: { status?: 'draft' | 'published' }) => statusOf(x) === 'published';

const anon = <T extends { updatedBy?: string }>(x: T): T =>
  x.updatedBy?.includes('@') ? { ...x, updatedBy: publicAuthor(x.updatedBy) } : x;

/**
 * What the public sees: published rows only. An item also needs every topic it
 * belongs to, and any reference it is evidence for, to be public. Citations of draft
 * references are dropped so a published point never shows a footnote to something hidden.
 */
export function publishedOnly(snapshot: ContentSnapshot): ContentSnapshot {
  const live = new Set(snapshot.topics.filter(published).map((t) => t.id));
  const references = new Set(snapshot.references.filter((r) => published(r) && live.has(r.topicId)).map((r) => r.id));
  const keep = (ids: string[]) => ids.filter((id) => references.has(id));
  const out: Record<string, unknown[]> = {};
  for (const { def, traits } of contentTypes()) {
    const publicCopy = traits.publicCopy ?? ((item) => (published(item) ? item : undefined));
    out[def.collection] = itemsOf(snapshot, def).flatMap((item) => {
      const copy = publicCopy(item);
      const ready = traits.topics(item).every((id) => live.has(id)) && (traits.supports?.(item) ?? []).every((id) => references.has(id));
      if (!copy || !ready) return [];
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
}

/** Every item on the record: its line, when it was written, and whether its topics are all published. */
export function itemEntries(snapshot: ContentSnapshot): { entry: ItemEntry; history: History; topicPublished: boolean }[] {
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

/** Everything still in draft, newest first: the review queue. A page's working copy has its own screen. */
export function drafts(snapshot: ContentSnapshot): DraftEntry[] {
  return itemEntries(snapshot)
    .filter(({ history, entry }) => history.status === 'draft' && ENTITY_DEFS[entry.type].lifecycle === 'status')
    .map(({ entry, topicPublished }) => ({ ...entry, type: entry.type as ItemType, topicPublished }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
