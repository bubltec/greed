import { expect, it } from 'vitest';
import type { LinkCheck } from '@greed/domain';
import { DynamoContentStore } from '../content/dynamo-content.store.js';
import { fakeDynamo } from '../fake-dynamo.testing.js';
import { DynamoLinkCheckStore } from './link-check.store.js';

const checkedAt = '2026-09-01T00:00:00.000Z';
const check = (n: number, over: Partial<LinkCheck> = {}): LinkCheck => ({ url: `https://a.gov/${n}`, detail: '200', checkedAt, ...over });

it('saves checks in batches, one row per address, and reads every page back', async () => {
  const { db, rows, commands } = fakeDynamo({ pageSize: 10 });
  const store = new DynamoLinkCheckStore(db, 'content');
  const all = [...Array(30).keys()].map((n) => check(n));
  await store.save(all);
  expect(commands).toEqual(['BatchWriteCommand', 'BatchWriteCommand']);
  const broken = check(0, { code: 'LINK_BROKEN', confidence: 'high', detail: '404' });
  await store.save([broken]);
  expect(rows.size).toBe(30);
  expect(await store.loadAll()).toEqual([broken, ...all.slice(1)]);
});

it('takes an address longer than a sort key may be', async () => {
  const { db, rows } = fakeDynamo();
  await new DynamoLinkCheckStore(db, 'content').save([check(0, { url: `https://a.gov/${'x'.repeat(1900)}` })]);
  expect(String([...rows.values()][0]!.SK).length).toBeLessThan(100);
});

it('shares the content table without either reading the other', async () => {
  const { db } = fakeDynamo();
  const content = new DynamoContentStore(db, 'content');
  const store = new DynamoLinkCheckStore(db, 'content');
  await content.put('reference', { id: 'r1', topicId: 'a', label: 'NPR' } as never);
  await store.save([check(1)]);
  const snapshot = await content.loadAll();
  expect(Object.values(snapshot).flat()).toEqual([{ id: 'r1', topicId: 'a', label: 'NPR' }]);
  expect(await store.loadAll()).toEqual([check(1)]);
});
