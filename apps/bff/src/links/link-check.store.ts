import { createHash } from 'node:crypto';
import { type DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { LinkCheck, LinkCheckStore } from '@greed/domain';
import { batchWrite } from '../dynamo-batch.js';

export const LINK_CHECKS = Symbol('LINK_CHECKS');

const PK = 'LINKCHECK';
/** Hashed because an address can be longer than a sort key may be. */
const keyOf = (url: string) => ({ PK, SK: `URL#${createHash('sha256').update(url).digest('hex')}` });

/**
 * One row per address in the content table, all in one partition so they read with one query.
 * The row for an address nothing cites any more is left behind: it is small, and says nothing wrong.
 */
export class DynamoLinkCheckStore implements LinkCheckStore {
  constructor(
    private readonly db: DynamoDBDocumentClient,
    private readonly tableName: string,
  ) {}

  async loadAll(): Promise<LinkCheck[]> {
    const checks: LinkCheck[] = [];
    let ExclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const page = await this.db.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'PK = :pk',
          ExpressionAttributeValues: { ':pk': PK },
          // The next audit_links call picks up where this one's saved results end, so it must see them.
          ConsistentRead: true,
          ExclusiveStartKey,
        }),
      );
      for (const { PK: _pk, SK: _sk, entity: _entity, ...check } of page.Items ?? []) checks.push(check as unknown as LinkCheck);
      ExclusiveStartKey = page.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return checks;
  }

  async save(checks: readonly LinkCheck[]) {
    await batchWrite(this.db, this.tableName, checks.map((check) => ({ PutRequest: { Item: { ...keyOf(check.url), entity: 'linkCheck', ...check } } })));
  }
}
