import { type ContentIndex, type Status, statusOf, type Topic } from '@greed/domain';

/** What a gap finder looks through: the index, and a filter for the state the caller asked for. */
interface GapCtx {
  index: ContentIndex;
  inState<T extends { status?: Status }>(items: readonly T[]): T[];
  /** Topics in that state that lack something, as the line the list shows. */
  topicsWithout(counted: keyof ReturnType<ContentIndex['summaries']>[number]['counts'], applies?: (t: Topic) => boolean): object[];
}

/** The editors' worklist. A new kind of gap is a row here: its name becomes a section of find_gaps. */
const GAPS = {
  sourcesMissingUrl: ({ index, inState }) =>
    inState(index.snapshot.references)
      .filter((r) => !r.url)
      .map((r) => ({ topicId: r.topicId, referenceId: r.id, label: r.label })),
  attachmentsNeedingText: ({ index, inState }) =>
    inState(index.snapshot.attachments ?? [])
      .filter((a) => a.extractionStatus !== 'done')
      .map((a) => ({ topicId: a.topicId, attachmentId: a.id, caption: a.caption, extraction: a.extractionStatus })),
  topicsWithoutPerspectives: ({ topicsWithout }) => topicsWithout('perspectives'),
  topicsWithoutLinks: ({ topicsWithout }) => topicsWithout('relations'),
  // A thesis argues from other entries, so it needs no sources of its own.
  topicsWithoutSources: ({ topicsWithout }) => topicsWithout('references', (t) => t.kind !== 'thesis'),
} satisfies Record<string, (ctx: GapCtx) => object[]>;

export type GapSection = keyof typeof GAPS;
export const GAP_SECTIONS = Object.keys(GAPS) as GapSection[];

export function findGaps(index: ContentIndex, sections: readonly GapSection[], status?: Status): { section: GapSection; items: object[] }[] {
  const inState: GapCtx['inState'] = (items) => items.filter((i) => !status || statusOf(i) === status);
  const counts = new Map(index.summaries().map((t) => [t.id, t.counts]));
  const topicsWithout: GapCtx['topicsWithout'] = (counted, applies = () => true) =>
    inState(index.snapshot.topics)
      .filter((t) => counts.get(t.id)![counted] === 0 && applies(t))
      .map((t) => ({ id: t.id, title: t.title }));
  return sections.map((section) => ({ section, items: GAPS[section]({ index, inState, topicsWithout }) }));
}
