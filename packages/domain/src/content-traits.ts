import { type ContentSnapshot, type Status, statusOf } from './entities.js';
import { type Collection, type CollectionOf, ENTITY_LIST, type EntityDef, type EntityName, type ItemOf, itemsOf } from './entity-defs.js';
import { PAGE_IDS, publicPage, workingPage } from './pages.js';

/** One piece of prose on an item. */
export interface TextValue {
  /** Dotted path, e.g. `sections.0.points.2.text`. */
  field: string;
  value: string | undefined;
  /** Line breaks are allowed. */
  multiline?: boolean;
  /** Page Markdown (pages.ts), not the plain prose the other fields hold. */
  page?: boolean;
  /** Must match a file exactly (OCR or a transcription): the audit reports problems, never repairs them. */
  verbatim?: boolean;
  /** Searched, but not prose to audit (an address, a domain). */
  searchOnly?: boolean;
}

/** When an item was written and by whom, whatever its lifecycle. */
export interface History {
  status: Status;
  createdAt?: string;
  updatedAt: string;
  publishedAt?: string;
  updatedBy?: string;
}

type TitleOf = (topicId: string) => string;

/**
 * What a content type means, beside how it is stored (entity-defs.ts). Search, the
 * audit, the review queue, the change log, topic counts, publishing and citation
 * clean-up read these, so none of them names a type. A capability a type lacks is
 * left out, not stubbed.
 */
export interface ContentTraits<Item> {
  /** What a sentence calls one. */
  noun: string;
  /** Topics it belongs to, the one it is listed under first. Empty: it stands for itself, like an outlet. */
  topics(item: Item): string[];
  /** Its line in the editors' lists. */
  label(item: Item, titleOf: TitleOf): string;
  /** The field that stands for the whole item: its title, or what a finding about all of it points at. */
  mainField: string;
  texts(item: Item): TextValue[];

  /** Counted on each topic, which also gives search_topics a min and a max filter. `plural` is what a sentence calls them. */
  counted?: { plural: string };
  /** Listed in the public log, under this label. */
  logged?(item: Item, titleOf: TitleOf): string;
  /** Applies `fn` to each list of reference ids it cites. */
  mapCitations?(item: Item, fn: (ids: string[]) => string[]): Item;
  /** Applies `fn` to each web address it points readers to: what the link check covers and a bulk replace may change. */
  mapUrls?(item: Item, fn: (url: string) => string): Item;
  /** References it is evidence for: hidden until they are public, deleted with them. */
  supports?(item: Item): string[];

  // Only for types that are not one row with a status flag.
  /** What the public gets, or undefined while nothing is public. */
  publicCopy?(item: Item): Item | undefined;
  history?(item: Item): History;
  /** Text to search, when it is more than `texts` of the stored rows. */
  searchable?(snapshot: ContentSnapshot): { id: string; status: Status; texts: TextValue[] }[];
}

/**
 * Editors are recorded by email so the CMS knows who changed what; the public
 * site only ever says "editor". System writers ("import", "link-fill") stay.
 */
export const publicAuthor = (by: string | undefined): string | undefined => (by?.includes('@') ? 'editor' : by);

const traits = {
  topic: {
    noun: 'topic',
    topics: (t) => [t.id],
    label: (t) => t.title,
    mainField: 'title',
    texts: (t) => [
      { field: 'title', value: t.title },
      { field: 'summary', value: t.summary, multiline: true },
      ...t.sections.flatMap((s, i): TextValue[] => [
        { field: `sections.${i}.label`, value: s.label },
        ...s.points.map((p, j) => ({ field: `sections.${i}.points.${j}.text`, value: p.text, multiline: true })),
      ]),
      { field: 'disputed', value: t.disputed },
      { field: 'notes', value: t.notes, multiline: true },
      ...t.tags.map((tag, i) => ({ field: `tags.${i}`, value: tag })),
    ],
    logged: (t) => t.title,
    mapCitations: (t, fn) => ({
      ...t,
      sections: t.sections.map((s) => ({ ...s, points: s.points.map((p) => ({ ...p, refIds: fn(p.refIds) })) })),
    }),
  },
  reference: {
    noun: 'reference',
    topics: (r) => [r.topicId],
    label: (r) => r.label,
    mainField: 'label',
    texts: (r) => [
      { field: 'label', value: r.label },
      { field: 'url', value: r.url, searchOnly: true },
      { field: 'excerpt', value: r.excerpt, multiline: true },
      { field: 'note', value: r.note },
      { field: 'verdict', value: r.verdict, searchOnly: true },
    ],
    counted: { plural: 'sources' },
    logged: (r) => r.label,
    mapUrls: (r, fn) => (r.url ? { ...r, url: fn(r.url) } : r),
  },
  perspective: {
    noun: 'perspective',
    topics: (p) => [p.topicId],
    label: (p) => `${p.stance}: ${p.holder}`,
    mainField: 'body',
    texts: (p) => [
      { field: 'holder', value: p.holder },
      { field: 'body', value: p.body, multiline: true },
    ],
    counted: { plural: 'perspectives' },
    logged: (p) => p.holder,
    mapCitations: (p, fn) => ({ ...p, refIds: fn(p.refIds) }),
  },
  relation: {
    noun: 'link',
    topics: (r) => [r.fromId, r.toId],
    label: (r, titleOf) => `${r.kind} → ${titleOf(r.toId)}`,
    mainField: 'note',
    texts: (r) => [{ field: 'note', value: r.note }],
    counted: { plural: 'links to other topics' },
    logged: (r, titleOf) => `→ ${titleOf(r.toId)}`,
  },
  attachment: {
    noun: 'attachment',
    topics: (a) => [a.topicId],
    label: (a) => a.caption,
    mainField: 'caption',
    texts: (a) => [
      { field: 'caption', value: a.caption },
      { field: 'altText', value: a.altText },
      { field: 'sourceUrl', value: a.sourceUrl, searchOnly: true },
      { field: 'extractedText', value: a.extractedText, multiline: true, verbatim: true },
    ],
    // No `mapUrls`: sourceUrl records where the file was captured, which stays true when that page goes away.
    supports: (a) => [a.referenceId],
  },
  outlet: {
    noun: 'outlet',
    topics: () => [],
    label: (o) => (o.paywall ? `${o.name} (paywalled)` : o.name),
    mainField: 'name',
    texts: (o) => [
      { field: 'name', value: o.name },
      { field: 'domain', value: o.domain, searchOnly: true },
      { field: 'note', value: o.note },
    ],
  },
  page: {
    noun: 'page',
    topics: () => [],
    label: (p) => p.draft.title,
    mainField: 'draft.title',
    texts: (p) => [
      { field: 'draft.title', value: p.draft.title },
      { field: 'draft.body', value: p.draft.body, multiline: true, page: true },
    ],
    // Only the published copy is public; working copies stay with editors.
    publicCopy: (p) => {
      if (!p.published) return undefined;
      const published = { ...p.published, publishedBy: publicAuthor(p.published.publishedBy) };
      return { id: p.id, draft: { ...published, updatedAt: published.publishedAt }, published };
    },
    history: ({ draft, published }) => ({
      status: published ? 'published' : 'draft',
      updatedAt: published && published.publishedAt > draft.updatedAt ? published.publishedAt : draft.updatedAt,
      publishedAt: published?.publishedAt,
      updatedBy: draft.updatedBy,
    }),
    // A page never edited still shows its default copy, so search what readers see as well as the working copy.
    searchable: (snapshot) =>
      PAGE_IDS.flatMap((id) => {
        const page = snapshot.pages?.find((p) => p.id === id);
        const live = publicPage(id, page);
        const working = workingPage(id, page);
        const changed = (field: 'title' | 'body') => (working[field] === live[field] ? undefined : working[field]);
        return [
          { id, status: 'published' as const, texts: [{ field: 'published.title', value: live.title }, { field: 'published.body', value: live.body }] },
          { id, status: 'draft' as const, texts: [{ field: 'draft.title', value: changed('title') }, { field: 'draft.body', value: changed('body') }] },
        ];
      }),
  },
} satisfies { [K in EntityName]: ContentTraits<ItemOf<K>> };

export const CONTENT_TRAITS: Record<EntityName, ContentTraits<any>> = traits;

/** Types whose row has the optional trait `T`. */
type NamesWith<T extends keyof ContentTraits<unknown>> = {
  [K in EntityName]: (typeof traits)[K] extends Record<T, unknown> ? K : never;
}[EntityName];

/** What a topic summary counts, by collection. */
export type CountKey = CollectionOf<NamesWith<'counted'>>;
/** What the public log lists. */
export type ActivityType = NamesWith<'logged'>;

/** Every content type with its traits. Read when called, so nothing holds a stale copy of the registry. */
export const contentTypes = (): { def: EntityDef; traits: ContentTraits<any> }[] =>
  ENTITY_LIST.map((def) => ({ def, traits: CONTENT_TRAITS[def.name] }));

export const countedTypes = (): { collection: CountKey; plural: string }[] =>
  contentTypes().flatMap(({ def, traits: t }) => (t.counted ? [{ collection: def.collection as CountKey, plural: t.counted.plural }] : []));

export const ACTIVITY_TYPES = ENTITY_LIST.map((d) => d.name).filter((n): n is ActivityType => !!CONTENT_TRAITS[n].logged);

export function historyOf(type: EntityName, item: any): History {
  const own = CONTENT_TRAITS[type].history;
  if (own) return own(item);
  const status = statusOf(item);
  return { status, createdAt: item.createdAt, updatedAt: item.updatedAt, publishedAt: status === 'published' ? item.publishedAt : undefined, updatedBy: item.updatedBy };
}

/** The topic an item is listed under, or the item itself (`outlet:npr-org`, `page:about`). */
export const homeOf = (type: EntityName, item: { id: string }): string => CONTENT_TRAITS[type].topics(item)[0] ?? `${type}:${item.id}`;

/** The title of that topic, or of the item when it stands for itself. */
export function headingOf(type: EntityName, item: { id: string }, titleOf: TitleOf): string {
  const { topics, texts, mainField } = CONTENT_TRAITS[type];
  const home = topics(item)[0];
  return home === undefined ? (texts(item).find((t) => t.field === mainField)?.value ?? item.id) : titleOf(home);
}

export function citationsOf(type: EntityName, item: { id: string }): string[] {
  const cited: string[] = [];
  CONTENT_TRAITS[type].mapCitations?.(item, (ids) => (cited.push(...ids), ids));
  return cited;
}

/** Ids of every reference that something on the record cites. */
export const citedReferenceIds = (snapshot: ContentSnapshot): Set<string> =>
  new Set(ENTITY_LIST.flatMap((def) => itemsOf(snapshot, def).flatMap((item) => citationsOf(def.name, item))));

/** A count for every collection, e.g. how much an audit read. */
export const perCollection = (count: (def: EntityDef) => number): Record<Collection, number> =>
  Object.fromEntries(ENTITY_LIST.map((def) => [def.collection, count(def)])) as Record<Collection, number>;

