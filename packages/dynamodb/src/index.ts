import { CreateTableCommand, DescribeTableCommand, DescribeTimeToLiveCommand, ResourceInUseException, ResourceNotFoundException, UpdateTimeToLiveCommand, waitUntilTableExists } from '@aws-sdk/client-dynamodb';
import type { DynamoDBClient, TableStatus, TimeToLiveDescription } from '@aws-sdk/client-dynamodb';
import { Injectable } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';

export interface IDynamoDbTable {
  name: string;
  /** The hash key, a string attribute; the table has no sort key. */
  key: string;
  /** The number attribute, in epoch seconds, after which DynamoDB deletes an item. */
  ttl: string;
}

/** Creates the table a package keeps its items in. The caller owns the client and closes it. */
@Injectable()
export class DynamoDbTables {
  @Logger('dynamodb')
  protected Log: Log;

  /** Creates the table when it is missing, with on-demand billing, and turns on its TTL. Several processes may call it at once. */
  public async ensure(client: DynamoDBClient, table: IDynamoDbTable): Promise<void> {
    let status = await this.statusOf(client, table.name);
    if (!status) {
      await this.create(client, table);
      status = 'CREATING';
    }
    // Only a new table has to be waited for: in any other state, such as UPDATING, a table serves requests.
    if (status === 'CREATING') {
      await waitUntilTableExists({ client, minDelay: 2, maxDelay: 10, maxWaitTime: 120 }, { TableName: table.name });
    }
    await this.ensureTtl(client, table);
  }

  /** undefined when the table does not exist. */
  private async statusOf(client: DynamoDBClient, name: string): Promise<TableStatus | undefined> {
    try {
      return (await client.send(new DescribeTableCommand({ TableName: name }))).Table?.TableStatus;
    } catch (err) {
      if (err instanceof ResourceNotFoundException) {
        return undefined;
      }
      throw err;
    }
  }

  private async create(client: DynamoDBClient, table: IDynamoDbTable): Promise<void> {
    try {
      await client.send(
        new CreateTableCommand({
          TableName: table.name,
          AttributeDefinitions: [{ AttributeName: table.key, AttributeType: 'S' }],
          KeySchema: [{ AttributeName: table.key, KeyType: 'HASH' }],
          BillingMode: 'PAY_PER_REQUEST',
        }),
      );
    } catch (err) {
      // Another process created it since the look-up.
      if (!(err instanceof ResourceInUseException)) {
        throw err;
      }
    }
  }

  private async ensureTtl(client: DynamoDBClient, table: IDynamoDbTable): Promise<void> {
    let ttl: TimeToLiveDescription | undefined;
    try {
      ttl = (await client.send(new DescribeTimeToLiveCommand({ TableName: table.name }))).TimeToLiveDescription;
    } catch (err) {
      this.Log.warn({ error: err, table: table.name }, 'Cannot read the TTL setting of table ${table}; it is left as it is');
      return;
    }

    if (ttl?.TimeToLiveStatus !== 'ENABLED' && ttl?.TimeToLiveStatus !== 'ENABLING') {
      await this.enableTtl(client, table);
    } else if (ttl.AttributeName !== table.ttl) {
      this.Log.warn({ table: table.name, actual: ttl.AttributeName, expected: table.ttl }, 'Table ${table} expires items by ${actual}, not ${expected}: DynamoDB does not delete expired items');
    }
  }

  private async enableTtl(client: DynamoDBClient, table: IDynamoDbTable): Promise<void> {
    try {
      await client.send(new UpdateTimeToLiveCommand({ TableName: table.name, TimeToLiveSpecification: { AttributeName: table.ttl, Enabled: true } }));
    } catch (err) {
      // Another process enabled it since the look-up; the SDK has no class for this error.
      if (!(err instanceof Error && err.name === 'ValidationException' && /already enabled/i.test(err.message))) {
        throw err;
      }
    }
  }
}
