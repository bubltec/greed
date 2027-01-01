import { describe, expect, it } from 'vitest';
import type { ContentSnapshot } from './entities.js';
import { changesSince, searchText } from './lookup.js';

const early = '2026-12-01T00:00:00.000Z';
const late = '2026-12-20T00:00:00.000Z';
const times = { createdAt: early, updatedAt: early };

const snapshot = (extra: Partial<ContentSnapshot> = {}): ContentSnapshot => ({
  topics: [
    {
      id: 'alpha', kind: 'case', title: 'Alpha', summary: 'Paid by O’Brien & Co. (again).', disputed: 'Denied by Jane Roe.', notes: 'Ask Jane\n  Roe. JANE ROE said so.', tags: ['oil'],
      sections: [{ id: 's', label: 'Facts', points: [{ text: 'One.', refIds: [] }, { text: 'Roe met Jane.', refIds: [] }] }], ...times, status: 'published',
    },
  ],
  references: [{ id: 'r1', topicId: 'alpha', label: 'NPR', url: 'https://npr.org/jane-roe', ...times, status: 'draft' }],
  perspectives: [{ id: 'p1', topicId: 'alpha', stance: 'critic', holder: 'Jane Roe', body: 'No.', refIds: [], ...times }],
  relations: [{ id: 'l1', fromId: 'alpha', toId: 'alpha', kind: 'related', note: 'via Jane Roe', provenance: 'editor', ...times }],
  ...extra,
});

const where = (found: ReturnType<typeof searchText>) => found.map((m) => `${m.type}:${m.id}:${m.field}`);

describe('searchText', () => {
  it('finds a phrase in every kind of text, across line breaks, case, dashes and quote styles', () => {
    const content = snapshot({
      attachments: [{
        id: 'a1', topicId: 'alpha', referenceId: 'r1', kind: 'scan', caption: 'Letter', altText: 'Scan', capturedAt: '2026-12-01', sha256: 'x', mimeType: 'image/png', bytes: 1,
        extractedText: 'Signed, Jane Roe', extractionStatus: 'done', ...times,
      }],
      outlets: [{ id: 'o1', name: 'Roe News', domain: 'roe.example', paywall: false, accuracy: 'high', bias: 'low', oneSided: false, factual: 'high', note: 'Owned by Jane Roe', ...times }],
      pages: [{ id: 'about', draft: { title: 'About', body: 'By Jane Roe', updatedAt: early }, published: { title: 'About', body: 'By the editors', publishedAt: early } }],
    });
    expect(where(searchText(content, { query: 'jane roe' }))).toEqual([
      'topic:alpha:disputed', 'topic:alpha:notes', 'perspective:p1:holder', 'relation:l1:note',
      'attachment:a1:extractedText', 'outlet:o1:note', 'page:about:draft.body',
    ]); // not the URL: "jane-roe" is not "jane roe"
    expect(where(searchText(content, { query: 'jane–roe' }))).toEqual(['reference:r1:url']);
    expect(where(searchText(content, { query: "O'Brien & Co. (again)" }))).toEqual(['topic:alpha:summary']);
  });

  it('counts matches, shows the text around the first, and treats punctuation literally', () => {
    const notes = searchText(snapshot(), { query: 'Jane Roe' }).find((m) => m.field === 'notes')!;
    expect(notes).toMatchObject({ count: 2, snippet: 'Ask Jane Roe. JANE ROE said so.', status: 'published' });
    const long = snapshot();
    long.topics[0]!.summary = `${'a '.repeat(80)}needle${' b'.repeat(80)}`;
    const [hit] = searchText(long, { query: 'needle' });
    expect(hit!.snippet).toMatch(/^….*needle.*…$/);
    expect(hit!.snippet.length).toBeLessThan(140);
    expect(searchText(snapshot(), { query: 'J.ne Roe' })).toEqual([]);
  });

  it('matches separate words on request, and narrows by type and status', () => {
    expect(where(searchText(snapshot(), { query: 'roe jane' }))).toEqual([]);
    expect(where(searchText(snapshot(), { query: 'roe jane', match: 'words', types: ['topic'] }))).toEqual([
      'topic:alpha:sections.0.points.1.text', 'topic:alpha:disputed', 'topic:alpha:notes',
    ]);
    expect(where(searchText(snapshot(), { query: 'npr', status: 'draft' }))).toEqual(['reference:r1:label', 'reference:r1:url']);
    expect(searchText(snapshot(), { query: 'npr', status: 'published' })).toEqual([]);
    expect(searchText(snapshot(), { query: '  ' })).toEqual([]);
  });

  it('searches the default copy of a page nobody has edited, once', () => {
    expect(where(searchText(snapshot(), { query: 'GREED documents', types: ['page'] }))).toEqual(['page:about:published.body']);
  });
});

describe('changesSince', () => {
  it('says what was created, published or only edited, newest first, and leaves older items out', () => {
    const content = snapshot({
      pages: [
        { id: 'about', draft: { title: 'About', body: 'x', updatedAt: early, updatedBy: 'me' }, published: { title: 'About', body: 'x', publishedAt: '2026-12-21T00:00:00.000Z' } },
        { id: 'home', draft: { title: 'Home', body: 'x', updatedAt: early } },
      ],
    });
    content.topics[0] = { ...content.topics[0]!, updatedAt: late };
    content.references.push(
      { id: 'r2', topicId: 'alpha', label: 'New', createdAt: late, updatedAt: '2026-12-22T00:00:00.000Z', publishedAt: '2026-12-22T00:00:00.000Z', status: 'published', updatedBy: 'me' },
      { id: 'r3', topicId: 'alpha', label: 'Withdrawn', createdAt: early, updatedAt: late, publishedAt: late, status: 'draft' },
    );
    expect(changesSince(content, '2026-12-15T00:00:00.000Z').map((c) => [c.type, c.id, c.status, c.changes])).toEqual([
      ['reference', 'r2', 'published', ['created', 'published']],
      ['page', 'about', 'published', ['published']],
      ['topic', 'alpha', 'published', ['updated']],
      ['reference', 'r3', 'draft', ['updated']],
    ]);
    expect(changesSince(content, early).find((c) => c.id === 'home')).toMatchObject({ status: 'draft', changes: ['updated'] });
    expect(changesSince(content, '2027-01-01T00:00:00.000Z')).toEqual([]);
  });
});
