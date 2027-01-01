import { BatchWriteCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';

export type WriteRequest = { DeleteRequest: { Key: Record<string, unknown> } } | { PutRequest: { Item: Record<string, unknown> } };

/** Writes or deletes any number of rows, 25 at a time, retrying what DynamoDB hands back. */
export async function batchWrite(db: DynamoDBDocumentClient, tableName: string, writes: readonly WriteRequest[]): Promise<void> {
  for (let i = 0; i < writes.length; i += 25) {
    let requests: Record<string, unknown[]> = { [tableName]: writes.slice(i, i + 25) };
    for (let attempt = 0; attempt < 5 && Object.keys(requests).length > 0; attempt++) {
      const result = await db.send(new BatchWriteCommand({ RequestItems: requests as never }));
      requests = (result.UnprocessedItems ?? {}) as Record<string, unknown[]>;
      if (Object.keys(requests).length > 0) {
        await new Promise((resolve) => setTimeout(resolve, 100 * 2 ** attempt));
      }
    }
    if (Object.keys(requests).length > 0) throw new Error('BatchWrite left unprocessed writes');
  }
}
