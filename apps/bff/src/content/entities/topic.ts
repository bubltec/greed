import { BadRequestException } from '@nestjs/common';
import { childrenOf, ENTITY_DEFS, type EntityName, isWaiting, newId, type Section, statusOf, type Topic, uniqueSlug } from '@greed/domain';
import { type PointDto, TopicInputDto } from '../content.dto.js';
import { defineEntity, versionEffects } from '../entity.js';
import { compactTopicView } from './compact.js';

export const topicSpec = defineEntity<Topic, TopicInputDto>({
  def: ENTITY_DEFS.topic,
  dto: TopicInputDto,
  route: 'topics',

  makeId: (input, { index }) => {
    const taken = new Set(index.topicsById.keys());
    const id = input.id ? input.id : uniqueSlug(input.title, taken);
    if (taken.has(id)) throw new BadRequestException(`Topic id "${id}" already exists`);
    return id;
  },

  fields: (input, { index, existing }) => {
    // On create there are no refs yet; on update, drop ids that aren't this topic's.
    const validRefIds = new Set(existing ? (index.view(existing.id)?.references ?? []).map((r) => r.id) : []);
    const dates = new Map(existing?.sections.flatMap((s) => s.points.map((p) => [p.text, p.asOf])));
    // A day ahead of UTC is already today somewhere.
    const latest = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    /** Left out, a date stays with the words it was confirmed for; reworded, the point needs confirming again. */
    const asOf = ({ text, asOf: given }: PointDto) => {
      const day = given === undefined ? dates.get(text.trim()) : given;
      if (day && day > latest) throw new BadRequestException(`asOf ${day} is in the future; it is the day the point was last confirmed`);
      return day ? { asOf: day } : {};
    };
    const sections: Section[] = input.sections.map((s) => ({
      id: s.id || newId('sec'),
      label: s.label.trim(),
      points: s.points
        .filter((p) => p.text.trim())
        .map((p) => ({ text: p.text.trim(), refIds: p.refIds.filter((r) => validRefIds.has(r)), ...asOf(p) })),
    }));
    return {
      kind: input.kind,
      title: input.title.trim(),
      summary: input.summary.trim(),
      sections,
      disputed: input.disputed.trim(),
      notes: input.notes.trim(),
      tags: [...new Set(input.tags.map((t) => t.trim().toLowerCase()).filter(Boolean))],
    };
  },

  // Children (references, perspectives) cascade automatically; links reference topics by id, so they are ours to remove.
  onDelete: (topic, { index }) =>
    index.snapshot.relations.flatMap((r) => versionEffects('relation', r, (v) => v.fromId !== topic.id && v.toId !== topic.id)),

  present: (topic, { index }) => index.view(topic.id),

  /**
   * Publishing a topic can take its drafts and waiting edits with it: references and perspectives,
   * and links whose other end is already published. `includeLinked` also publishes
   * draft topics on the other end of a link (and their sources and perspectives)
   * so the connection can go live. It does not follow those topics' own links.
   */
  publish: {
    cascade: (topic, { index }, { includeChildren, includeLinked }) => {
      if (!includeChildren && !includeLinked) return [];
      const items: { type: EntityName; id: string }[] = [];
      const seen = new Set<string>();
      const add = (type: EntityName, id: string) => {
        const key = `${type}:${id}`;
        if (seen.has(key)) return;
        seen.add(key);
        items.push({ type, id });
      };
      const waitingOn = (topicId: string) => {
        for (const { type, item } of childrenOf(index.view(topicId)!)) if (isWaiting(item)) add(type, item.id);
      };

      waitingOn(topic.id);
      for (const { relation, other } of index.view(topic.id)!.related) {
        if (!isWaiting(relation)) continue;
        const otherTopic = index.topicsById.get(other.id);
        if (!otherTopic || other.id === topic.id) continue;
        const otherDraft = statusOf(otherTopic) === 'draft';
        if (!otherDraft) add('relation', relation.id);
        else if (includeLinked) {
          add('relation', relation.id);
          add('topic', other.id);
          waitingOn(other.id);
        }
      }
      return items;
    },
  },

  mcp: {
    get: {
      idArg: 'id',
      description:
        'Full topic as edited, drafts included: summary, sections with cited points, the closing note, references (with ids), perspectives, linked topics, and each item’s status. An item marked pendingEdits is published, and readers still see it as it was before the edit shown here; compare_to_live shows the difference.',
    },
    create: {
      description:
        'Create a new topic, as a draft. Add its references next with add_reference, then cite them from points with add_points or update_topic. ' +
        'Every factual point should end up citing at least one reference. Nothing is public until published with publish_topic.',
      defaults: { kind: 'case', sections: [], disputed: '', notes: '', tags: [] },
    },
    update: {
      idArg: 'id',
      description: 'Change a topic’s fields. Only the fields you pass change; `sections`, if passed, replaces all sections.',
    },
    publish: {
      idArg: 'topicId',
      description:
        'Make a topic public, or put the edits waiting on it live, by default together with its references, perspectives, and links to already-published topics that are drafts or have edits waiting. ' +
        'Pass includeLinked to also publish draft topics this one links to, with their sources and perspectives, so those connections go live. That does not follow links past them. ' +
        'Only call this when the user explicitly asks to publish; otherwise leave work as drafts for them to review.',
    },
    deleteDraft: true,
    omit: ['id'],
    fields: {
      kind: 'case (default), person, organization, synthesis, or thesis.',
      title: 'Specific, neutral title.',
      summary: 'Two or three sentences a reader can trust without clicking anything.',
      disputed:
        'One short sentence noting the main denial or open question, if any (shown small at the end of the entry). Empty if nothing.',
      notes: 'Research notes and open leads. Shown publicly.',
      tags: 'Lowercase tags, e.g. ["oil", "pardons"].',
      sections: 'Replaces ALL sections when given. To append, use add_points instead.',
      'sections.label': 'Section heading, e.g. "What happened (Sept. 2026)".',
      'sections.points': 'Factual points, one claim each, in order.',
      'sections.points.text': 'One factual point, plain text.',
      'sections.points.refIds': 'Ids of this topic’s references (from add_reference or get_topic) that support the text.',
      'sections.points.asOf':
        'The day (YYYY-MM-DD) this was last confirmed to be true, shown to readers. Only for a point that can stop being true: a pending case, a running total, who holds a post. ' +
        'Left out, a point with unchanged text keeps its date.',
    },
    result: compactTopicView,
  },
});
