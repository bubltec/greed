import { type ChildName, childrenOf, ENTITY_LIST, hasEdits, type ItemOf, type Revisable, statusOf, type TopicView } from '@greed/domain';

/** What a write result says about each thing on the topic, besides its id and status. Every child type needs a row, or this won't compile. */
const brief: { [K in ChildName]: (item: ItemOf<K>) => object } = {
  reference: ({ label, url }) => ({ label, url }),
  perspective: ({ stance, holder }) => ({ stance, holder }),
  attachment: ({ referenceId, kind, caption, extractionStatus }) => ({ referenceId, kind, caption, extraction: extractionStatus }),
};

/** An item's status, and whether an edit is waiting beside its live version. */
export const stateOf = (item: Revisable) => ({ status: statusOf(item), ...(hasEdits(item) ? { pendingEdits: true } : {}) });

/** Trimmed view for MCP write results: enough to chain calls, without re-sending everything. */
export function compactTopicView(view: TopicView) {
  const children = childrenOf(view);
  const lists = ENTITY_LIST.filter((def) => def.parent === 'topic').map((def) => [
    def.collection,
    children
      .filter(({ type }) => type === def.name)
      .map(({ item }) => ({ id: item.id, ...brief[def.name as ChildName](item as never), ...stateOf(item) })),
  ]);
  return {
    id: view.topic.id,
    title: view.topic.title,
    ...stateOf(view.topic),
    url: `/t/${view.topic.id}`,
    sections: view.topic.sections.map((s) => ({ label: s.label, points: s.points.length })),
    ...Object.fromEntries(lists),
    related: view.related.map((r) => ({
      relationId: r.relation.id,
      kind: r.relation.kind,
      topicId: r.other.id,
      ...stateOf(r.relation),
    })),
  };
}
