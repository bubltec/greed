import { type ActivityType, contentTypes, type CountKey, countedTypes, historyOf, homeOf } from './content-traits.js';
import { type ContentSnapshot, type Relation, type Status, statusOf, type Topic, type TopicKind } from './entities.js';
import { type AnyEntity, type ChildName, type CollectionOf, ENTITY_LIST, type ItemOf, type ItemType, itemsOf } from './entity-defs.js';
import { drafts, publishedOnly } from './publishing.js';

export interface TopicSummary {
  id: string;
  kind: TopicKind;
  title: string;
  summary: string;
  tags: string[];
  disputed: boolean;
  status: Status;
  createdAt: string;
  updatedAt: string;
  counts: Record<CountKey, number>;
}

export interface RelatedTopic {
  relation: Relation;
  /** The topic on the other end; `direction` says which end this topic is. */
  other: Pick<Topic, 'id' | 'title' | 'kind'>;
  direction: 'outgoing' | 'incoming';
}

/** A topic with everything that hangs off it, each type under its collection name, and the topics it links to. */
export type TopicView = { topic: Topic; related: RelatedTopic[] } & { [K in ChildName as CollectionOf<K>]: ItemOf<K>[] };

const childDefs = () => ENTITY_LIST.filter((d) => d.parent === 'topic');

/** What hangs off a topic (not its links), with each item's type. */
export const childrenOf = (view: TopicView): { type: ItemType; item: AnyEntity }[] =>
  childDefs().flatMap((def) => (view as unknown as Record<string, AnyEntity[]>)[def.collection]!.map((item) => ({ type: def.name as ItemType, item })));

export interface GraphView {
  nodes: { id: string; title: string; kind: TopicKind; status: Status; degree: number }[];
  edges: { id: string; from: string; to: string; kind: Relation['kind'] }[];
}

export interface ActivityEntry {
  type: ActivityType;
  id: string;
  topicId: string;
  topicTitle: string;
  label: string;
  updatedAt: string;
  updatedBy?: string;
}

/** Indexes a snapshot once so each view is a lookup, not a scan. */
export class ContentIndex {
  readonly topicsById = new Map<string, Topic>();
  private readonly byCollection = new Map<string, Map<string, AnyEntity[]>>();

  private publicIndex?: ContentIndex;

  /** The public (published-only) view of this index, computed once. */
  published(): ContentIndex {
    this.publicIndex ??= new ContentIndex(publishedOnly(this.snapshot));
    return this.publicIndex;
  }

  drafts() {
    return drafts(this.snapshot);
  }

  constructor(readonly snapshot: ContentSnapshot) {
    for (const t of snapshot.topics) this.topicsById.set(t.id, t);
    for (const { def, traits } of contentTypes()) {
      const byTopic = new Map<string, AnyEntity[]>();
      for (const item of itemsOf(snapshot, def)) {
        const on = new Set(traits.topics(item));
        // An item whose topic was deleted (a relation's other end) is invisible, not an error.
        if ([...on].some((id) => !this.topicsById.has(id))) continue;
        for (const id of on) {
          const list = byTopic.get(id);
          if (list) list.push(item);
          else byTopic.set(id, [item]);
        }
      }
      this.byCollection.set(def.collection, byTopic);
    }
  }

  /** Items of one type that belong to a topic, in record order. */
  private on(topicId: string, collection: string): readonly AnyEntity[] {
    return this.byCollection.get(collection)?.get(topicId) ?? [];
  }

  private summaryList?: TopicSummary[];
  private activityList?: ActivityEntry[];

  /** Title order. Built once per index and shared, so callers must not change it. */
  summaries(): readonly TopicSummary[] {
    return (this.summaryList ??= this.buildSummaries());
  }

  private buildSummaries(): TopicSummary[] {
    const counted = countedTypes();
    return this.snapshot.topics
      .map((t) => ({
        id: t.id,
        kind: t.kind,
        title: t.title,
        summary: t.summary,
        tags: t.tags,
        disputed: t.disputed.trim().length > 0,
        status: statusOf(t),
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
        counts: Object.fromEntries(counted.map((c) => [c.collection, this.on(t.id, c.collection).length])) as TopicSummary['counts'],
      }))
      .sort((a, b) => a.title.localeCompare(b.title));
  }

  view(topicId: string): TopicView | undefined {
    const topic = this.topicsById.get(topicId);
    if (!topic) return undefined;
    const related = (this.on(topicId, 'relations') as Relation[]).map((relation) => {
      const outgoing = relation.fromId === topicId;
      const other = this.topicsById.get(outgoing ? relation.toId : relation.fromId)!;
      return {
        relation,
        other: { id: other.id, title: other.title, kind: other.kind },
        direction: outgoing ? ('outgoing' as const) : ('incoming' as const),
      };
    });
    related.sort((a, b) => a.other.title.localeCompare(b.other.title));
    const children = childDefs().map((def) => [def.collection, [...this.on(topicId, def.collection)].sort(byCreated)]);
    return { topic, ...Object.fromEntries(children), related } as TopicView;
  }

  graph(): GraphView {
    const edges = this.snapshot.relations
      .filter((r) => this.topicsById.has(r.fromId) && this.topicsById.has(r.toId))
      .map((r) => ({ id: r.id, from: r.fromId, to: r.toId, kind: r.kind }));
    return {
      nodes: this.snapshot.topics.map((t) => ({
        id: t.id,
        title: t.title,
        kind: t.kind,
        status: statusOf(t),
        degree: this.on(t.id, 'relations').length,
      })),
      edges,
    };
  }

  /** The newest `limit` entries of the log. */
  activity(limit = 25): ActivityEntry[] {
    return this.allActivity().slice(0, limit);
  }

  /** The whole log, newest first. Built once per index and shared, so callers must not change it. */
  allActivity(): readonly ActivityEntry[] {
    return (this.activityList ??= this.buildActivity());
  }

  private buildActivity(): ActivityEntry[] {
    const titleOf = (id: string) => this.topicsById.get(id)?.title ?? id;
    const entries: ActivityEntry[] = contentTypes().flatMap(({ def, traits }) => {
      const { logged } = traits;
      if (!logged) return [];
      return itemsOf(this.snapshot, def)
        .map((item) => ({ item, topicId: homeOf(def.name, item), history: historyOf(def.name, item) }))
        .filter(({ topicId }) => this.topicsById.has(topicId))
        .map(({ item, topicId, history }) => ({
          type: def.name as ActivityType,
          id: item.id,
          topicId,
          topicTitle: titleOf(topicId),
          label: logged(item, titleOf),
          updatedAt: history.updatedAt,
          updatedBy: history.updatedBy,
        }));
    });
    return entries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  }
}

function byCreated(a: any, b: any): number {
  return a.createdAt.localeCompare(b.createdAt);
}
