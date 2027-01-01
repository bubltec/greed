import { type DynamoDBDocumentClient, PutCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import {
  type ContentSnapshot,
  type ContentStore,
  ENTITY_DEFS,
  ENTITY_LIST,
  type EntityName,
  refOf,
  type RemoveTarget,
} from '@greed/domain';
import { batchWrite } from '../dynamo-batch.js';

/**
 * Single-table layout (see docs/data-model.md). Each entity's keys live in
 * ENTITY_DEFS (packages/domain/src/entity-defs.ts):
 *
 *   TOPIC#<id>  TOPIC          the topic
 *   TOPIC#<id>  REF#<refId>    a reference on that topic
 *   TOPIC#<id>  PERSP#<pId>    a perspective on that topic
 *   REL#<id>    REL            a relation (fromId/toId are attributes)
 *   OUTLET#<id> OUTLET         a publication in the trust catalog
 *   PAGE#<id>   PAGE           an editable site page (home, about)
 *
 * The table also holds link checks (LINKCHECK / URL#<hash>, see links/link-check.store.ts),
 * which are not content: no entity owns them, so a snapshot leaves them out.
 *
 * Reads are one paginated Scan cached in ContentService: at a few hundred
 * rows that is cheaper and simpler than per-view queries (btfp does the same).
 */

type Row = Record<string, unknown> & { PK: string; SK: string; entity?: string };

function strip(row: Row): Record<string, unknown> {
  const { PK: _pk, SK: _sk, entity: _entity, ...rest } = row;
  return rest;
}

/** Sorts raw rows into a snapshot. Unknown rows are ignored, not fatal. */
export function rowsToSnapshot(rows: Row[]): ContentSnapshot {
  const snapshot: Record<string, unknown[]> = {};
  for (const def of ENTITY_LIST) snapshot[def.collection] = [];
  for (const row of rows) {
    const def = ENTITY_LIST.find((d) => d.owns(row.SK));
    if (def) snapshot[def.collection]!.push(strip(row));
  }
  return snapshot as unknown as ContentSnapshot;
}

export class DynamoContentStore implements ContentStore {
  constructor(
    private readonly db: DynamoDBDocumentClient,
    private readonly tableName: string,
  ) {}

  async loadAll(): Promise<ContentSnapshot> {
    const rows: Row[] = [];
    let ExclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const page = await this.db.send(
        new ScanCommand({ TableName: this.tableName, ExclusiveStartKey }),
      );
      rows.push(...((page.Items ?? []) as Row[]));
      ExclusiveStartKey = page.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return rowsToSnapshot(rows);
  }

  private putRow(item: Record<string, unknown>) {
    return this.db.send(new PutCommand({ TableName: this.tableName, Item: item }));
  }

  async put(entity: EntityName, item: { id: string }) {
    const def = ENTITY_DEFS[entity];
    await this.putRow({ ...def.address(refOf(def, item)), entity, ...item });
  }

  async remove(targets: RemoveTarget[]) {
    await batchWrite(this.db, this.tableName, targets.map((t) => ({ DeleteRequest: { Key: ENTITY_DEFS[t.entity].address(t.ref) } })));
  }
}
