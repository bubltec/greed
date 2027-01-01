import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InMemoryContentStore } from '@greed/domain';
import { InMemoryArchive } from '../archive/archive.js';
import type { ExtractionOutcome, Extractor } from '../archive/extract.js';
import type { BinaryResponse } from '../archive/ingest.js';
import { ContentService } from '../content/content.service.js';
import { dto, pick, requireString } from './args.js';
import { dtoKeys, dtoSchema } from './dto-schema.js';
import { replaceUrls } from './link-tools.js';
import { McpService } from './mcp.service.js';
import { TopicInputDto } from '../content/content.dto.js';

/** The tools called directly (no HTTP), covering the options the end-to-end test doesn't. */
let content: ContentService;
let mcp: McpService;
const run = (name: string, args: Record<string, unknown> = {}) => mcp.call(name, args, 'tester (mcp)') as Promise<any>;

beforeEach(() => {
  content = new ContentService(new InMemoryContentStore());
  mcp = new McpService(content);
});

const topic = (title: string, extra: Record<string, unknown> = {}) => run('create_topic', { title, summary: `${title} summary`, ...extra });

describe('search_topics and find_gaps', () => {
  it('filters by words and kind, caps the limit, and truncates summaries', async () => {
    await topic('Oil money', { tags: ['oil'], summary: 'x'.repeat(500) });
    await topic('Coal orders', { kind: 'organization' });
    await topic('Oil lobby', { kind: 'person', tags: ['Oil'] });
    expect((await run('search_topics')).total).toBe(3);
    expect((await run('search_topics', { query: 'oil' })).total).toBe(2);
    expect((await run('search_topics', { query: 'oil', kind: 'person' })).topics.map((t: { title: string }) => t.title)).toEqual(['Oil lobby']);
    const limited = await run('search_topics', { query: 'oil', limit: 1 });
    expect(limited).toMatchObject({ total: 2 });
    expect(limited.topics).toHaveLength(1);
    expect(limited.topics[0].summary.length).toBeLessThanOrEqual(300);
    expect((await run('search_topics', { limit: 'lots' })).topics).toHaveLength(3); // junk limit falls back to the default
    expect((await run('search_topics', { limit: 0 })).topics).toHaveLength(3);
  });

  it('lists what still needs work, exempting theses from needing sources', async () => {
    const a = await topic('Alpha');
    await topic('Thesis', { kind: 'thesis' });
    await run('add_reference', { topicId: a.id, label: 'NPR' });
    const gaps = await run('find_gaps');
    expect(gaps.sourcesMissingUrl).toEqual([{ topicId: a.id, referenceId: expect.any(String), label: 'NPR' }]);
    expect(gaps.topicsWithoutSources).toEqual([]);
    expect(gaps.topicsWithoutPerspectives.map((t: { id: string }) => t.id)).toEqual([a.id, 'thesis']);
    expect(gaps.topicsWithoutLinks).toHaveLength(2);
    expect(gaps.draftsAwaitingReview).toBe(3);
    expect(gaps.counts).toEqual({ sourcesMissingUrl: 1, attachmentsNeedingText: 0, topicsWithoutPerspectives: 2, topicsWithoutLinks: 2, topicsWithoutSources: 0 });
    expect(gaps.nextOffset).toBeNull();
  });

  it('pages through every topic, with a compact form', async () => {
    for (const t of ['Ant', 'Bee', 'Cat']) await topic(t);
    const first = await run('search_topics', { limit: 2, compact: true });
    expect(first).toMatchObject({ total: 3, offset: 0, nextOffset: 2 });
    expect(first.topics[0]).toEqual({
      id: 'ant', title: 'Ant', kind: 'case', status: 'draft', counts: { references: 0, perspectives: 0, relations: 0 }, updatedAt: expect.any(String),
    });
    const rest = await run('search_topics', { limit: 2, offset: first.nextOffset, compact: true });
    expect(rest).toMatchObject({ total: 3, offset: 2, nextOffset: null });
    expect([...first.topics, ...rest.topics].map((t: { id: string }) => t.id)).toEqual(['ant', 'bee', 'cat']);
    expect(await run('search_topics', { offset: 50 })).toMatchObject({ total: 3, nextOffset: null, topics: [] });
  });

  it('filters topics by status, counts, and links to a hub', async () => {
    const [hub, a, b] = [await topic('Hub'), await topic('Ant'), await topic('Bee')];
    await run('link_topics', { fromId: a.id, toId: hub.id, kind: 'related', note: '' });
    await run('add_reference', { topicId: a.id, label: 'NPR' });
    await run('add_perspective', { topicId: b.id, stance: 'critic', holder: 'X', body: 'Y' });
    await run('publish_topic', { topicId: b.id });
    const found = async (args: Record<string, unknown>) => (await run('search_topics', args)).topics.map((t: { id: string }) => t.id);
    expect(await found({ status: 'published' })).toEqual(['bee']);
    expect(await found({ minReferences: 1 })).toEqual(['ant']);
    expect(await found({ maxReferences: 0, maxPerspectives: 0 })).toEqual(['hub']);
    expect(await found({ minPerspectives: 1 })).toEqual(['bee']);
    expect(await found({ maxRelations: 0 })).toEqual(['bee']);
    expect(await found({ minRelations: 1, maxRelations: 1 })).toEqual(['ant', 'hub']);
    expect(await found({ notLinkedTo: hub.id })).toEqual(['bee']);
    await expect(found({ notLinkedTo: 'nope' })).rejects.toThrow(/No topic/);
    // A filter that can't be read is refused, not dropped: the wrong list would look right.
    await expect(found({ minReferences: '1' })).rejects.toThrow(/whole number/);
    await expect(found({ maxRelations: -1 })).rejects.toThrow(/whole number/);
    await expect(found({ status: 'live' })).rejects.toThrow(/status must be one of/);
  });

  it('returns only the gap lists asked for, by status, a page at a time', async () => {
    for (const t of ['Ant', 'Bee', 'Cat']) await topic(t);
    await run('publish_topic', { topicId: 'ant' });
    const first = await run('find_gaps', { sections: ['topicsWithoutLinks'], limit: 2 });
    expect(Object.keys(first)).toEqual(['draftsAwaitingReview', 'counts', 'nextOffset', 'topicsWithoutLinks']);
    expect(first).toMatchObject({ counts: { topicsWithoutLinks: 3 }, nextOffset: 2 });
    const rest = await run('find_gaps', { sections: ['topicsWithoutLinks'], limit: 2, offset: 2 });
    expect(rest.nextOffset).toBeNull();
    expect([...first.topicsWithoutLinks, ...rest.topicsWithoutLinks]).toHaveLength(3);
    expect((await run('find_gaps', { status: 'published' })).topicsWithoutSources).toEqual([{ id: 'ant', title: 'Ant' }]);
    await expect(run('find_gaps', { sections: ['nope'] })).rejects.toThrow(/sections must be chosen/);
  });
});

describe('search_references', () => {
  const cite = async (topicId: string, label: string, extra: Record<string, unknown> = {}) => (await run('add_reference', { topicId, label, ...extra })).added.id as string;
  const ids = async (args: Record<string, unknown>) => (await run('search_references', args)).references.map((r: { referenceId: string }) => r.referenceId).sort();

  it('finds every citation of an outlet or page, across topics', async () => {
    const [a, b] = [await topic('Alpha'), await topic('Beta')];
    const one = await cite(a.id, 'Sun', { url: 'https://www.washingtonsun.com/x/?utm=1' });
    const two = await cite(b.id, 'Sun again', { url: 'http://washingtonsun.com/x' });
    const sub = await cite(b.id, 'Sun blog', { url: 'https://blog.washingtonsun.com/y' });
    await cite(b.id, 'Lookalike', { url: 'https://notwashingtonsun.com/x' });
    await cite(b.id, 'No link');
    const found = await run('search_references', { domain: 'https://WashingtonSun.com/' });
    expect(found).toMatchObject({ total: 3, topics: 2, nextOffset: null, domains: { 'washingtonsun.com': 2, 'blog.washingtonsun.com': 1 } });
    expect(await ids({ domain: 'washingtonsun.com' })).toEqual([one, two, sub].sort());
    expect(await ids({ url: 'https://washingtonsun.com/x/' })).toEqual([one, two].sort());
    expect(await ids({ topicId: a.id })).toEqual([one]);
    await expect(ids({ url: 'not a url' })).rejects.toThrow(/http\(s\) URL/);
    await expect(ids({ domain: 'nope' })).rejects.toThrow(/Not a domain/);
  });

  it('filters by words, missing fields, paywall, viral claim, status and whether anything cites it', async () => {
    await run('create_outlet', { name: 'CNN', domain: 'cnn.com', paywall: true, accuracy: 'high', bias: 'low', oneSided: false, factual: 'high' });
    const a = await topic('Alpha');
    const full = await cite(a.id, 'NPR', { url: 'https://npr.org/1', excerpt: `He said so. ${'x'.repeat(200)}`, publishedOn: '2026-12-01', note: 'Archived copy' });
    const walled = await cite(a.id, 'CNN', { url: 'https://edition.cnn.com/2' });
    const claim = await cite(a.id, 'Viral post', { viralClaim: true, verdict: 'No record of it' });
    await run('add_points', { topicId: a.id, sectionLabel: 'Facts', points: [{ text: 'One.', refIds: [full] }] });
    await run('add_perspective', { topicId: a.id, stance: 'critic', holder: 'X', body: 'Y', refIds: [walled] });
    await run('set_status', { status: 'published', items: [{ type: 'reference', id: full }] });

    const [row] = (await run('search_references', { query: 'archived SAID' })).references;
    expect(row).toMatchObject({ referenceId: full, topicId: a.id, topicTitle: 'Alpha', status: 'published', cited: true, excerptChars: 212, note: 'Archived copy' });
    expect(row.excerpt).toHaveLength(160);
    expect(await ids({ missing: ['excerpt'] })).toEqual([walled, claim].sort());
    expect(await ids({ missing: ['excerpt', 'url'] })).toEqual([claim]);
    expect(await ids({ paywalled: true })).toEqual([walled]);
    expect(await ids({ paywalled: false })).toEqual([full, claim].sort());
    expect(await ids({ viralClaim: true })).toEqual([claim]);
    expect(await ids({ cited: false })).toEqual([claim]);
    expect(await ids({ status: 'published' })).toEqual([full]);
    expect(await run('search_references', { limit: 1 })).toMatchObject({ total: 3, nextOffset: 1 });
    await expect(ids({ missing: ['label'] })).rejects.toThrow(/missing must be chosen/);
    await expect(ids({ cited: 'yes' })).rejects.toThrow(/true or false/);
  });
});

describe('search_text, list_relations and list_changes', () => {
  it('searches points and notes, one line per field', async () => {
    const a = await topic('Alpha', { notes: 'Call Jane Roe. Jane Roe knows.' });
    await run('add_points', { topicId: a.id, sectionLabel: 'Facts', points: [{ text: 'Jane Roe paid.' }] });
    const found = await run('search_text', { query: 'jane roe' });
    expect(found).toEqual({
      total: 2, offset: 0, nextOffset: null,
      lines: ['alpha | topic:alpha | sections.0.points.0.text | draft | Jane Roe paid.', 'alpha | topic:alpha | notes | draft | Call Jane Roe. Jane Roe knows. (2 matches)'],
    });
    expect((await run('search_text', { query: 'jane roe', types: ['reference'] })).total).toBe(0);
    expect((await run('search_text', { query: 'paid jane', match: 'words' })).total).toBe(1);
    await expect(run('search_text', { query: '  ' })).rejects.toThrow(/query is required/);
    await expect(run('search_text', { query: 'x', match: 'fuzzy' })).rejects.toThrow(/match must be one of/);
    await expect(run('search_text', { query: 'x', types: 'topic' })).rejects.toThrow(/types must be chosen/);
  });

  it('lists links with both ends, and narrows them', async () => {
    const [a, b, c] = [await topic('Ant'), await topic('Bee'), await topic('Cat')];
    await run('link_topics', { fromId: b.id, toId: c.id, kind: 'cause-effect', note: 'Led to it', provenance: 'sourced' });
    await run('link_topics', { fromId: a.id, toId: b.id, kind: 'related', note: '' });
    const all = await run('list_relations');
    expect(all).toMatchObject({ total: 2, nextOffset: null });
    expect(all.relations[1]).toEqual({
      relationId: expect.any(String), from: { id: 'bee', title: 'Bee' }, to: { id: 'cat', title: 'Cat' }, kind: 'cause-effect', provenance: 'sourced', status: 'draft', note: 'Led to it',
    });
    expect((await run('list_relations', { topicId: b.id })).total).toBe(2);
    expect((await run('list_relations', { topicId: a.id })).total).toBe(1);
    expect((await run('list_relations', { kind: 'cause-effect' })).total).toBe(1);
    expect((await run('list_relations', { provenance: 'inferred' })).total).toBe(1);
    expect((await run('list_relations', { status: 'published' })).total).toBe(0);
    await expect(run('list_relations', { topicId: 'nope' })).rejects.toThrow(/No topic/);
  });

  it('lists what changed since a date', async () => {
    const a = await topic('Alpha');
    await run('add_reference', { topicId: a.id, label: 'NPR' });
    await run('publish_topic', { topicId: a.id, includeChildren: false });
    const found = await run('list_changes', { since: '2020-01-01' });
    expect(found).toMatchObject({ since: '2020-01-01T00:00:00.000Z', total: 2, counts: { created: 2, published: 1, updated: 0 } });
    expect((await run('list_changes', { since: '2020-01-01', types: ['topic'] })).changes).toMatchObject([{ type: 'topic', id: a.id, changes: ['created', 'published'] }]);
    expect((await run('list_changes', { since: '2020-01-01', status: 'draft' })).changes).toMatchObject([{ type: 'reference', label: 'NPR' }]);
    expect((await run('list_changes', { since: '2999-01-01T00:00:00Z' })).total).toBe(0);
    await expect(run('list_changes')).rejects.toThrow(/since is required/);
    for (const since of ['last friday', '2026-13-45', '2026']) await expect(run('list_changes', { since })).rejects.toThrow(/since must be/);
  });

  it('are all read-only', () => {
    const tools = mcp.listTools().filter((t) => ['search_references', 'search_text', 'list_relations', 'list_changes'].includes(t.name));
    expect(tools.map((t) => t.annotations)).toEqual(Array.from({ length: 4 }, () => ({ readOnlyHint: true })));
  });
});

describe('list_outlets', () => {
  it('ranks a paywalled outlet last and marks it a hard avoid', async () => {
    await run('create_outlet', { name: 'CNN', domain: 'cnn.com', paywall: true, accuracy: 'high', bias: 'low', oneSided: false, factual: 'high' });
    await run('create_outlet', { name: 'NPR', domain: 'www.npr.org', paywall: false, accuracy: 'high', bias: 'low', oneSided: false, factual: 'high' });
    const listed = await run('list_outlets');
    expect(listed.outlets.map((o: { domain: string; hardAvoid: boolean }) => [o.domain, o.hardAvoid])).toEqual([
      ['npr.org', false],
      ['cnn.com', true],
    ]);
  });
});

describe('add_points', () => {
  it('appends to an existing section or creates one, keeping the topic’s other fields', async () => {
    const a = await topic('Alpha', { tags: ['x'] });
    const ref = (await run('add_reference', { topicId: a.id, label: 'NPR' })).added.id;
    await run('add_points', { topicId: a.id, sectionLabel: 'Facts', points: [{ text: 'One.', refIds: [ref] }] });
    const second = await run('add_points', { topicId: a.id, sectionLabel: 'Facts', points: [{ text: 'Two.' }] });
    expect(second.sections).toEqual([{ label: 'Facts', points: 2 }]);
    const other = await run('add_points', { topicId: a.id, sectionLabel: 'Context', points: [{ text: 'Three.' }] });
    expect(other.sections).toEqual([{ label: 'Facts', points: 2 }, { label: 'Context', points: 1 }]);
    const full = await run('get_topic', { id: a.id });
    expect(full.topic).toMatchObject({ tags: ['x'], status: 'draft' });
    expect(full.topic.sections[0].points[0].refIds).toEqual([ref]);
    expect(full.topic.sections[0].points[1].refIds).toEqual([]);
  });

  it('refuses an empty or missing points list', async () => {
    const a = await topic('Alpha');
    await expect(run('add_points', { topicId: a.id, sectionLabel: 'S', points: [] })).rejects.toThrow(/must not be empty/);
    await expect(run('add_points', { topicId: a.id, sectionLabel: 'S' })).rejects.toThrow(/must not be empty/);
    await expect(run('add_points', { topicId: 'nope', sectionLabel: 'S', points: [{ text: 'x' }] })).rejects.toThrow(/No topic/);
  });
});

describe('audit_content and apply_audit_fixes', () => {
  it('returns one compact line per issue, pages, and scopes by ids and codes', async () => {
    const a = await topic('Alpha &amp; Omega', { summary: 'Tom &amp; Jerry  did it.', tags: ['oil&amp;gas'] });
    await topic('Beta', { summary: 'Clean.' });
    await run('add_points', { topicId: a.id, sectionLabel: 'Facts', points: [{ text: 'Trumpâ€™s claim.' }] });

    const report = await run('audit_content', { categories: ['text'] });
    expect(report.scanned.topics).toBe(2);
    expect(report.total).toBeGreaterThanOrEqual(4);
    expect(report.counts.ENC_HTML_ENTITY).toBeGreaterThanOrEqual(2);
    expect(report.lines.join('\n')).toContain('MOJIBAKE');
    for (const line of report.lines) expect(line).toMatch(/^[^|]+\| (topic|reference|perspective|relation|outlet|page):/);

    const paged = await run('audit_content', { categories: ['text'], limit: 1 });
    expect(paged.lines).toHaveLength(1);
    expect(paged.nextOffset).toBe(1);
    const rest = await run('audit_content', { categories: ['text'], limit: 1, offset: paged.nextOffset });
    expect(rest.lines[0]).not.toBe(paged.lines[0]);

    const scoped = await run('audit_content', { ids: [a.id], categories: ['text'] });
    expect(scoped.lines.every((l: string) => l.startsWith(`${a.id} |`))).toBe(true);
    expect((await run('audit_content', { ids: ['nope'] })).total).toBe(0);
    expect((await run('audit_content', { codes: ['MOJIBAKE'] })).lines).toHaveLength(1);
    expect((await run('audit_content', { status: 'published', categories: ['text'] })).total).toBe(0);
  });

  it('applies only high-confidence text repairs, preserving status, and is idempotent', async () => {
    const a = await topic('Alpha &amp; Omega', { summary: 'Tom &amp; Jerry  did it.', tags: ['oil&amp;gas'] });
    const ref = (await run('add_reference', { topicId: a.id, label: 'NPR', excerpt: 'the \\"quote\\" from cafÃ©' })).added;
    await run('add_points', { topicId: a.id, sectionLabel: 'Facts', points: [{ text: 'Uncited and â€œdirtyâ€ point.' }] });
    await run('publish_topic', { topicId: a.id });

    const applied = await run('apply_audit_fixes', { ids: [a.id] });
    expect(applied.fixed.length).toBeGreaterThanOrEqual(4);
    expect(applied.skipped).toEqual([]);
    expect(applied.remainingFixable).toBe(0);

    const full = await run('get_topic', { id: a.id });
    expect(full.topic).toMatchObject({ title: 'Alpha & Omega', summary: 'Tom & Jerry did it.', tags: ['oil&gas'], status: 'published' });
    expect(full.topic.sections[0].points[0].text).toBe('Uncited and “dirty” point.');
    expect(full.references[0]).toMatchObject({ id: ref.id, excerpt: 'the "quote" from café', status: 'published' });

    // Structure findings are reported, never auto-fixed.
    const structure = await run('audit_content', { ids: [a.id], categories: ['structure'] });
    expect(structure.lines.join('\n')).toContain('POINT_NO_CITATION');
    expect(await run('apply_audit_fixes', { ids: [a.id] })).toMatchObject({ fixed: [], remainingFixable: 0 });
  });

  it('repairs relation notes, outlet notes and page working copies, honoring the field limit', async () => {
    const a = await topic('Alpha');
    const b = await topic('Beta');
    await run('link_topics', { fromId: a.id, toId: b.id, kind: 'related', note: 'cafÃ©  link' });
    await run('create_outlet', { name: 'NPR', domain: 'npr.org', paywall: false, accuracy: 'high', bias: 'low', oneSided: false, factual: 'high', note: 'solid  outlet' });
    await run('update_page', { id: 'home', body: 'Body &amp; soul\\ntext' });

    const one = await run('apply_audit_fixes', { limit: 1 });
    expect(one.fixed).toHaveLength(1);
    const rest = await run('apply_audit_fixes', {});
    expect(one.fixed.join('\n') + rest.fixed.join('\n')).toContain('relation:');
    expect(rest.fixed.join('\n')).toContain('outlet:');
    expect(rest.fixed.join('\n')).toContain('page:home');
    expect(rest.remainingFixable).toBe(0);
    expect((await run('get_topic', { id: a.id })).related[0].relation.note).toBe('café link');
    expect((await run('get_page', { id: 'home' })).body).toBe('Body & soul\ntext');
    expect((await run('list_outlets')).outlets[0].note).toBe('solid outlet');
  });

  it('rejects malformed audit arguments', async () => {
    await expect(run('audit_content', { status: 'live' })).rejects.toThrow(/status must be/);
    await expect(run('audit_content', { categories: ['bogus'] })).rejects.toThrow(/categories must be/);
    await expect(run('audit_content', { codes: ['NOPE'] })).rejects.toThrow(/codes must be/);
    await expect(run('audit_content', { ids: 'alpha' })).rejects.toThrow(/ids must be/);
    await expect(run('audit_content', { ids: [''] })).rejects.toThrow(/ids must be/);
    await expect(run('apply_audit_fixes', { staleDays: 'soon' })).resolves.toBeDefined(); // junk numbers fall back, never crash
  });
});

describe('audit_links', () => {
  let asked: string[];
  let answers: Record<string, { status: number; location?: string } | Error>;
  let links: McpService;
  const check = (args: Record<string, unknown> = {}) => links.call('audit_links', args, 'tester (mcp)') as Promise<any>;

  beforeEach(() => {
    asked = [];
    answers = {};
    links = new McpService(content, undefined, undefined, undefined, async (url) => {
      asked.push(url.href);
      const answer = answers[url.href] ?? { status: 200 };
      if (answer instanceof Error) throw answer;
      return answer;
    });
  });

  const cite = async (topicId: string, label: string, url?: string, extra: Record<string, unknown> = {}) =>
    (await run('add_reference', { topicId, label, ...(url ? { url } : {}), ...extra })).added.id as string;

  it('reports one line per problem, counts the healthy ones, and requests each distinct URL once', async () => {
    const a = await topic('Alpha');
    const b = await topic('Beta');
    const dead = await cite(a.id, 'Dead page', 'https://example.com/dead');
    const dup = await cite(b.id, 'Same dead page', 'https://example.com/dead');
    await cite(a.id, 'Fine', 'https://example.com/fine');
    await cite(a.id, 'No link yet');
    const moved = await cite(b.id, 'Moved', 'https://example.com/old');
    answers = {
      'https://example.com/dead': { status: 404 },
      'https://example.com/old': { status: 301, location: '/new' },
      'https://example.com/new': { status: 200 },
    };

    const report = await check();
    expect(report).toMatchObject({ checked: 3, totalUrls: 3, healthy: 1, nextOffset: null, counts: { LINK_BROKEN: 2, LINK_MOVED: 1 } });
    expect(report.lines).toEqual([
      `${a.id} | reference:${dead} | LINK_BROKEN high | 404 | https://example.com/dead`,
      `${b.id} | reference:${dup} | LINK_BROKEN high | 404 | https://example.com/dead`,
      `${b.id} | reference:${moved} | LINK_MOVED high | permanent redirect | https://example.com/old → https://example.com/new`,
    ]);
    expect(asked.filter((u) => u === 'https://example.com/dead')).toHaveLength(1);
  });

  it('only ever requests URLs already on a reference, never one the caller supplies', async () => {
    const a = await topic('Alpha');
    await cite(a.id, 'Fine', 'https://example.com/fine');
    await expect(check({ url: 'http://169.254.169.254/' })).resolves.toBeDefined(); // ignored: not a parameter
    expect(asked).toEqual(['https://example.com/fine']);
    expect(Object.keys((links.listTools().find((t) => t.name === 'audit_links')!.inputSchema as { properties: object }).properties)).not.toContain('url');
  });

  it('refuses to dial a cited address on a private network', async () => {
    const a = await topic('Alpha');
    await cite(a.id, 'Metadata', 'http://169.254.169.254/latest/meta-data');
    const report = await check();
    expect(report.lines[0]).toContain('LINK_UNCHECKED low | link points at a non-public address');
    expect(asked).toEqual([]);
  });

  it('scopes by topic and status, filters by code, and pages with nextOffset', async () => {
    const a = await topic('Alpha');
    const b = await topic('Beta');
    for (let i = 0; i < 3; i++) await cite(a.id, `A${i}`, `https://example.com/a${i}`);
    await cite(b.id, 'B', 'https://example.com/b', { status: 'draft' });
    answers = { 'https://example.com/a1': { status: 404 }, 'https://example.com/b': { status: 404 } };

    const first = await check({ ids: [a.id], limit: 2 });
    expect(first).toMatchObject({ checked: 2, totalUrls: 3, offset: 0, nextOffset: 2 });
    const rest = await check({ ids: [a.id], limit: 2, offset: 2 });
    expect(rest).toMatchObject({ checked: 1, offset: 2, nextOffset: null });
    // Across the pages every link is checked exactly once: two healthy, one broken.
    expect(first.healthy + rest.healthy).toBe(2);
    expect((first.counts.LINK_BROKEN ?? 0) + (rest.counts.LINK_BROKEN ?? 0)).toBe(1);
    expect(first.lines.concat(rest.lines).filter((l: string) => l.includes('example.com/a1'))).toHaveLength(1);

    expect((await check({ ids: [b.id] })).counts).toEqual({ LINK_BROKEN: 1 });
    await run('publish_topic', { topicId: a.id });
    expect((await check({ status: 'published' })).totalUrls).toBe(3);
    expect((await check({ status: 'draft' })).totalUrls).toBe(1);
    const onlyMoved = await check({ codes: ['LINK_MOVED'] });
    expect(onlyMoved.lines).toEqual([]);
    expect(onlyMoved.counts).toEqual({ LINK_BROKEN: 2 }); // counts show everything found; lines are filtered
  });

  it('rechecks only what is new or changed, or one site', async () => {
    const a = await topic('Alpha');
    await cite(a.id, 'Senate', 'https://www.epw.senate.gov/x');
    await cite(a.id, 'Other', 'https://example.com/x');
    expect((await check({ domain: 'senate.gov' })).totalUrls).toBe(1);
    expect(asked).toEqual(['https://www.epw.senate.gov/x']);
    expect((await check({ since: '2020-01-01' })).totalUrls).toBe(2);
    expect((await check({ since: '2999-01-01' })).totalUrls).toBe(0);
    await expect(check({ since: 'friday' })).rejects.toThrow(/since must be/);
  });

  it('flags a cited paywalled outlet without requesting it', async () => {
    await run('create_outlet', { name: 'The Times', domain: 'nytimes.com', paywall: true, accuracy: 'high', bias: 'low', oneSided: false, factual: 'high' });
    const a = await topic('Alpha');
    await cite(a.id, 'Times story', 'https://www.nytimes.com/2026/story');
    expect((await check()).lines[0]).toContain('LINK_PAYWALLED medium');
    expect(asked).toEqual([]);
  });

  it('turns a failing server into a finding rather than an error, and rejects bad arguments', async () => {
    const a = await topic('Alpha');
    await cite(a.id, 'Down', 'https://example.com/down');
    answers = { 'https://example.com/down': Object.assign(new Error('x'), { code: 'ETIMEDOUT' }) };
    expect((await check()).lines[0]).toContain('LINK_ERROR medium | timed out');
    await expect(check({ status: 'live' })).rejects.toThrow(/status must be/);
    await expect(check({ codes: ['LINK_NOPE'] })).rejects.toThrow(/codes must be chosen/);
    await expect(check({ codes: 'LINK_BROKEN' })).rejects.toThrow(/codes must be chosen/);
    await expect(check({ ids: [''] })).rejects.toThrow(/ids must be/);
    await expect(check({ ids: 'alpha' })).rejects.toThrow(/ids must be/);
    expect((await check({ limit: 'many', offset: -5 })).offset).toBe(0); // junk numbers fall back
  });

  describe('remembers each check', () => {
    afterEach(() => vi.useRealTimers());
    const sources = (args: Record<string, unknown> = {}) => links.call('search_references', args, 'tester (mcp)') as Promise<any>;

    it('so a recheck asks only for links that are new, changed or overdue, page after page', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-09-01T09:00:00Z') });
      const a = await topic('Alpha');
      const refs = [];
      for (let i = 0; i < 5; i++) refs.push(await cite(a.id, `S${i}`, `https://example.com/${i}`));
      const overdue = { notCheckedSince: '2026-09-01', limit: 2 };
      // The same call, following nextOffset, reaches every link once although checked ones drop out of the list.
      const pages = [await check(overdue)];
      while (pages.at(-1).nextOffset !== null) pages.push(await check({ ...overdue, offset: pages.at(-1).nextOffset }));
      expect(pages.map((p) => [p.checked, p.totalUrls])).toEqual([[2, 5], [2, 3], [1, 1]]);
      expect([...asked].sort()).toEqual([0, 1, 2, 3, 4].map((i) => `https://example.com/${i}`));

      vi.setSystemTime(new Date('2026-09-08T09:00:00Z'));
      asked.length = 0;
      await run('update_reference', { topicId: a.id, referenceId: refs[0], url: 'https://example.com/changed' });
      await run('update_reference', { topicId: a.id, referenceId: refs[1], label: 'Renamed' }); // same address: still checked
      expect(await check({ notCheckedSince: '2026-09-01' })).toMatchObject({ checked: 1, nextOffset: null });
      expect(asked).toEqual(['https://example.com/changed']);
      expect((await check({ notCheckedSince: '2026-09-08' })).checked).toBe(4);
      await expect(check({ notCheckedSince: '2026-10-01' })).rejects.toThrow(/future/);
      await expect(check({ notCheckedSince: 'friday' })).rejects.toThrow(/notCheckedSince must be/);
    });

    it('without touching the source, and shows it in search_references', async () => {
      const a = await topic('Alpha');
      const dead = await cite(a.id, 'Dead', 'https://example.com/dead');
      const moved = await cite(a.id, 'Moved', 'https://example.com/old');
      const fine = await cite(a.id, 'Fine', 'https://example.com/fine');
      await cite(a.id, 'No link');
      await run('publish_topic', { topicId: a.id });
      const before = (await content.index(true)).snapshot.references;
      const ids = async (...linkState: string[]) => (await sources({ linkState })).references.map((r: { referenceId: string }) => r.referenceId).sort();
      expect(await ids('LINK_NEVER_CHECKED')).toEqual([dead, moved, fine].sort());

      answers = { 'https://example.com/dead': { status: 404 }, 'https://example.com/old': { status: 301, location: '/new' } };
      await check();
      expect((await content.index(true)).snapshot.references).toEqual(before);
      expect(await ids('LINK_NEVER_CHECKED')).toEqual([]);
      expect(await ids('LINK_BROKEN', 'LINK_MOVED')).toEqual([dead, moved].sort());
      const shown = Object.fromEntries((await sources()).references.map((r: { label: string }) => [r.label, r]));
      expect(shown.Dead).toMatchObject({ linkState: 'LINK_BROKEN', lastChecked: expect.stringMatching(/^\d{4}-/) });
      expect(shown.Moved).toMatchObject({ linkState: 'LINK_MOVED', movedTo: 'https://example.com/new' });
      expect(shown.Fine).toMatchObject({ linkState: 'LINK_OK' });
      expect(shown['No link']).not.toHaveProperty('linkState');
      await expect(sources({ linkState: ['dead'] })).rejects.toThrow(/linkState must be chosen/);
    });
  });

  it('does not claim to be read-only, and reports an empty record cleanly', async () => {
    const def = links.listTools().find((t) => t.name === 'audit_links')!;
    expect(def.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, openWorldHint: true });
    expect(await check()).toEqual({ checked: 0, totalUrls: 0, healthy: 0, counts: {}, offset: 0, nextOffset: null, lines: [] });
  });
});

describe('replace_urls', () => {
  const dead = 'https://epw.example.gov/dead';
  const fresh = 'https://archive.example.org/epw';
  const replace = (args: Record<string, unknown>) => run('replace_urls', args);
  const cite = async (topicId: string, label: string, url: string) => (await run('add_reference', { topicId, label, url, excerpt: 'Words.' })).added.id as string;
  const urls = async (published = false) => {
    const index = await content.index(true);
    return Object.fromEntries((published ? index.published() : index).snapshot.references.map((r) => [r.label, r.url]));
  };

  it('lists what would change, then fixes one dead link on every topic that cites it', async () => {
    const [a, b] = [await topic('Alpha'), await topic('Beta')];
    const first = await cite(a.id, 'EPW', dead);
    const second = await cite(b.id, 'Senate', dead);
    await cite(b.id, 'Other', 'https://epw.example.gov/dead/other');
    await run('publish_topic', { topicId: a.id });
    const lines = [`${a.id} | reference:${first} | published | ${dead} → ${fresh}`, `${b.id} | reference:${second} | draft | ${dead} → ${fresh}`];
    const replacements = [{ from: dead, to: fresh }, { from: 'https://nobody.example.com', to: fresh }];

    expect(await replace({ replacements })).toEqual({ applied: false, total: 2, offset: 0, nextOffset: null, lines, unmatched: ['https://nobody.example.com'] });
    expect((await urls()).EPW).toBe(dead);

    expect(await replace({ replacements, apply: true })).toEqual({
      applied: true, total: 2, replaced: lines, waitingForReview: 1, skipped: [], remaining: 0, unmatched: ['https://nobody.example.com'],
    });
    expect(await urls()).toEqual({ EPW: fresh, Senate: fresh, Other: 'https://epw.example.gov/dead/other' });
    // Readers keep the old address on the published topic until the edit is published, and nothing else changed.
    expect(await urls(true)).toEqual({ EPW: dead });
    expect((await run('compare_to_live')).items).toMatchObject([{ id: first, changes: [{ field: 'url', live: dead, edited: fresh }] }]);
    expect((await content.find('reference', first)).excerpt).toBe('Words.');
    expect(await replace({ replacements, apply: true })).toMatchObject({ total: 0, replaced: [], remaining: 0 });
  });

  it('moves a whole site, within the topics and status asked for', async () => {
    const [a, b] = [await topic('Alpha'), await topic('Beta')];
    await cite(a.id, 'One', 'https://old.example.gov/news/1');
    await cite(b.id, 'Two', 'https://old.example.gov/news/2?p=3');
    await cite(b.id, 'Lookalike', 'https://old.example.gov.example.com/news/2');
    const move = { replacements: [{ from: 'https://old.example.gov/', to: 'https://new.example.gov' }], match: 'prefix' };
    expect(await replace({ ...move, status: 'published' })).toMatchObject({ total: 0 });
    expect(await replace({ ...move, ids: [a.id], apply: true })).toMatchObject({ replaced: [expect.stringContaining('/news/1')] });
    expect(await replace({ ...move, apply: true })).toMatchObject({ total: 1, remaining: 0 });
    expect(await urls()).toEqual({ One: 'https://new.example.gov/news/1', Two: 'https://new.example.gov/news/2?p=3', Lookalike: 'https://old.example.gov.example.com/news/2' });
  });

  it('continues a long list on the next call, whether the limit or the time ran out', async () => {
    const a = await topic('Alpha');
    for (let i = 0; i < 4; i++) await cite(a.id, `S${i}`, dead);
    const args = { replacements: [{ from: dead, to: fresh }], apply: true };
    expect(await replace({ ...args, apply: false, limit: 3 })).toMatchObject({ total: 4, nextOffset: 3 });
    expect(await replace({ ...args, limit: 1 })).toMatchObject({ total: 4, remaining: 3 });
    let clock = 0;
    expect(await replaceUrls(content, args, 'tester', () => (clock += 8_000))).toMatchObject({ total: 3, replaced: [expect.any(String), expect.any(String)], remaining: 1 });
    expect(await replace(args)).toMatchObject({ total: 1, remaining: 0 });
    expect(new Set(Object.values(await urls()))).toEqual(new Set([fresh]));
  });

  it('reports an item that cannot take the address and carries on with the rest', async () => {
    const a = await topic('Alpha');
    await cite(a.id, 'Good', 'https://example.com/good');
    await cite(a.id, 'Bad', 'https://example.com/bad');
    const report = await replace({ apply: true, replacements: [{ from: 'https://example.com/bad', to: 'https://localhost/x' }, { from: 'https://example.com/good', to: fresh }] });
    expect(report.skipped).toEqual([expect.stringMatching(/bad → .*url must be a URL/)]);
    expect(report).toMatchObject({ replaced: [expect.stringContaining('/good')], remaining: 0 });
    expect(await urls()).toEqual({ Good: fresh, Bad: 'https://example.com/bad' });
  });

  it('refuses a list it could not apply safely, before changing anything', async () => {
    const one = (from: unknown, to: unknown, match = 'exact') => replace({ replacements: [{ from, to }], match, apply: true });
    await expect(replace({})).rejects.toThrow(/1 to 50/);
    await expect(replace({ replacements: [] })).rejects.toThrow(/1 to 50/);
    await expect(replace({ replacements: [null] })).rejects.toThrow(/needs a from and a to/);
    await expect(one('', fresh)).rejects.toThrow(/needs a from/);
    await expect(one(dead, 'javascript:alert(1)')).rejects.toThrow(/not an http/);
    await expect(one(dead, dead)).rejects.toThrow(/itself be replaced/);
    // Repeating this one would add /archive every time.
    await expect(one('https://a.gov/x', 'https://a.gov/x/archive', 'prefix')).rejects.toThrow(/itself be replaced/);
    await expect(replace({ replacements: [{ from: dead, to: fresh }, { from: fresh, to: 'https://c.gov' }] })).rejects.toThrow(/itself be replaced/);
    await expect(replace({ replacements: [{ from: dead, to: fresh }, { from: dead, to: 'https://c.gov' }] })).rejects.toThrow(/listed twice/);
    await expect(one(dead, fresh, 'regex')).rejects.toThrow(/match must be/);
    await expect(replace({ replacements: [{ from: dead, to: fresh }], apply: 'yes' })).rejects.toThrow(/apply must be/);
  });
});

describe('attach_document and attachment tools', () => {
  const pdf = new TextEncoder().encode('%PDF-1.7 signed addendum');
  const sha = createHash('sha256').update(pdf).digest('hex');
  let archive: InMemoryArchive;
  let fetched: string[];
  let reply: BinaryResponse;
  let tools: McpService;
  const call = (name: string, args: Record<string, unknown> = {}) => tools.call(name, args, 'tester (mcp)') as Promise<any>;

  beforeEach(async () => {
    archive = new InMemoryArchive();
    fetched = [];
    reply = { status: 200, headers: { 'content-type': 'application/pdf' }, bytes: pdf };
    tools = new McpService(content, archive, async (url) => (fetched.push(url), reply));
    await run('create_outlet', { name: 'Justice Dept', domain: 'justice.gov', paywall: false, accuracy: 'high', bias: 'low', oneSided: false, factual: 'high' });
    await run('set_status', { status: 'published', items: [{ type: 'outlet', id: 'justice-gov' }] });
  });

  const setup = async () => {
    const a = await topic('Alpha');
    const ref = (await run('add_reference', { topicId: a.id, label: 'DOJ addendum' })).added.id;
    return { a, ref };
  };
  const attach = (referenceId: string, over: Record<string, unknown> = {}) =>
    call('attach_document', { referenceId, url: 'https://www.justice.gov/media/addendum.pdf', caption: 'Signed addendum', altText: 'A signed page', capturedAt: '2026-10-01', ...over });

  it('archives the file, hashes it, and creates a draft attachment from what the server saw', async () => {
    const { a, ref } = await setup();
    const done = await attach(ref);
    expect(fetched).toEqual(['https://www.justice.gov/media/addendum.pdf']);
    expect(done.added).toMatchObject({ sha256: sha, mimeType: 'application/pdf', bytes: pdf.byteLength, extraction: 'pending' });
    expect(done.attachments).toEqual([{ id: done.added.id, referenceId: ref, kind: 'primary-document', caption: 'Signed addendum', extraction: 'pending', status: 'draft' }]);
    expect(archive.files.get(`attachments/${sha}`)).toBeDefined();
    const stored = (await run('get_topic', { id: a.id })).attachments[0];
    expect(stored).toMatchObject({ sha256: sha, sourceUrl: 'https://www.justice.gov/media/addendum.pdf', capturedAt: '2026-10-01', altText: 'A signed page', status: 'draft' });
    expect((await run('list_drafts')).drafts.some((d: { type: string }) => d.type === 'attachment')).toBe(true);
    expect((await run('find_gaps')).attachmentsNeedingText).toEqual([{ topicId: a.id, attachmentId: done.added.id, caption: 'Signed addendum', extraction: 'pending' }]);
  });

  it('reads a plain-text file immediately, takes a kind, and defaults the capture date to today', async () => {
    const { ref } = await setup();
    reply = { status: 200, headers: { 'content-type': 'text/plain' }, bytes: new TextEncoder().encode('Exact words.') };
    const done = await attach(ref, { kind: 'chart', capturedAt: undefined });
    expect(done.added.extraction).toBe('done');
    expect(done.attachments[0]).toMatchObject({ kind: 'chart', extraction: 'done' });
    expect((await run('find_gaps')).attachmentsNeedingText).toEqual([]);
  });

  it('refuses before any fetch: unknown reference, viral claim, untrusted host, bad arguments', async () => {
    const { a, ref } = await setup();
    const viral = (await run('add_reference', { topicId: a.id, label: 'Viral post', viralClaim: true, verdict: 'False.' })).references.find((r: { label: string }) => r.label === 'Viral post').id;
    await expect(attach('ref_nope')).rejects.toThrow(/No reference/);
    await expect(attach(viral)).rejects.toThrow(/never attached/);
    await expect(attach(ref, { url: 'https://example.com/a.pdf' })).rejects.toThrow(/not a trusted source/);
    await expect(attach(ref, { url: 'http://justice.gov/a.pdf' })).rejects.toThrow(/https/);
    await expect(attach(ref, { kind: 'screenshot' })).rejects.toThrow(/kind/);
    await expect(attach(ref, { caption: '' })).rejects.toThrow(/caption/);
    await expect(attach(ref, { altText: undefined })).rejects.toThrow(/altText is required/);
    await expect(attach(ref, { capturedAt: 'yesterday' })).rejects.toThrow(/YYYY-MM-DD/);
    expect(fetched).toEqual([]);
    expect(archive.files.size).toBe(0);
  });

  it('refuses a file that fails the fetch checks, and the same file twice on one reference', async () => {
    const { ref } = await setup();
    reply = { status: 200, headers: { 'content-type': 'text/html' }, bytes: pdf };
    await expect(attach(ref)).rejects.toThrow(/cannot be archived/);
    reply = { status: 200, headers: { 'content-type': 'application/pdf' }, bytes: pdf };
    await attach(ref);
    await expect(attach(ref)).rejects.toThrow(/already attached/);
    expect((await run('find_gaps')).attachmentsNeedingText).toHaveLength(1);
  });

  it('says so when this stage has no archive', async () => {
    const { ref } = await setup();
    const bare = new McpService(content);
    await expect(bare.call('attach_document', { referenceId: ref, url: 'https://justice.gov/a.pdf', caption: 'c', altText: 'a' }, 'tester')).rejects.toThrow(/not configured/);
  });

  it('audits attachments: fixes a damaged caption, only reports damaged extracted text, and flags a draft on a published topic', async () => {
    const { a, ref } = await setup();
    const id = (await attach(ref)).added.id;
    await call('update_attachment', { topicId: a.id, attachmentId: id, caption: 'Tom &amp; Jerry order', extractedText: 'Order &amp; terms' });
    await run('set_status', { status: 'published', items: [{ type: 'topic', id: a.id }] });

    const report = await run('audit_content', { ids: [a.id] });
    expect(report.lines.some((l: string) => l.includes(`attachment:${id} | caption | ENC_HTML_ENTITY high`))).toBe(true);
    expect(report.lines.some((l: string) => l.includes(`attachment:${id} | extractedText | ENC_HTML_ENTITY`) && !l.includes('→'))).toBe(true);

    const applied = await run('apply_audit_fixes', { ids: [a.id] });
    expect(applied.fixed.filter((l: string) => l.includes(`attachment:${id}`))).toHaveLength(1);
    const stored = (await run('get_topic', { id: a.id })).attachments[0];
    expect(stored).toMatchObject({ caption: 'Tom & Jerry order', extractedText: 'Order &amp; terms', sha256: sha });
  });

  describe('with text extraction', () => {
    let outcome: ExtractionOutcome;
    let reads: number;
    let ocr: McpService;
    const extractor: Extractor = {
      configured: () => true,
      read: async () => {
        reads++;
        return outcome;
      },
    };
    const extract = (args: Record<string, unknown>) => ocr.call('extract_attachment_text', args, 'tester (mcp)') as Promise<any>;
    const attachWith = async (service: McpService) => {
      const { a, ref } = await setup();
      const done = (await service.call('attach_document', { referenceId: ref, url: 'https://www.justice.gov/media/addendum.pdf', caption: 'Signed addendum', altText: 'A signed page' }, 'tester (mcp)')) as any;
      return { a, id: done.added.id as string, done };
    };

    beforeEach(() => {
      reads = 0;
      outcome = { extractionStatus: 'done', extractedText: 'Continue the order.', note: 'check it' };
      ocr = new McpService(content, archive, async (url) => (fetched.push(url), reply), extractor);
    });

    it('reads a scan on attach, and hands back the caution', async () => {
      const { a, done } = await attachWith(ocr);
      expect(done.added).toMatchObject({ extraction: 'done', note: 'check it' });
      expect((await run('get_topic', { id: a.id })).attachments[0]).toMatchObject({ extractedText: 'Continue the order.', extractionStatus: 'done' });
      expect((await run('find_gaps')).attachmentsNeedingText).toEqual([]);
    });

    it('keeps the file and lists it as a gap when extraction fails, then retries from the archive without fetching', async () => {
      outcome = { extractionStatus: 'failed', note: 'throttled' };
      const { a, id } = await attachWith(ocr);
      expect((await run('find_gaps')).attachmentsNeedingText).toEqual([{ topicId: a.id, attachmentId: id, caption: 'Signed addendum', extraction: 'failed' }]);
      expect(fetched).toHaveLength(1);

      outcome = { extractionStatus: 'done', extractedText: 'Continue the order.' };
      expect(await extract({ attachmentId: id })).toEqual({ attachmentId: id, extraction: 'done', characters: 19, note: undefined });
      expect(fetched).toHaveLength(1);
      expect((await run('get_topic', { id: a.id })).attachments[0]).toMatchObject({ extractionStatus: 'done', extractedText: 'Continue the order.', sha256: sha });
      expect((await run('find_gaps')).attachmentsNeedingText).toEqual([]);
    });

    it('leaves the row alone when the answer is no different, and records a new failure', async () => {
      outcome = { extractionStatus: 'pending', note: 'No text was found in the file' };
      const { a, id } = await attachWith(ocr);
      expect(await extract({ attachmentId: id })).toMatchObject({ extraction: 'pending', characters: 0, note: /No text/ });
      outcome = { extractionStatus: 'failed', note: 'down' };
      await extract({ attachmentId: id });
      expect((await run('get_topic', { id: a.id })).attachments[0]).toMatchObject({ extractionStatus: 'failed' });
    });

    it('will not replace text that is there unless told to, and a human transcription survives', async () => {
      const { a, id } = await attachWith(ocr);
      await call('update_attachment', { topicId: a.id, attachmentId: id, extractedText: 'Typed by hand.' });
      const before = reads;
      await expect(extract({ attachmentId: id })).rejects.toThrow(/already has text/);
      expect(reads).toBe(before);
      outcome = { extractionStatus: 'done', extractedText: 'Machine reading.' };
      await extract({ attachmentId: id, overwrite: true });
      expect((await run('get_topic', { id: a.id })).attachments[0]).toMatchObject({ extractedText: 'Machine reading.' });
      await expect(extract({ attachmentId: id, overwrite: 'yes' })).rejects.toThrow(/overwrite must be true or false/);
    });

    it('refuses an unknown attachment, a missing archive copy, and a stage without extraction', async () => {
      await expect(extract({ attachmentId: 'att_nope' })).rejects.toThrow(/No attachment/);
      await expect(extract({})).rejects.toThrow(/attachmentId is required/);
      const { id } = await attachWith(tools);
      await expect(call('extract_attachment_text', { attachmentId: id })).rejects.toThrow(/not configured/);
      archive.files.clear();
      await expect(extract({ attachmentId: id })).rejects.toThrow(/archived file was not found/);
    });
  });

  it('edits only the human fields through update_attachment, and a transcription finishes the extraction', async () => {
    const { a, ref } = await setup();
    const id = (await attach(ref)).added.id;
    const schema = tools.listTools().find((t) => t.name === 'update_attachment')!.inputSchema as { properties: Record<string, unknown>; required: string[] };
    expect(schema.required).toEqual(['topicId', 'attachmentId']);
    for (const owned of ['sha256', 'mimeType', 'bytes', 'capturedAt', 'sourceUrl', 'status', 'id']) expect(schema.properties).not.toHaveProperty(owned);
    expect(tools.listTools().map((t) => t.name)).not.toContain('create_attachment');

    // A forged hash is ignored: the tool never offered it.
    const edited = await call('update_attachment', { topicId: a.id, attachmentId: id, caption: 'Retitled', extractedText: 'The addendum reads: continue.', sha256: 'f'.repeat(64) });
    expect(edited.attachments[0]).toMatchObject({ caption: 'Retitled', extraction: 'done' });
    expect((await run('get_topic', { id: a.id })).attachments[0]).toMatchObject({ sha256: sha, altText: 'A signed page', extractedText: 'The addendum reads: continue.' });
    expect((await run('find_gaps')).attachmentsNeedingText).toEqual([]);
    await expect(call('update_attachment', { topicId: a.id, attachmentId: id, kind: 'screenshot' })).rejects.toThrow(/kind/);
    await expect(call('update_attachment', { topicId: a.id, attachmentId: 'nope', caption: 'x' })).rejects.toThrow(/No attachment/);
  });

  it('is a draft you can delete with delete_draft, and goes when its reference does; the archived file stays', async () => {
    const { a, ref } = await setup();
    const first = (await attach(ref)).added.id;
    expect(await call('delete_draft', { type: 'attachment', id: first })).toEqual({ deleted: first, type: 'attachment' });
    expect((await run('get_topic', { id: a.id })).attachments).toEqual([]);

    await attach(ref);
    await call('delete_draft', { type: 'reference', id: ref });
    expect((await run('get_topic', { id: a.id })).attachments).toEqual([]);
    expect(archive.files.has(`attachments/${sha}`)).toBe(true);
  });

  it('publishes with its topic, and shows on the public topic only then', async () => {
    const { a, ref } = await setup();
    await attach(ref);
    const draftView = (await content.index(true)).published().view(a.id);
    expect(draftView).toBeUndefined();
    await run('publish_topic', { topicId: a.id });
    expect((await content.index(true)).published().view(a.id)!.attachments).toHaveLength(1);
  });

  it('tags a viral claim with a verdict instead of attaching it, and refuses an inconsistent one', async () => {
    const { a } = await setup();
    await expect(run('add_reference', { topicId: a.id, label: 'Viral post', viralClaim: true })).rejects.toThrow(/needs a verdict/);
    await expect(run('add_reference', { topicId: a.id, label: 'Post', verdict: 'False.' })).rejects.toThrow(/only goes with a viral claim/);
    const added = await run('add_reference', { topicId: a.id, label: 'Viral post', viralClaim: true, verdict: ' The addendum does not say this. ' });
    expect(added.added).toMatchObject({ viralClaim: true, verdict: 'The addendum does not say this.' });
    const cleared = await run('update_reference', { topicId: a.id, referenceId: added.added.id, viralClaim: false, verdict: '' });
    expect(cleared.references.find((r: { id: string }) => r.id === added.added.id)).toBeDefined();
    expect((await run('get_topic', { id: a.id })).references.find((r: { id: string }) => r.id === added.added.id).viralClaim).toBeUndefined();
  });
});

describe('edits to published items', () => {
  const text = (word: string) => `${'start '.repeat(150)}${word}${' end'.repeat(150)}`;
  const published = async () => {
    const a = await topic('Alpha', { notes: text('old') });
    const ref = (await run('add_reference', { topicId: a.id, label: 'NPR' })).added;
    await run('publish_topic', { topicId: a.id });
    return { a, ref };
  };

  it('wait for review, marked wherever they show, without the live values beside them', async () => {
    const { a, ref } = await published();
    expect(await run('update_reference', { topicId: a.id, referenceId: ref.id, url: 'https://npr.org/x' })).toMatchObject({
      references: [{ id: ref.id, url: 'https://npr.org/x', status: 'published', pendingEdits: true }],
      added: { pendingEdits: true },
    });
    await run('add_points', { topicId: a.id, sectionLabel: 'New', points: [{ text: 'A point.', refIds: [ref.id] }] });
    const full = await run('get_topic', { id: a.id });
    expect(full).toMatchObject({ topic: { pendingEdits: true, sections: [{ label: 'New' }] }, references: [{ pendingEdits: true }] });
    expect(JSON.stringify(full)).not.toContain('"live"');
    expect((await run('search_references', { topicId: a.id })).references[0]).toMatchObject({ pendingEdits: true });
    expect((await run('list_drafts')).drafts.filter((d: any) => d.topicId === a.id).map((d: any) => d.change)).toEqual(['edit', 'edit']);
    expect((await content.index(true)).published().view(a.id)).toMatchObject({ topic: { sections: [] }, references: [{ label: 'NPR' }] });
    expect((await content.index(true)).published().view(a.id)!.references[0]!.url).toBeUndefined();
  });

  it('are compared field by field, long text cut to what differs', async () => {
    const { a, ref } = await published();
    const b = await topic('Beta');
    await run('publish_topic', { topicId: b.id });
    await run('update_topic', { id: b.id, summary: 'Beta, edited.' });
    await run('update_topic', { id: a.id, notes: text('new'), sections: [{ label: 'S', points: [{ text: 'Added.', refIds: [ref.id] }] }] });
    const { total, items } = await run('compare_to_live', { topicId: a.id });
    expect(total).toBe(1);
    expect(items[0]).toMatchObject({ type: 'topic', id: a.id, topicTitle: 'Alpha' });
    const change = (field: string) => items[0].changes.find((c: any) => c.field === field);
    expect(change('notes').live).toMatch(/^….{120}old.{120}…$/);
    expect(change('notes').edited).toMatch(/^….{120}new.{120}…$/);
    expect(change('sections.0')).toEqual({ field: 'sections.0', edited: expect.objectContaining({ label: 'S' }) });
    expect((await run('compare_to_live', { limit: 1 }))).toMatchObject({ nextOffset: 1, items: [{ id: a.id }] });
    await run('update_topic', { id: a.id, notes: 'z'.repeat(5000) });
    expect((await run('compare_to_live', { topicId: a.id })).items[0].changes.find((c: any) => c.field === 'notes').edited).toMatch(/\(1000 more characters\)/);
    await expect(run('compare_to_live', { topicId: 'nope' })).rejects.toThrow(/No topic/);
  });

  it('are discarded one at a time, and never by delete_draft', async () => {
    const { a } = await published();
    await run('update_topic', { id: a.id, summary: 'Edited.' });
    await expect(run('delete_draft', { type: 'topic', id: a.id })).rejects.toThrow(/published/);
    await expect(run('discard_edits', { type: 'page', id: 'home' })).rejects.toThrow(/type must be/);
    await expect(run('discard_edits', { id: a.id })).rejects.toThrow(/type is required/);
    expect(await run('discard_edits', { type: 'topic', id: a.id })).toEqual({ discarded: a.id, type: 'topic' });
    expect((await run('get_topic', { id: a.id })).topic.summary).not.toBe('Edited.');
    await expect(run('discard_edits', { type: 'topic', id: a.id })).rejects.toThrow(/no edits waiting/);
  });

  it('say so in the description of every tool that makes one', () => {
    const describes = (name: string) => mcp.listTools().find((t) => t.name === name)!.description;
    for (const name of ['update_topic', 'update_reference', 'update_perspective', 'update_attachment', 'update_outlet', 'add_points', 'apply_audit_fixes']) {
      expect(describes(name)).toMatch(/waits? for review/);
    }
    expect(describes('update_page')).not.toMatch(/waits for review/);
  });
});

describe('generated tools', () => {
  it('updates only the fields passed, and refuses invalid values with the field named', async () => {
    const a = await topic('Alpha', { tags: ['keep'] });
    await run('update_topic', { id: a.id, summary: 'New summary' });
    expect((await run('get_topic', { id: a.id })).topic).toMatchObject({ summary: 'New summary', title: 'Alpha', tags: ['keep'] });
    await expect(run('update_topic', { id: a.id, title: 'x' })).rejects.toThrow(/title/);
    await expect(run('create_topic', { title: 'Valid title', summary: 's', sections: [{ label: '', points: [] }] })).rejects.toThrow(/sections\.0\.label/);
    // Arguments the tool doesn't declare are ignored, not stored.
    const created = await run('create_topic', { title: 'Valid title', summary: 's', unknownField: 1, status: 'published' });
    expect(created).toMatchObject({ id: 'valid-title', status: 'draft' });
  });

  it('updates and deletes references and perspectives through their own tools', async () => {
    const a = await topic('Alpha');
    const ref = (await run('add_reference', { topicId: a.id, label: 'NPR' })).added;
    const updated = await run('update_reference', { topicId: a.id, referenceId: ref.id, url: 'https://npr.org/x' });
    expect(updated.references[0]).toMatchObject({ label: 'NPR', url: 'https://npr.org/x' });
    await expect(run('update_reference', { topicId: 'other', referenceId: ref.id, label: 'X' })).rejects.toThrow(/No topic/);
    await expect(run('update_reference', { topicId: a.id, label: 'X' })).rejects.toThrow(/referenceId is required/);
    await expect(run('update_reference', { topicId: a.id, referenceId: 'nope' })).rejects.toThrow(/No reference/);
    const withPerspective = await run('add_perspective', { topicId: a.id, stance: 'official', holder: 'EPA', body: 'Fine.', refIds: [ref.id] });
    const pid = withPerspective.perspectives[0].id;
    await expect(run('add_perspective', { topicId: a.id, stance: 'official', holder: 'EPA', body: 'x', refIds: ['ref_other'] })).rejects.toThrow(/not on this topic/);
    expect((await run('delete_draft', { type: 'perspective', id: pid }))).toEqual({ deleted: pid, type: 'perspective' });
    expect((await run('delete_draft', { type: 'reference', id: ref.id }))).toEqual({ deleted: ref.id, type: 'reference' });
    await expect(run('delete_draft', { type: 'page', id: 'home' })).rejects.toThrow(/type must be one of/);
    await expect(run('delete_draft', { id: 'x' })).rejects.toThrow(/type must be one of/);
    await expect(run('delete_draft', { type: 'topic' })).rejects.toThrow(/id is required/);
  });

  it('links, lists and unlinks topics, in any state', async () => {
    const a = await topic('Alpha');
    const b = await topic('Beta');
    const link = await run('link_topics', { fromId: a.id, toId: b.id, kind: 'related', note: 'n', provenance: 'sourced' });
    expect(link).toMatchObject({ provenance: 'sourced', status: 'draft' });
    await run('set_status', { status: 'published', items: [{ type: 'topic', id: a.id }, { type: 'topic', id: b.id }, { type: 'relation', id: link.id }] });
    expect((await run('list_drafts')).drafts).toEqual([]);
    await expect(run('delete_draft', { type: 'relation', id: link.id })).rejects.toThrow(/published/);
    expect(await run('unlink_topics', { relationId: link.id })).toEqual({ deleted: link.id });
    await expect(run('unlink_topics', { relationId: link.id })).rejects.toThrow(/No relation/);
    await expect(run('set_status', { status: 'published', items: [] })).rejects.toThrow(/items/);
  });

  it('publishes a topic with or without its drafts, and edits site pages', async () => {
    const a = await topic('Alpha');
    await run('add_reference', { topicId: a.id, label: 'NPR' });
    const alone = await run('publish_topic', { topicId: a.id, includeChildren: false });
    expect(alone).toMatchObject({ status: 'published', references: [{ status: 'draft' }] });
    expect((await run('publish_topic', { topicId: a.id })).references[0].status).toBe('published');
    await expect(run('publish_topic', {})).rejects.toThrow(/topicId is required/);

    const left = await topic('Left end');
    const right = await topic('Right end');
    const beyond = await topic('Beyond');
    await run('add_reference', { topicId: right.id, label: 'AP' });
    await run('link_topics', { fromId: left.id, toId: right.id, kind: 'related', note: 'n' });
    await run('link_topics', { fromId: right.id, toId: beyond.id, kind: 'related', note: 'n' });
    const linked = await run('publish_topic', { topicId: left.id, includeLinked: true });
    expect(linked.related[0].status).toBe('published');
    expect((await run('get_topic', { id: right.id })).topic.status).toBe('published');
    expect((await run('get_topic', { id: right.id })).references[0].status).toBe('published');
    expect((await run('get_topic', { id: beyond.id })).topic.status).toBe('draft');

    expect(await run('get_page', { id: 'about' })).toMatchObject({ state: 'default' });
    const edited = await run('update_page', { id: 'about', title: 'About us' });
    expect(edited).toMatchObject({ title: 'About us', state: 'unpublished' });
    expect(edited.body).toContain('GREED documents'); // body kept from the default copy
    await run('update_page', { id: 'about', body: 'Short.' });
    expect(await run('publish_page', { id: 'about' })).toMatchObject({ title: 'About us', body: 'Short.', state: 'published' });
    await expect(run('get_page', { id: 'nope' })).rejects.toThrow(/No page/);
    await expect(run('get_page', {})).rejects.toThrow(/id is required/);
    await expect(run('create_page', { title: 'x', body: 'y' })).rejects.toThrow(/Unknown tool/);
  });

  it('publishes a never-edited page from its default copy', async () => {
    expect(await run('publish_page', { id: 'home' })).toMatchObject({ state: 'published' });
  });

  it('describes every tool with a name, schema and annotations', () => {
    for (const tool of mcp.listTools()) {
      expect(tool.name).toMatch(/^[a-z_]+$/);
      expect(tool.description.length).toBeGreaterThan(20);
      expect(tool.inputSchema).toMatchObject({ type: 'object' });
    }
  });
});

describe('argument helpers and schema generation', () => {
  it('picks present keys, and requires non-empty strings', () => {
    expect(pick({ a: 1, b: undefined, c: null }, ['a', 'b', 'c', 'd'])).toEqual({ a: 1, c: null });
    expect(requireString({ k: 'v' }, 'k')).toBe('v');
    for (const bad of [{}, { k: '' }, { k: 3 }]) expect(() => requireString(bad, 'k')).toThrow(/k is required/);
  });

  it('validates with the DTO and names nested fields in errors', async () => {
    await expect(dto(TopicInputDto, { title: 'ok title', summary: 's', kind: 'case', sections: [{ label: 'L', points: [{ text: 1 }] }], disputed: '', notes: '', tags: [] })).rejects.toThrow(/sections\.0\.points\.0\.text|points/);
    expect((await dto(TopicInputDto, { title: 'ok title', summary: 's', kind: 'case', sections: [], disputed: '', notes: '', tags: [], status: undefined })).title).toBe('ok title');
  });

  it('reads the DTO into a schema: nested items, enums, bounds, optional fields, omissions and partials', () => {
    const full = dtoSchema(TopicInputDto, { omit: ['id', 'status'], defaults: ['kind'], docs: { 'sections.label': 'Heading' } }) as any;
    expect(full.required).toEqual(['title', 'summary', 'sections', 'disputed', 'notes', 'tags']);
    expect(full.properties.id).toBeUndefined();
    expect(full.properties.tags).toMatchObject({ type: 'array', maxItems: 20, items: { type: 'string', maxLength: 40 } });
    expect(full.properties.sections.items.properties.label).toMatchObject({ minLength: 1, maxLength: 200, description: 'Heading' });
    expect(full.properties.sections.items.required).toEqual(['label', 'points']);
    expect(full.properties.sections.maxItems).toBe(50);
    const partial = dtoSchema(TopicInputDto, { partial: true }) as any;
    expect(partial.required).toBeUndefined();
    expect(partial.properties.id.pattern).toContain('a-z0-9');
    expect(dtoKeys(TopicInputDto)).toEqual(expect.arrayContaining(['id', 'kind', 'status']));
  });
});

describe('checking and dating points', () => {
  const [PENDING, FINE] = ['The appeal is pending.', 'It fined 12 firms.'];
  const today = () => new Date().toISOString().slice(0, 10);
  const setup = async (title = 'Alpha') => {
    const a = await topic(title);
    const ref = (await run('add_reference', { topicId: a.id, label: 'AP', url: 'https://apnews.com/x', excerpt: 'Ten firms were fined; an appeal followed.' })).added.id as string;
    await run('add_points', { topicId: a.id, sectionLabel: 'Now', points: [{ text: PENDING, refIds: [ref] }, { text: FINE, refIds: [ref] }, { text: 'No source yet.' }] });
    return { a, ref };
  };
  const check = async (args: Record<string, unknown> = {}) => run('check_points', args);
  const dates = async (id: string) => ((await content.find('topic', id)) as any).sections.flatMap((s: any) => s.points.map((p: any) => p.asOf));
  const keyOf = async (id: string, text: string) => (await check({ topicId: id })).points.find((p: { text: string }) => p.text === text).key as string;

  it('shows each point beside the text of its sources, and what that text does not show', async () => {
    const { a, ref } = await setup();
    const all = await check({ topicId: a.id });
    expect(all).toMatchObject({ total: 3, nextOffset: null, counts: { NO_SOURCE: 1, NO_SOURCE_TEXT: 0, NOT_IN_SOURCE: 1, NO_DATE: 1 } });
    expect(all.points[1]).toMatchObject({
      topicId: a.id, topicTitle: 'Alpha', status: 'draft', section: 'Now', text: FINE, flags: ['NOT_IN_SOURCE'], notInSource: ['12'],
      sources: [{ referenceId: ref, label: 'AP', url: 'https://apnews.com/x', texts: [{ text: 'Ten firms were fined; an appeal followed.' }] }],
    });
    expect(all.points[0]).not.toHaveProperty('notInSource');
  });

  it('goes through the record by flag, status and page', async () => {
    const { a } = await setup();
    await setup('Beta');
    await run('publish_topic', { topicId: a.id });
    expect((await check({ flags: ['NO_SOURCE', 'NO_DATE'] })).points).toHaveLength(4);
    expect(await check({ flags: ['NOT_IN_SOURCE'], status: 'published' })).toMatchObject({ total: 1, points: [{ topicId: a.id }] });
    expect(await check({ limit: 4 })).toMatchObject({ total: 6, nextOffset: 4 });
    expect((await check({ limit: 4, offset: 4 })).points).toHaveLength(2);
    await expect(check({ topicId: 'nope' })).rejects.toThrow(/No topic/);
    await expect(check({ flags: ['WRONG'] })).rejects.toThrow(/flags must be chosen/);
  });

  it('reads the closest passages of an archived document, and says when none is close', async () => {
    const { a, ref } = await setup();
    const attach = (id: string, extractedText: string) => content.create('attachment', {
      referenceId: ref, kind: 'scan', caption: id, altText: id, capturedAt: '2026-01-01', sha256: id.repeat(64), mimeType: 'application/pdf', bytes: 1, extractedText,
    }, 'me', a.id);
    await attach('a', `${'Filler words only. '.repeat(80)}The court fined 12 firms. ${'Filler words only. '.repeat(80)}`);
    await attach('b', 'Nothing alike. '.repeat(100));
    const point = (await check({ topicId: a.id })).points.find((p: { text: string }) => p.text === FINE);
    expect(point.flags).toEqual([]); // the document has the figure the excerpt lacks
    const [excerpt, near, far] = point.sources[0].texts;
    expect(excerpt).toEqual({ attachmentId: undefined, text: 'Ten firms were fined; an appeal followed.' });
    expect(near).toMatchObject({ attachmentId: expect.any(String), text: expect.stringContaining('fined 12 firms') });
    expect(near.text.length).toBeLessThanOrEqual(600);
    expect(far).toMatchObject({ text: '', note: expect.stringMatching(/No passage/) });
  });

  it('dates a point by key, which waits for review on a published topic', async () => {
    const { a } = await setup();
    await run('publish_topic', { topicId: a.id });
    const key = await keyOf(a.id, PENDING);
    expect(await run('date_points', { topicId: a.id, points: [key], asOf: '2026-09-01' })).toEqual({ topicId: a.id, asOf: '2026-09-01', points: [key], status: 'published', pendingEdits: true });
    expect(await dates(a.id)).toEqual(['2026-09-01', undefined, undefined]);
    expect(JSON.stringify((await content.index(true)).published().snapshot)).not.toContain('asOf');
    expect((await run('compare_to_live', { topicId: a.id })).items[0].changes).toEqual([{ field: 'sections.0.points.0.asOf', edited: '2026-09-01' }]);

    expect((await check({ flags: ['NO_DATE'] })).total).toBe(0);
    expect((await check({ asOfBefore: '2026-09-01' })).total).toBe(0);
    expect(await check({ asOfBefore: '2026-09-02' })).toMatchObject({ total: 1, points: [{ key, asOf: '2026-09-01' }] });
    await run('date_points', { topicId: a.id, points: [key] });
    expect((await dates(a.id))[0]).toBe(today());
    expect(await run('date_points', { topicId: a.id, points: [key], remove: true })).toMatchObject({ asOf: null });
    expect(await dates(a.id)).toEqual([undefined, undefined, undefined]);
  });

  it('refuses a key that no longer matches, a bad date, and a date in the future', async () => {
    const { a } = await setup();
    const key = await keyOf(a.id, PENDING);
    const date = (args: Record<string, unknown>) => run('date_points', { topicId: a.id, points: [key], ...args });
    await expect(date({ points: [key, 'pt_00000000'] })).rejects.toThrow(/No point pt_00000000.*check_points/);
    for (const points of [undefined, [], 'x', [1]]) await expect(date({ points })).rejects.toThrow(/points must be/);
    await expect(date({ asOf: 'today' })).rejects.toThrow(/YYYY-MM-DD/);
    await expect(date({ asOf: '2026-02-30' })).rejects.toThrow(/real day/);
    await expect(date({ asOf: '2999-01-01' })).rejects.toThrow(/future/);
    await expect(date({ remove: 'yes' })).rejects.toThrow(/remove must be/);
    expect(await dates(a.id)).toEqual([undefined, undefined, undefined]);
  });

  it('keeps a date through other edits while the words stay the same, and drops it when they change', async () => {
    const { a, ref } = await setup();
    await run('date_points', { topicId: a.id, points: [await keyOf(a.id, PENDING), await keyOf(a.id, FINE)], asOf: '2026-09-01' });
    await run('update_topic', { id: a.id, summary: 'New summary.' });
    await run('add_points', { topicId: a.id, sectionLabel: 'Now', points: [{ text: 'Added.', asOf: '2026-08-01' }] });
    expect(await dates(a.id)).toEqual(['2026-09-01', '2026-09-01', undefined, '2026-08-01']);
    // Sections resent without dates, one point reworded.
    await run('update_topic', { id: a.id, sections: [{ label: 'Now', points: [{ text: FINE, refIds: [ref] }, { text: 'The appeal was heard.', refIds: [ref] }] }] });
    expect(await dates(a.id)).toEqual(['2026-09-01', undefined]);
  });
});
