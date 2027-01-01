import { type ContentSnapshot, statusOf } from './entities.js';

const published = (x: { status?: 'draft' | 'published' }) => statusOf(x) === 'published';

/**
 * Editors are recorded by email so the CMS knows who changed what; the public
 * site only ever says "editor". System writers ("import", "link-fill") stay.
 */
export const publicAuthor = (by: string | undefined): string | undefined =>
  by?.includes('@') ? 'editor' : by;
const anon = <T extends { updatedBy?: string }>(x: T): T =>
  x.updatedBy?.includes('@') ? { ...x, updatedBy: publicAuthor(x.updatedBy) } : x;

/**
 * What the public sees: published rows only. A reference, perspective or link
 * also needs its topic(s) published, and citations of draft references are
 * dropped so a published point never shows a footnote to something hidden.
 */
export function publishedOnly(snapshot: ContentSnapshot): ContentSnapshot {
  const topics = snapshot.topics.filter(published);
  const topicIds = new Set(topics.map((t) => t.id));
  const references = snapshot.references.filter((r) => published(r) && topicIds.has(r.topicId));
  const refIds = new Set(references.map((r) => r.id));
  const keepRefs = (ids: string[]) => ids.filter((id) => refIds.has(id));
  return {
    topics: topics.map((t) => ({
      ...anon(t),
      sections: t.sections.map((s) => ({
        ...s,
        points: s.points.map((p) => ({ ...p, refIds: keepRefs(p.refIds) })),
      })),
    })),
    references: references.map(anon),
    perspectives: snapshot.perspectives
      .filter((p) => published(p) && topicIds.has(p.topicId))
      .map((p) => ({ ...anon(p), refIds: keepRefs(p.refIds) })),
    relations: snapshot.relations
      .filter((r) => published(r) && topicIds.has(r.fromId) && topicIds.has(r.toId))
      .map(anon),
    // Evidence is public only with its topic and the reference it supports.
    attachments: (snapshot.attachments ?? [])
      .filter((a) => published(a) && topicIds.has(a.topicId) && refIds.has(a.referenceId))
      .map(anon),
    outlets: (snapshot.outlets ?? []).filter(published).map(anon),
    // Only the published copy of a page is public; working copies stay with editors.
    pages: (snapshot.pages ?? [])
      .filter((p) => p.published)
      .map((p) => {
        const pub = { ...p.published!, publishedBy: publicAuthor(p.published!.publishedBy) };
        return { id: p.id, draft: { ...pub, updatedAt: pub.publishedAt }, published: pub };
      }),
  };
}

export type ItemType = 'topic' | 'reference' | 'perspective' | 'relation' | 'outlet' | 'attachment';

export interface DraftEntry {
  type: ItemType;
  id: string;
  topicId: string;
  topicTitle: string;
  /** Whether the topic it belongs to is itself published (so publishing this makes it visible). */
  topicPublished: boolean;
  label: string;
  updatedAt: string;
  updatedBy?: string;
}

interface ItemRow {
  status?: 'draft' | 'published';
  createdAt: string;
  updatedAt: string;
  publishedAt?: string;
}

/** Every item that carries a status, beside the line the editor's lists show for it. */
export function itemEntries(snapshot: ContentSnapshot): { item: ItemRow; entry: DraftEntry }[] {
  const topics = new Map(snapshot.topics.map((t) => [t.id, t]));
  const title = (id: string) => topics.get(id)?.title ?? id;
  const topicPublished = (id: string) => {
    const t = topics.get(id);
    return !!t && published(t);
  };
  const row = (type: ItemType, item: ItemRow & { id: string; updatedBy?: string }, rest: Omit<DraftEntry, 'type' | 'id' | 'updatedAt' | 'updatedBy'>) => ({
    item,
    entry: { type, id: item.id, ...rest, updatedAt: item.updatedAt, updatedBy: item.updatedBy },
  });
  const child = (topicId: string) => ({ topicId, topicTitle: title(topicId), topicPublished: topicPublished(topicId) });
  return [
    ...snapshot.topics.map((t) => row('topic', t, { ...child(t.id), label: t.title })),
    ...snapshot.references.map((r) => row('reference', r, { ...child(r.topicId), label: r.label })),
    ...snapshot.perspectives.map((p) => row('perspective', p, { ...child(p.topicId), label: `${p.stance}: ${p.holder}` })),
    ...(snapshot.attachments ?? []).map((a) => row('attachment', a, { ...child(a.topicId), label: a.caption })),
    ...snapshot.relations.map((r) =>
      row('relation', r, {
        ...child(r.fromId),
        topicPublished: topicPublished(r.fromId) && topicPublished(r.toId),
        label: `${r.kind} → ${title(r.toId)}`,
      }),
    ),
    ...(snapshot.outlets ?? []).map((o) =>
      row('outlet', o, { topicId: `outlet:${o.id}`, topicTitle: o.name, topicPublished: true, label: o.paywall ? `${o.name} (paywalled)` : o.name }),
    ),
  ];
}

/** Everything still in draft, newest first: the review queue. */
export function drafts(snapshot: ContentSnapshot): DraftEntry[] {
  return itemEntries(snapshot)
    .filter(({ item }) => !published(item))
    .map(({ entry }) => entry)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
