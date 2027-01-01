import { describe, expect, it } from 'vitest';
import type { Topic } from './entities.js';
import { compareToLive, hasEdits, isWaiting, keepVersions, liveOf, reviseBoth, splitChange, versionsOf, withLive, withoutLive } from './revisions.js';

const at = '2026-09-01T00:00:00.000Z';
const later = '2026-09-02T00:00:00.000Z';
const point = (text: string, ...refIds: string[]) => ({ text, refIds });
const section = (id: string, ...points: { text: string; refIds: string[] }[]) => ({ id, label: id, points });
const live: Topic = {
  id: 't', kind: 'case', title: 'Title', summary: 'Old', sections: [section('s1', point('one', 'r1'), point('two'))],
  disputed: '', notes: '', tags: ['oil'], status: 'published', createdAt: at, updatedAt: at, updatedBy: 'ann',
};
const edit = (over: Partial<Topic>): Topic => withLive({ ...live, ...over, updatedAt: later, updatedBy: 'bob' }, live);

describe('an edit waiting beside the live version', () => {
  it('reads as edited, gives back the exact live version, and stores only what differs', () => {
    const item = edit({ summary: 'New' });
    expect(item).toMatchObject({ summary: 'New', updatedBy: 'bob', live: { summary: 'Old', updatedAt: at, updatedBy: 'ann' } });
    expect(item.live).not.toHaveProperty('sections');
    expect(liveOf(item)).toEqual(live);
    expect(withoutLive(item)).toEqual({ ...live, summary: 'New', updatedAt: later, updatedBy: 'bob' });
    expect(versionsOf(item)).toEqual([withoutLive(item), live]);
    expect([hasEdits(item), isWaiting(item), isWaiting(live), isWaiting({ status: 'draft' }), isWaiting({})]).toEqual([true, true, false, true, false]);
  });

  it('keeps the first live version through further edits', () => {
    const twice = withLive({ ...edit({ summary: 'New' }), title: 'Retitled' }, liveOf(edit({ summary: 'New' })));
    expect(liveOf(twice)).toEqual(live);
    expect(twice.live).toMatchObject({ summary: 'Old', title: 'Title' });
  });

  it('is no edit at all when nothing differs, whatever order the keys are in or who saved it', () => {
    expect(edit({})).toBe(live);
    expect(edit({ sections: [{ points: [{ refIds: ['r1'], text: 'one' }, point('two')], label: 's1', id: 's1' }] })).toBe(live);
    expect(compareToLive(live)).toEqual([]);
  });

  it('remembers a field the live version lacks, through a store that drops undefined', () => {
    const before = { id: 'r', status: 'published' as const, label: 'NPR', url: undefined, updatedAt: at } as { id: string; label: string; url?: string; note?: string; updatedBy?: string; updatedAt: string };
    const item = withLive({ ...before, url: 'https://npr.org', updatedBy: 'bob', updatedAt: later }, before);
    const stored = JSON.parse(JSON.stringify(item));
    expect(liveOf(stored)).toEqual({ id: 'r', status: 'published', label: 'NPR', updatedAt: at });
    expect(compareToLive(stored)).toEqual([{ field: 'url', edited: 'https://npr.org' }]);
    // And one the edit cleared.
    const cleared = JSON.parse(JSON.stringify(withLive({ ...before, url: undefined }, { ...before, url: 'https://npr.org' })));
    expect(liveOf(cleared)).toMatchObject({ url: 'https://npr.org' });
    expect(compareToLive(cleared)).toEqual([{ field: 'url', live: 'https://npr.org' }]);
  });

  it('applies a change to both versions, and to the item alone when nothing is waiting', () => {
    const uncite = (t: Topic): Topic => ({ ...t, sections: t.sections.map((s) => ({ ...s, points: s.points.map((p) => ({ ...p, refIds: [] })) })) });
    const both = reviseBoth(edit({ summary: 'New' }), uncite);
    expect(versionsOf(both).map((v) => [v.summary, v.sections[0]!.points[0]!.refIds])).toEqual([['New', []], ['Old', []]]);
    expect(reviseBoth(live, uncite)).toEqual(uncite(live));
  });

  it('keeps whichever version still stands', () => {
    const item = edit({ summary: 'New' });
    expect(keepVersions(item, () => true)).toBe(item);
    expect(keepVersions(item, (v) => v.summary === 'Old')).toEqual(live);
    expect(keepVersions(item, (v) => v.summary === 'New')).toEqual({ ...withoutLive(item), status: 'draft' });
    expect(keepVersions(item, () => false)).toBeUndefined();
    expect(keepVersions(live, () => true)).toBe(live);
    expect(keepVersions(live, () => false)).toBeUndefined();
  });
});

describe('compareToLive', () => {
  const sections = (...points: { text: string; refIds: string[] }[]) => compareToLive(edit({ sections: [section('s1', ...points)] }));

  it('names the field that changed, down to one point’s text or citations', () => {
    expect(compareToLive(edit({ summary: 'New', tags: ['oil', 'gas'] }))).toEqual([
      { field: 'summary', live: 'Old', edited: 'New' },
      { field: 'tags', live: ['oil'], edited: ['oil', 'gas'] },
    ]);
    expect(sections(point('ONE', 'r1'), point('two'))).toEqual([{ field: 'sections.0.points.0.text', live: 'one', edited: 'ONE' }]);
    expect(sections(point('one', 'r1', 'r2'), point('two'))).toEqual([{ field: 'sections.0.points.0.refIds', live: ['r1'], edited: ['r1', 'r2'] }]);
  });

  it('shows an inserted or removed point as one change, not a change to every point after it', () => {
    expect(sections(point('zero'), point('one', 'r1'), point('two'))).toEqual([{ field: 'sections.0.points.0', edited: point('zero') }]);
    expect(sections(point('two'))).toEqual([{ field: 'sections.0.points.0', live: point('one', 'r1') }]);
    expect(sections(point('one', 'r1'), point('two'), point('three'))).toEqual([{ field: 'sections.0.points.2', edited: point('three') }]);
    expect(sections()).toHaveLength(2);
  });

  it('lines sections up by id, so a rename, an addition and a removal stay apart', () => {
    const renamed = { ...live.sections[0]!, label: 'Renamed' };
    expect(compareToLive(edit({ sections: [section('s0'), renamed] }))).toEqual([
      { field: 'sections.0', edited: section('s0') },
      { field: 'sections.1.label', live: 's1', edited: 'Renamed' },
    ]);
    expect(compareToLive(edit({ sections: [section('s2')] }))).toEqual([
      { field: 'sections.0', live: live.sections[0] },
      { field: 'sections.0', edited: section('s2') },
    ]);
  });
});

describe('splitChange', () => {
  it('splits two texts around what differs, at word breaks', () => {
    expect(splitChange('the old cat sat', 'the new cat sat')).toEqual({ before: 'the ', live: 'old', edited: 'new', after: ' cat sat' });
    expect(splitChange('a b', 'a b c')).toEqual({ before: 'a b', live: '', edited: ' c', after: '' });
    expect(splitChange('x x', 'x x x')).toMatchObject({ live: '' });
    expect(splitChange('all', 'different')).toEqual({ before: '', live: 'all', edited: 'different', after: '' });
  });
});
