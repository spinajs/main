import { readFileSync } from 'fs';
import { DynamoDBClient, GetItemCommand, PutItemCommand, DeleteItemCommand, UpdateItemCommand, ScanCommand, DescribeTableCommand, DescribeTimeToLiveCommand, CreateTableCommand, UpdateTimeToLiveCommand, waitUntilTableExists } from '@aws-sdk/client-dynamodb';
import type { AttributeValue, DynamoDBClientConfig } from '@aws-sdk/client-dynamodb';
import { DateTime } from 'luxon';

import { SessionProvider, UserSession, encodeSessionData, decodeSessionData } from '@spinajs/authn-session';
import type { ISession } from '@spinajs/authn-session';
import { parsePrincipalKey, principalKey } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { Injectable } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { Config } from '@spinajs/configuration';
import '@spinajs/authn-session/register-schema';
import { Logger, Log } from '@spinajs/log';

type AttributeMap = Record<string, AttributeValue>;

interface IScanInput {
  FilterExpression?: string;
  ProjectionExpression?: string;
  ExpressionAttributeNames?: Record<string, string>;
  ExpressionAttributeValues?: AttributeMap;
}

const sameRef = (a: IdentityRef | undefined, b: IdentityRef) => !!a && a.type === b.type && a.id === b.id;

const belongsTo = (s: ISession, subject: IdentityRef, includeImpersonations?: boolean) => sameRef(s.Subject, subject) || (includeImpersonations === true && sameRef(s.Impersonator, subject));

/** Inverse of principalKey; undefined for any text principalKey never writes, which a revocation's equality could not match. */
const refOf = (key: unknown): IdentityRef | undefined => (typeof key === 'string' ? parsePrincipalKey(key) : undefined);

function unreadableRevocationAttribute(item: AttributeMap): 'ImpersonatorId' | 'ExternalKey' | 'Tenant' | undefined {
  if (item.ImpersonatorId !== undefined && !refOf(item.ImpersonatorId.S)?.id) {
    return 'ImpersonatorId';
  }
  if (item.ExternalKey !== undefined && typeof item.ExternalKey.S !== 'string') {
    return 'ExternalKey';
  }
  return item.Tenant !== undefined && typeof item.Tenant.S !== 'string' ? 'Tenant' : undefined;
}

/** A function, not `?.S` inline, so toSession stays under the complexity limit. */
const textOf = (value: AttributeValue | undefined): string | undefined => value?.S;

/** Fractional seconds keep the millisecond precision the session round-trips. */
const toTtl = (d: DateTime) => `${d.toMillis() / 1000}`;

/**
 * DynamoDB's TTL ignores a value more than five years in the past, so an item that ended at the epoch would never be
 * deleted; an Expiration that is not after now (an invalid one included) is written as now, which still reads as passed.
 */
const expirationTtl = (d: DateTime) => {
  const now = DateTime.now();
  return toTtl(d > now ? d : now);
};

const isConditionFailure = (err: unknown) => (err as { name?: string } | null)?.name === 'ConditionalCheckFailedException';

/**
 * DynamoDB-backed session store (AWS SDK v3), one item per session keyed by
 * `SessionId`.
 *
 * Item attributes: `Subject`, `ImpersonatorId` (principal keys), `State`,
 * `Creation` (ISO), `Expiration` (epoch seconds, the TTL attribute), `Data` (the
 * session codec), `ExternalKey` (only on rows of an IdP session), `Tenant`
 * (only on rows bound to a tenant).
 *
 * deleteBySubject / listBySubject / deleteByExternalKey / deleteByTenant run a
 * strongly consistent Scan filtered on Subject / ImpersonatorId / ExternalKey /
 * Tenant: a GSI
 * would answer only eventually consistent reads, and the table is keyed by
 * SessionId alone. Liveness is always judged with `isExpired` in Node.
 */
@Injectable(SessionProvider)
export class DynamoDbSessionProvider extends SessionProvider {
  @Logger('dynamo-session-store')
  protected Log: Log;

  @Config('authn.session.aws.table')
  protected Table: string;

  @Config('authn.session.aws.config')
  protected AwsConfig: any;

  @Config('authn.session.aws.configPath')
  protected ConfigPath: any;

  @Config('authn.session.aws.readCapacityUnits', {
    defaultValue: 10,
  })
  protected ReadCapacityUnits: any;

  @Config('authn.session.aws.writeCapacityUnits', {
    defaultValue: 10,
  })
  protected WriteCapacityUnits: any;

  protected DynamoDb: DynamoDBClient;

  public async resolve() {
    // v3 has no global `AWS.config` / `loadFromPath`: region, endpoint and
    // credentials all go to the client constructor.
    if (typeof this.Table !== 'string' || this.Table.length === 0) {
      throw new Error('DynamoDbSessionProvider: config key authn.session.aws.table is required');
    }

    let cfg: DynamoDBClientConfig = {};

    if (this.AwsConfig) {
      cfg = { ...cfg, ...this.AwsConfig };
    }

    if (this.ConfigPath) {
      const file = JSON.parse(readFileSync(this.ConfigPath, 'utf-8'));
      // 2.x loadFromPath files keep credentials at the top level.
      const { accessKeyId, secretAccessKey, sessionToken, ...rest } = file;
      cfg = { ...cfg, ...rest };
      if (!cfg.credentials && accessKeyId && secretAccessKey) {
        cfg.credentials = { accessKeyId, secretAccessKey, sessionToken };
      }
    }

    this.DynamoDb = this.createClient(cfg);

    const table = await this.checkSessionTable();
    if (!table) {
      try {
        await this.createSessionTable();
      } catch (err) {
        // Another instance booting at the same time created it first.
        if ((err as { name?: string } | null)?.name !== 'ResourceInUseException') {
          throw err;
        }
      }
      // A new table stays CREATING for a while; TTL can only be set once it is ACTIVE.
      await waitUntilTableExists({ client: this.DynamoDb, maxWaitTime: 120 }, { TableName: this.Table });
      await this.updateTimeToLive();
    } else if (!(await this.isTimeToLiveEnabled())) {
      await this.updateTimeToLive();
    }
  }

  public async dispose() {
    this.DynamoDb?.destroy();
  }

  public async restore(sessionId: string): Promise<ISession | null> {
    return (await this.readLive(sessionId))?.session ?? null;
  }

  /** The item and its session, by a strongly consistent GetItem; null when the item is missing, unreadable or expired. */
  private async readLive(sessionId: string): Promise<{ item: AttributeMap; session: ISession } | null> {
    const result = await this.DynamoDb.send(
      new GetItemCommand({
        TableName: this.Table,
        Key: { SessionId: { S: sessionId } },
        ConsistentRead: true,
      }),
    );

    if (!result.Item) {
      return null;
    }

    const session = this.toSession(result.Item);

    // TTL deletion is eventual: an expired item may still be there.
    if (!session || this.isExpired(session)) {
      return null;
    }

    return { item: result.Item, session };
  }

  public async save(session: ISession): Promise<void> {
    if (session.Expiration === undefined) {
      this.applyInitialExpiration(session);
    }

    const item: AttributeMap = {
      SessionId: { S: session.SessionId },
      Subject: { S: principalKey(session.Subject) },
      State: { S: session.State },
      Creation: { S: session.Creation.toISO()! },
      Data: { S: encodeSessionData(session.Data) },
    };

    if (session.Impersonator) {
      item.ImpersonatorId = { S: principalKey(session.Impersonator) };
    }

    if (session.ExternalKey !== undefined) {
      item.ExternalKey = { S: session.ExternalKey };
    }

    if (session.Tenant !== undefined) {
      item.Tenant = { S: session.Tenant };
    }

    if (session.Expiration !== undefined) {
      item.Expiration = { N: expirationTtl(session.Expiration) };
    }

    await this.DynamoDb.send(
      new PutItemCommand({
        TableName: this.Table,
        Item: item,
      }),
    );
  }

  /**
   * Renews the STORED item, never the caller's view: a strongly consistent
   * GetItem reads it, the strategy renews it with only the view's Data, and one
   * conditional UpdateItem writes Expiration and Data (Data only for a pending
   * session). The write needs the item to still exist, be live, be stored in
   * the caller's State (SR-07) and keep the Creation it was renewed from.
   */
  public async touch(session: ISession): Promise<boolean> {
    const read = await this.readLive(session.SessionId);
    // The renewal reads Creation, so a stored one that is not an instant cannot be renewed.
    if (!read || read.session.State !== session.State || !read.session.Creation.isValid) {
      return false;
    }

    const renewed = new UserSession({ ...read.session, Data: session.Data });
    this.applyRenewedExpiration(renewed);

    const values: AttributeMap = {
      ':state': { S: renewed.State },
      ':now': { N: toTtl(DateTime.now()) },
      ':data': { S: encodeSessionData(renewed.Data) },
      ':cr': read.item.Creation,
    };
    const names: Record<string, string> = { '#id': 'SessionId', '#state': 'State', '#exp': 'Expiration', '#data': 'Data', '#cr': 'Creation' };
    let update = 'SET #data = :data REMOVE #exp';
    if (renewed.State === 'pending') {
      // A pending session keeps the expiration it was issued with (A09).
      update = 'SET #data = :data';
    } else if (renewed.Expiration !== undefined) {
      values[':exp'] = { N: expirationTtl(renewed.Expiration) };
      update = 'SET #exp = :exp, #data = :data';
    }

    // The caller read these as readable; a rewrite since (an unreadable value the revocations cannot match) is not renewed.
    let condition = 'attribute_exists(#id) AND #state = :state AND (attribute_not_exists(#exp) OR #exp > :now) AND #cr = :cr';
    if (session.Impersonator) {
      names['#imp'] = 'ImpersonatorId';
      values[':imp'] = { S: principalKey(session.Impersonator) };
      condition += ' AND #imp = :imp';
    }
    if (session.ExternalKey !== undefined) {
      names['#ext'] = 'ExternalKey';
      values[':ext'] = { S: session.ExternalKey };
      condition += ' AND #ext = :ext';
    }

    try {
      await this.DynamoDb.send(
        new UpdateItemCommand({
          TableName: this.Table,
          Key: { SessionId: { S: session.SessionId } },
          UpdateExpression: update,
          ConditionExpression: condition,
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
        }),
      );
    } catch (err) {
      if (isConditionFailure(err)) {
        return false;
      }
      throw err;
    }

    if (renewed.State === 'pending') {
      return false;
    }
    session.Expiration = renewed.Expiration;
    return !this.expirationEquals(read.session.Expiration, renewed.Expiration);
  }

  public async delete(sessionId: string): Promise<boolean> {
    const result = await this.DynamoDb.send(
      new DeleteItemCommand({
        TableName: this.Table,
        Key: { SessionId: { S: sessionId } },
        ReturnValues: 'ALL_OLD',
      }),
    );
    return result.Attributes !== undefined;
  }

  /**
   * List-then-delete, repeated until a Scan finds no new item, so an item
   * saved during the call (a rotation racing a ban) also ends. Only items
   * live when read and still there when deleted count.
   */
  public async deleteBySubject(subject: IdentityRef, opts?: { includeImpersonations?: boolean; except?: string }): Promise<number> {
    const seen = new Set<string>();
    let count = 0;

    for (;;) {
      const found = (await this.matching(subject, opts?.includeImpersonations)).filter((s) => s.SessionId !== opts?.except && !seen.has(s.SessionId));
      if (found.length === 0) {
        return count;
      }

      for (const session of found) {
        seen.add(session.SessionId);
        const result = await this.DynamoDb.send(
          new DeleteItemCommand({
            TableName: this.Table,
            Key: { SessionId: { S: session.SessionId } },
            ReturnValues: 'ALL_OLD',
          }),
        );
        if (result.Attributes && !this.isExpired(session)) {
          count++;
        }
      }
    }
  }

  public async listBySubject(subject: IdentityRef, opts?: { includeImpersonations?: boolean }): Promise<ISession[]> {
    return (await this.matching(subject, opts?.includeImpersonations)).filter((s) => !this.isExpired(s));
  }

  /** As deleteBySubject, over the items carrying `externalKey`. */
  public deleteByExternalKey(externalKey: string): Promise<number> {
    return this.deleteMatching('ExternalKey', externalKey, (s) => s.ExternalKey === externalKey);
  }

  /** As deleteBySubject, over the items carrying `tenant`. */
  public override deleteByTenant(tenant: string): Promise<number> {
    if (typeof tenant !== 'string') {
      return Promise.reject(new InvalidArgument(`DynamoDbSessionProvider: the tenant of deleteByTenant must be text, got ${String(tenant)}`));
    }
    return this.deleteMatching('Tenant', tenant, (s) => s.Tenant === tenant);
  }

  /** As deleteBySubject, over the items whose `attribute` is the text `value`. */
  protected async deleteMatching(attribute: string, value: string, belongs: (s: ISession) => boolean): Promise<number> {
    const seen = new Set<string>();
    let count = 0;

    for (;;) {
      const items = await this.scan({ FilterExpression: '#attr = :value', ExpressionAttributeNames: { '#attr': attribute }, ExpressionAttributeValues: { ':value': { S: value } } });
      const found = items
        .map((item) => this.toSession(item, true))
        .filter((s): s is ISession => !!s && belongs(s) && !seen.has(s.SessionId));
      if (found.length === 0) {
        return count;
      }

      for (const session of found) {
        seen.add(session.SessionId);
        const result = await this.DynamoDb.send(
          new DeleteItemCommand({
            TableName: this.Table,
            Key: { SessionId: { S: session.SessionId } },
            ReturnValues: 'ALL_OLD',
          }),
        );
        if (result.Attributes && !this.isExpired(session)) {
          count++;
        }
      }
    }
  }

  /** Deletes every item and keeps the table: a deleted table stays DELETING for a while and cannot be recreated at once. */
  public async truncate(): Promise<void> {
    const items = await this.scan({ ProjectionExpression: '#id', ExpressionAttributeNames: { '#id': 'SessionId' } });
    for (const item of items) {
      await this.delete(item.SessionId.S!);
    }
  }

  protected createClient(cfg: DynamoDBClientConfig): DynamoDBClient {
    return new DynamoDBClient(cfg);
  }

  /** Items of the subject, expired ones included. */
  protected async matching(subject: IdentityRef, includeImpersonations?: boolean): Promise<ISession[]> {
    const names: Record<string, string> = { '#subject': 'Subject' };
    let filter = '#subject = :key';
    if (includeImpersonations === true) {
      names['#impersonator'] = 'ImpersonatorId';
      filter = '#subject = :key OR #impersonator = :key';
    }

    const items = await this.scan({ FilterExpression: filter, ExpressionAttributeNames: names, ExpressionAttributeValues: { ':key': { S: principalKey(subject) } } });
    return items.map((item) => this.toSession(item, true)).filter((s): s is ISession => !!s && belongsTo(s, subject, includeImpersonations));
  }

  /** Every page of a strongly consistent Scan. */
  protected async scan(input: IScanInput): Promise<AttributeMap[]> {
    const items: AttributeMap[] = [];
    let start: AttributeMap | undefined;
    do {
      const page = await this.DynamoDb.send(
        new ScanCommand({
          TableName: this.Table,
          ConsistentRead: true,
          ExclusiveStartKey: start,
          ...input,
        }),
      );
      items.push(...(page.Items ?? []));
      start = page.LastEvaluatedKey;
    } while (start);

    return items;
  }

  /**
   * The session of an item; null for an item without a readable Subject, and
   * for one whose Data does not decode. `lenient` (revocation and listing): such
   * an item keeps the owner its attributes give and an empty Data, so one bad
   * item cannot make a revokeAll throw.
   */
  protected toSession(item: AttributeMap, lenient = false): ISession | null {
    const subject = refOf(item.Subject?.S);
    if (!subject?.id) {
      return null;
    }

    let data: Map<string, unknown>;
    try {
      data = decodeSessionData(item.Data?.S);
    } catch {
      // The SessionId is a bearer credential's storage key, and the decoder's message can quote the stored Data.
      this.Log.warn(`A session of ${principalKey(subject)} has Data that does not decode; ${lenient ? 'it is read with an empty Data' : 'it is treated as signed out'}`);
      if (!lenient) {
        return null;
      }
      data = new Map();
    }

    return new UserSession({
      SessionId: item.SessionId.S!,
      Subject: subject,
      Impersonator: refOf(item.ImpersonatorId?.S),
      State: item.State?.S === 'active' ? 'active' : 'pending',
      Creation: DateTime.fromISO(item.Creation?.S ?? ''),
      Expiration: this.expirationOf(item, subject),
      Data: data,
      ExternalKey: textOf(item.ExternalKey),
      Tenant: textOf(item.Tenant),
    });
  }

  /**
   * Revocations find an item by an exact `S` match on ImpersonatorId, ExternalKey and Tenant:
   * one present but unreadable would leave the session live after its revocation,
   * so the item counts as expired. Only an absent attribute means none.
   */
  protected expirationOf(item: AttributeMap, subject: IdentityRef): DateTime | undefined {
    const attribute = unreadableRevocationAttribute(item);
    if (attribute === undefined) {
      return item.Expiration ? this.instant(item.Expiration) : undefined;
    }
    this.Log.warn(`A session of ${principalKey(subject)} has an ${attribute} the store cannot read; it is treated as expired`);
    return DateTime.fromMillis(0);
  }

  /** An Expiration that is not a number counts as already passed. */
  protected instant(value: AttributeValue): DateTime {
    const n = value.N !== undefined ? Number(value.N) : NaN;
    if (!Number.isFinite(n)) {
      return DateTime.fromMillis(0);
    }
    return DateTime.fromMillis(Math.round(n * 1000));
  }

  protected expirationEquals(a: DateTime | undefined, b: DateTime | undefined): boolean {
    if (a === undefined || b === undefined) {
      return a === b;
    }
    return a.toMillis() === b.toMillis();
  }

  protected async isTimeToLiveEnabled(): Promise<boolean> {
    try {
      const res = await this.DynamoDb.send(new DescribeTimeToLiveCommand({ TableName: this.Table }));
      const status = res.TimeToLiveDescription?.TimeToLiveStatus;
      return status === 'ENABLED' || status === 'ENABLING';
    } catch (err) {
      this.Log.warn(`Cannot read TTL setting of ${this.Table}: ${(err as Error).message}`);
      return true;
    }
  }

  protected updateTimeToLive() {
    return this.DynamoDb.send(
      new UpdateTimeToLiveCommand({
        TableName: this.Table,
        TimeToLiveSpecification: {
          AttributeName: 'Expiration',
          Enabled: true,
        },
      }),
    );
  }

  protected createSessionTable() {
    return this.DynamoDb.send(
      new CreateTableCommand({
        TableName: this.Table,
        AttributeDefinitions: [
          {
            AttributeName: 'SessionId',
            AttributeType: 'S',
          },
        ],
        KeySchema: [
          {
            AttributeName: 'SessionId',
            KeyType: 'HASH',
          },
        ],
        ProvisionedThroughput: {
          ReadCapacityUnits: this.ReadCapacityUnits,
          WriteCapacityUnits: this.WriteCapacityUnits,
        },
      }),
    );
  }

  protected async checkSessionTable() {
    try {
      return await this.DynamoDb.send(
        new DescribeTableCommand({
          TableName: this.Table,
        }),
      );
    } catch (err) {
      // v3 names the error class in `err.name` (v2 used `err.code`).
      if (err instanceof Error && err.name === 'ResourceNotFoundException') {
        return null;
      }

      throw err;
    }
  }
}
