import { describe, expect, it } from 'vitest';
import { CONTENT_TRAITS, citationsOf, citedReferenceIds, countedTypes } from './content-traits.js';
import type { ContentSnapshot, Topic } from './entities.js';
import { ENTITY_LIST, ENTITY_NAMES, itemsOf } from './entity-defs.js';
import { ContentIndex, childrenOf } from './views.js';

const at = '2026-09-01T00:00:00.000Z';
const stamp = { createdAt: at, updatedAt: at };
const topic: Topic = {
  id: 't', kind: 'case', title: 'T', summary: 'S', disputed: 'D', notes: 'N', tags: ['a'],
  sections: [{ id: 's', label: 'L', points: [{ text: 'p', refIds: ['r1'] }, { text: 'q', refIds: [] }] }], ...stamp,
};
/** One of everything. */
const snapshot: ContentSnapshot = {
  topics: [topic],
  references: [{ id: 'r1', topicId: 't', label: 'NPR', ...stamp }],
  perspectives: [{ id: 'p1', topicId: 't', stance: 'critic', holder: 'H', body: 'B', refIds: ['r2'], ...stamp }],
  relations: [{ id: 'x', fromId: 't', toId: 't', kind: 'related', note: 'n', provenance: 'editor', ...stamp }],
  attachments: [{
    id: 'a1', topicId: 't', referenceId: 'r1', kind: 'scan', caption: 'C', altText: 'A', capturedAt: '2026-09-01',
    sha256: 'x', mimeType: 'application/pdf', bytes: 1, extractionStatus: 'pending', ...stamp,
  }],
  outlets: [{ id: 'o', name: 'NPR', domain: 'npr.org', paywall: false, accuracy: 'high', bias: 'low', oneSided: false, factual: 'high', ...stamp }],
  pages: [{ id: 'about', draft: { title: 'About', body: 'b', updatedAt: at } }],
};

describe('content traits', () => {
  it.each(ENTITY_NAMES)('%s: agrees with its storage row and its own text fields', (name) => {
    const def = ENTITY_LIST.find((d) => d.name === name)!;
    const traits = CONTENT_TRAITS[name];
    const [item] = itemsOf(snapshot, def);
    expect(traits.texts(item).find((t) => t.field === traits.mainField)?.value).toBeTruthy();
    expect(traits.label(item, (id) => id)).toBeTruthy();
    if (def.parentField) expect(traits.topics(item)).toEqual([(item as unknown as Record<string, string>)[def.parentField]]);
  });

  it('collects citations wherever they sit, and mapping them leaves the original alone', () => {
    expect(citationsOf('topic', topic)).toEqual(['r1']);
    expect(citationsOf('outlet', snapshot.outlets![0]!)).toEqual([]);
    expect([...citedReferenceIds(snapshot)]).toEqual(['r1', 'r2']);
    const uncited = CONTENT_TRAITS.topic.mapCitations!(topic, () => []);
    expect(citationsOf('topic', uncited)).toEqual([]);
    expect(topic.sections[0]!.points[0]!.refIds).toEqual(['r1']);
  });

  it('counts only the types that ask for it', () => {
    expect(countedTypes().map((c) => c.collection)).toEqual(['references', 'perspectives', 'relations']);
  });

  it('lists what hangs off a topic, every child type included', () => {
    expect(childrenOf(new ContentIndex(snapshot).view('t')!).map((c) => `${c.type}:${c.item.id}`)).toEqual(['reference:r1', 'perspective:p1', 'attachment:a1']);
  });
});
