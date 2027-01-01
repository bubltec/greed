import { describe, expect, it } from 'vitest';
import type { ContentSnapshot } from './entities.js';
import { InMemoryLinkCheckStore, type LinkCheck, linkState, needsNewUrl, replacementFor, urlUses } from './links.js';

const at = '2026-09-01T00:00:00.000Z';
const stamp = { createdAt: at, updatedAt: at };
const check = (over: Partial<LinkCheck> = {}): LinkCheck => ({ url: 'https://a.gov/x', detail: '200', checkedAt: at, ...over });

describe('replacementFor', () => {
  const to = (url: string, from: string, next: string, match?: 'exact' | 'prefix') => replacementFor(url, [{ from, to: next }], match)?.to;

  it('matches the whole address only, unless told to match a prefix', () => {
    expect(to('https://a.gov/x', 'https://a.gov/x', 'https://b.gov/y')).toBe('https://b.gov/y');
    expect(to('https://a.gov/x/1', 'https://a.gov/x', 'https://b.gov/y')).toBeUndefined();
    expect(to('https://a.gov/x?p=1', 'https://a.gov/x', 'https://b.gov/y')).toBeUndefined();
  });

  it('keeps the rest of the address under a prefix, whichever side has a trailing slash', () => {
    for (const from of ['https://a.gov/news', 'https://a.gov/news/']) {
      for (const next of ['https://b.gov/press', 'https://b.gov/press/']) {
        expect(to('https://a.gov/news/1?p=2#q', from, next, 'prefix')).toBe('https://b.gov/press/1?p=2#q');
      }
    }
    expect(to('https://a.gov/news?p=1', 'https://a.gov/news', 'https://b.gov/press', 'prefix')).toBe('https://b.gov/press?p=1');
    expect(to('https://a.gov/news', 'https://a.gov/news', 'https://b.gov/press', 'prefix')).toBe('https://b.gov/press');
  });

  it('stops a prefix at a boundary, so a lookalike host or a longer word is left alone', () => {
    expect(to('https://a.gov.example.com/1', 'https://a.gov', 'https://b.gov', 'prefix')).toBeUndefined();
    expect(to('https://a.gov/newsroom', 'https://a.gov/news', 'https://b.gov/press', 'prefix')).toBeUndefined();
  });

  it('uses the first that applies, and says which', () => {
    const list = [{ from: 'https://a.gov/news/1', to: 'https://c.gov/one' }, { from: 'https://a.gov/news', to: 'https://b.gov/press' }];
    expect(replacementFor('https://a.gov/news/1', list, 'prefix')).toEqual({ by: list[0], to: 'https://c.gov/one' });
    expect(replacementFor('https://a.gov/news/2', list, 'prefix')).toEqual({ by: list[1], to: 'https://b.gov/press/2' });
  });
});

describe('link checks', () => {
  it('have a state for every outcome, and for none', () => {
    expect([linkState(check()), linkState(check({ code: 'LINK_BROKEN' })), linkState(undefined)]).toEqual(['LINK_OK', 'LINK_BROKEN', 'LINK_NEVER_CHECKED']);
  });

  it('ask for a new address only when the page is gone or has really moved', () => {
    expect(needsNewUrl(check({ code: 'LINK_BROKEN', confidence: 'medium' }))).toBe(true);
    expect(needsNewUrl(check({ code: 'LINK_MOVED', confidence: 'high' }))).toBe(true);
    expect(needsNewUrl(check({ code: 'LINK_MOVED', confidence: 'low' }))).toBe(false);
    for (const code of ['LINK_BLOCKED', 'LINK_ERROR', 'LINK_PAYWALLED', 'LINK_UNCHECKED', undefined] as const) expect(needsNewUrl(check({ code }))).toBe(false);
  });

  it('keep only the latest per address', async () => {
    const store = new InMemoryLinkCheckStore();
    await store.save([check({ code: 'LINK_BROKEN', detail: '404' }), check({ url: 'https://b.gov' })]);
    await store.save([check()]);
    expect(await store.loadAll()).toEqual([check(), check({ url: 'https://b.gov' })]);
  });
});

it('urlUses lists sources with an address as edited, and leaves out where a file was captured', () => {
  const ref = (id: string, topicId: string, url?: string, over = {}) => ({ id, topicId, label: id, url, ...stamp, ...over });
  const snapshot: ContentSnapshot = {
    topics: [],
    perspectives: [],
    relations: [],
    references: [ref('r3', 'b', 'https://a.gov/x', { live: { url: 'https://a.gov/old', updatedAt: at } }), ref('r2', 'a', 'https://a.gov/x', { status: 'draft' }), ref('r1', 'a')],
    attachments: [{
      id: 'att', topicId: 'a', referenceId: 'r2', kind: 'scan', caption: 'C', altText: 'A', capturedAt: '2026-09-01', sourceUrl: 'https://a.gov/file.pdf',
      sha256: 'x', mimeType: 'application/pdf', bytes: 1, extractionStatus: 'pending', ...stamp,
    }],
  };
  expect(urlUses(snapshot)).toEqual([
    { url: 'https://a.gov/x', type: 'reference', id: 'r2', topicId: 'a', status: 'draft', updatedAt: at },
    { url: 'https://a.gov/x', type: 'reference', id: 'r3', topicId: 'b', status: 'published', updatedAt: at },
  ]);
});
