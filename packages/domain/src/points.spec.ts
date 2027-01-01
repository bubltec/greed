import { describe, expect, it } from 'vitest';
import type { Attachment, ContentSnapshot, Reference, Topic } from './entities.js';
import { canGoStale, checkPoints, passagesFor, pointKey } from './points.js';

const at = '2026-09-01T00:00:00.000Z';
const stamp = { createdAt: at, updatedAt: at };
const topic = (points: Topic['sections'][number]['points'], over: Partial<Topic> = {}): Topic => ({
  id: 't', kind: 'case', title: 'T', summary: '', disputed: '', notes: '', tags: [], sections: [{ id: 's', label: 'What happened', points }], ...stamp, ...over,
});
const ref = (id: string, over: Partial<Reference> = {}): Reference => ({ id, topicId: 't', label: id, ...stamp, ...over });
const file = (referenceId: string, extractedText: string): Attachment => ({
  id: `att-${referenceId}`, topicId: 't', referenceId, kind: 'scan', caption: 'Order for $77', altText: 'A', capturedAt: '2026-09-01',
  sha256: 'x', mimeType: 'application/pdf', bytes: 1, extractedText, extractionStatus: 'done', ...stamp,
});
const snapshot = (topics: Topic[], references: Reference[] = [], attachments: Attachment[] = []): ContentSnapshot => ({ topics, references, attachments, perspectives: [], relations: [] });

/** What the saved text of one source does not show of a point. */
const missing = (point: string, source: string) =>
  checkPoints(snapshot([topic([{ text: point, refIds: ['r'] }])], [ref('r', { excerpt: source })]))[0]!.notInSource;

describe('figures and quotations a source does not show', () => {
  it('compares figures by value, however they are written', () => {
    expect(missing('He asked for $1,000 and got 40%.', 'They gave 40 percent of 1000 dollars.')).toEqual([]);
    expect(missing('Three of 12 firms paid.', 'three of twelve companies')).toEqual([]);
    expect(missing('It cost $1.5 billion across 30 states.', 'The $1.2 billion plan covers 30 states.')).toEqual(['$1.5 billion']);
    expect(missing('Fines rose to 2,500.', 'Fines rose to 25,000.')).toEqual(['2,500']);
  });

  it('takes the scale into account, and lets a source write it its own way', () => {
    expect(missing('It cost $1.5 billion.', 'It cost $1.5 million.')).toEqual(['$1.5 billion']);
    expect(missing('It cost $1.5 billion, $20 million and 3 million, or 1,200,000.', 'Costs of $1.5bn, $20M and three million; 1.2 million.')).toEqual([]);
    expect(missing('They sent 30-50 million barrels.', 'Between 30 and 50 million barrels.')).toEqual([]);
  });

  it('reads quotations in single quotes, and tells them from apostrophes', () => {
    const source = "Critics called it “overwhelming the courts and the public with constant ‘policy changes.’”";
    expect(missing("He backs 'overwhelming the courts and the public with constant policy changes.' It's Trump's.", source)).toEqual([]);
    expect(missing("He said 'we can't lose the courts' today.", source)).toEqual(["'we can't lose the courts'"]);
    expect(missing("The workers' union and its members' lawyers won in the '90s, the states' case too.", source)).toEqual([]);
  });

  it('leaves out dates, years, links and numbers that are part of a name', () => {
    expect(missing('On Sept. 3, 2026, NSPM-7 and the F-35 came up in the 1990s (see https://a.gov/99 and [[case-44]]), May 2025 to 2026-10-04.', 'Nothing here.')).toEqual([]);
    expect(missing('He spent $2026 on it.', 'Nothing here.')).toEqual(['$2026']);
  });

  it('looks for quotations word for word, ignoring quote marks, dashes, case, cuts and inserted words', () => {
    const source = 'The judge said: “This order — signed in haste — can’t stand.”';
    expect(missing('He said "this order - signed in haste - can\'t stand."', source)).toEqual([]);
    expect(missing('He said “this order … can’t stand.”', source)).toEqual([]);
    expect(missing('He said "this order [was] signed in haste".', source)).toEqual([]);
    expect(missing('He said "this order cannot stand".', source)).toEqual(['"this order cannot stand"']);
    expect(missing('He called it "fake".', source)).toEqual([]); // one word is a label, not a quotation
  });
});

describe('checkPoints', () => {
  it('sets each point beside every source it cites, with excerpts, verdicts and file text', () => {
    const [check] = checkPoints(snapshot(
      [topic([{ text: 'It fined 12 firms.', refIds: ['r1', 'r2', 'gone'], asOf: '2026-09-01' }])],
      [ref('r1', { excerpt: 'A fine.', verdict: 'True.' }), ref('r2')],
      [file('r2', 'Twelve firms were fined.')],
    ));
    expect(check).toMatchObject({ section: 'What happened', key: pointKey('It fined 12 firms.'), flags: [], notInSource: [] });
    expect(check!.sources.map((s) => [s.reference.id, s.texts])).toEqual([
      ['r1', [{ text: 'A fine.' }, { text: 'True.' }]],
      ['r2', [{ attachmentId: 'att-r2', text: 'Twelve firms were fined.' }]],
    ]);
  });

  it('flags what needs a look', () => {
    const points = [
      { text: 'Cites nothing.', refIds: [] },
      { text: 'Cites 5 pages nobody saved.', refIds: ['bare'] },
      { text: 'It was 5 pages.', refIds: ['r'] },
      { text: 'The appeal is pending.', refIds: ['r'] },
      { text: 'The appeal is pending.', refIds: ['r'], asOf: '2026-09-01' },
    ];
    const references = [ref('bare'), ref('r', { excerpt: 'Six pages on the appeal.' })];
    // With no text to compare, a figure is not called missing: NO_SOURCE_TEXT already says why.
    expect(checkPoints(snapshot([topic(points)], references)).map((c) => c.flags)).toEqual([['NO_SOURCE'], ['NO_SOURCE_TEXT'], ['NOT_IN_SOURCE'], ['NO_DATE'], []]);
    expect(checkPoints(snapshot([topic(points, { kind: 'thesis' })], references))[0]!.flags).toEqual([]);
    expect(checkPoints(snapshot([topic(points)], references), (t) => t.id === 'other')).toEqual([]);
  });

  it('keys a point by its words, wherever it sits', () => {
    expect(pointKey('The appeal is pending.')).toMatch(/^pt_[0-9a-f]{8}$/);
    expect(pointKey('The appeal is pending.')).not.toBe(pointKey('The appeal is pending'));
  });
});

it('knows wording that can stop being true', () => {
  for (const text of ['As of May, 12 remain.', 'The case is ongoing.', 'So far he has paid.']) expect(canGoStale(text)).toBe(true);
  for (const text of ['He signed it on Sept. 3.', 'The trial ended.']) expect(canGoStale(text)).toBe(false);
});

describe('passagesFor', () => {
  const filler = (n: number) => 'Lorem ipsum dolor sit amet. '.repeat(n);

  it('returns a short text whole, and only the closest parts of a long one, in reading order', () => {
    expect(passagesFor('anything', 'Short text.')).toEqual(['Short text.']);
    const long = `${filler(40)}The agency fined twelve companies $450 in March. ${filler(40)}Those companies appealed the agency ruling. ${filler(40)}`;
    const found = passagesFor('The agency fined companies $450 and they appealed', long, { size: 200 });
    expect(found).toHaveLength(2);
    expect(found[0]).toContain('$450');
    expect(found[1]).toContain('appealed');
    for (const p of found) expect(p.length).toBeLessThanOrEqual(200);
  });

  it('returns nothing when no part resembles the claim, and survives text with no spaces', () => {
    expect(passagesFor('The agency fined companies', filler(60))).toEqual([]);
    expect(passagesFor('code 777', `${'x'.repeat(900)}777${'y'.repeat(900)}`).join('')).toContain('777');
  });
});
