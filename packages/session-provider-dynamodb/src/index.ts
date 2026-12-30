import { ConditionalCheckFailedException, DynamoDBClient, GetItemCommand, PutItemCommand, DeleteItemCommand, UpdateItemCommand, paginateScan } from '@aws-sdk/client-dynamodb';
import type { AttributeValue, DynamoDBClientConfig } from '@aws-sdk/client-dynamodb';
import { DateTime } from 'luxon';

import { SessionProvider, UserSession, belongsTo, encodeSessionData, decodeSessionData, refFromKey } from '@spinajs/authn-session';
import type { ISession } from '@spinajs/authn-session';
import { principalKey } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { Autoinject, Injectable } from '@spinajs/di';
import { DynamoDbTables } from '@spinajs/dynamodb';
import { InvalidOption } from '@spinajs/exceptions';
import { Config } from '@spinajs/configuration';
import { _check_arg, _is_string } from '@spinajs/util';
import '@spinajs/authn-session/register-schema';
import { Logger, Log } from '@spinajs/log';

export * from './schemas/session-dynamodb.configuration.js';

type AttributeMap = Record<string, AttributeValue>;

interface IScanInput {
  FilterExpression?: string;
  ProjectionExpression?: string;
  ExpressionAttributeNames?: Record<string, string>;
  ExpressionAttributeValues?: AttributeMap;
}

function unreadableRevocationAttribute(item: AttributeMap): 'ImpersonatorId' | 'ExternalKey' | 'Tenant' | undefined {
  if (item.ImpersonatorId !== undefined && !refFromKey(item.ImpersonatorId.S)?.id) {
    return 'ImpersonatorId';
  }
  if (item.ExternalKey !== undefined && typeof item.ExternalKey.S !== 'string') {
    return 'ExternalKey';
  }
  return item.Tenant !== undefined && typeof item.Tenant.S !== 'string' ? 'Tenant' : undefined;
}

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

const isConditionFailure = (err: unknown) => err instanceof ConditionalCheckFailedException;

/**
 * Session store on DynamoDB, one item per session keyed by `SessionId`.
 *
 * Lookups by subject, external key or tenant are strongly consistent scans: a global secondary index answers only
 * eventually consistent reads. TTL deletes late, so `isExpired` decides whether a session lives.
 */
@Injectable(SessionProvider)
export class DynamoDbSessionProvider extends SessionProvider {
  @Logger('dynamo-session-store')
  protected Log: Log;

  @Config('authn.session.aws.table')
  protected Table: string | undefined;

  @Config('authn.session.aws.config')
  protected AwsConfig: DynamoDBClientConfig;

  @Config('authn.session.aws.createTable')
  protected CreateTable: boolean;

  @Autoinject()
  protected Tables: DynamoDbTables;

  protected DynamoDb: DynamoDBClient;

  public async resolve() {
    // Not `required` in the schema: an application that loads this package but uses another store configures no table.
    if (!this.Table) {
      throw new InvalidOption('DynamoDbSessionProvider: authn.session.aws.table is required');
    }

    this.DynamoDb = this.createClient(this.AwsConfig);
    if (this.CreateTable) {
      await this.Tables.ensure(this.DynamoDb, { name: this.Table, key: 'SessionId', ttl: 'Expiration' });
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
   * Renews the STORED item: a strongly consistent GetItem, then one conditional UpdateItem of Expiration and Data (Data
   * only for a pending session). A write that finds the item changed reads again, see renewStored.
   */
  public async touch(session: ISession, only?: string): Promise<boolean> {
    const read = async () => {
      const stored = await this.readLive(session.SessionId);
      return stored && this.matchesView(stored.item, session) ? stored : null;
    };

    return this.renewStored(session, only, read, (stored, next) => this.writeRenewed(stored.item, next, only !== undefined));
  }

  /** What no later round can change in favour of the view. State as stored: toSession reads any other text as pending. */
  private matchesView(item: AttributeMap, view: ISession): boolean {
    return (
      item.State?.S === view.State &&
      (!view.Impersonator || item.ImpersonatorId?.S === principalKey(view.Impersonator)) &&
      (view.ExternalKey === undefined || item.ExternalKey?.S === view.ExternalKey)
    );
  }

  /** Writes only onto the live item that still has the State, Creation, ImpersonatorId, ExternalKey and, with `sameData`, the Data of `read`. */
  private async writeRenewed(read: AttributeMap, next: ISession, sameData: boolean): Promise<boolean> {
    const values: AttributeMap = {
      ':state': read.State,
      ':now': { N: toTtl(DateTime.now()) },
      ':data': { S: encodeSessionData(next.Data) },
      ':cr': read.Creation,
    };
    const names: Record<string, string> = { '#id': 'SessionId', '#state': 'State', '#exp': 'Expiration', '#data': 'Data', '#cr': 'Creation' };
    let update = 'SET #data = :data REMOVE #exp';
    if (next.State === 'pending') {
      // A pending session keeps the expiration it was issued with (A09).
      update = 'SET #data = :data';
    } else if (next.Expiration !== undefined) {
      values[':exp'] = { N: expirationTtl(next.Expiration) };
      update = 'SET #exp = :exp, #data = :data';
    }

    let condition = 'attribute_exists(#id) AND #state = :state AND (attribute_not_exists(#exp) OR #exp > :now) AND #cr = :cr';
    if (read.ImpersonatorId) {
      names['#imp'] = 'ImpersonatorId';
      values[':imp'] = read.ImpersonatorId;
      condition += ' AND #imp = :imp';
    }
    if (read.ExternalKey) {
      names['#ext'] = 'ExternalKey';
      values[':ext'] = read.ExternalKey;
      condition += ' AND #ext = :ext';
    }
    if (sameData) {
      values[':read'] = read.Data;
      condition += ' AND #data = :read';
    }

    try {
      await this.DynamoDb.send(
        new UpdateItemCommand({
          TableName: this.Table,
          Key: { SessionId: read.SessionId },
          UpdateExpression: update,
          ConditionExpression: condition,
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
        }),
      );
      return true;
    } catch (err) {
      if (isConditionFailure(err)) {
        return false;
      }
      throw err;
    }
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

  /** Ends every session of the subject but `except`, expired items included; returns how many live ones it ended. */
  public deleteBySubject(subject: IdentityRef, opts?: { includeImpersonations?: boolean; except?: string }): Promise<number> {
    return this.deleteAll(async () => (await this.matching(subject, opts?.includeImpersonations)).filter((s) => s.SessionId !== opts?.except));
  }

  public async listBySubject(subject: IdentityRef, opts?: { includeImpersonations?: boolean }): Promise<ISession[]> {
    return (await this.matching(subject, opts?.includeImpersonations)).filter((s) => !this.isExpired(s));
  }

  /** As deleteBySubject, over the items carrying `externalKey`. */
  public async deleteByExternalKey(externalKey: string): Promise<number> {
    _check_arg(_is_string())(externalKey, 'externalKey');
    return this.deleteMatching('ExternalKey', externalKey, (s) => s.ExternalKey === externalKey);
  }

  /** As deleteBySubject, over the items carrying `tenant`. */
  public override async deleteByTenant(tenant: string): Promise<number> {
    _check_arg(_is_string())(tenant, 'tenant');
    return this.deleteMatching('Tenant', tenant, (s) => s.Tenant === tenant);
  }

  /** As deleteBySubject, over the items whose `attribute` is the text `value`. */
  protected deleteMatching(attribute: string, value: string, belongs: (s: ISession) => boolean): Promise<number> {
    return this.deleteAll(async () => {
      const items = await this.scan({ FilterExpression: '#attr = :value', ExpressionAttributeNames: { '#attr': attribute }, ExpressionAttributeValues: { ':value': { S: value } } });
      return items.map((item) => this.toSession(item, true)).filter((s): s is ISession => !!s && belongs(s));
    });
  }

  /**
   * Deletes what `find` answers until two scans in a row find nothing new: a session that gets a new id while a scan
   * reads its pages can be missed by that scan. Only items live when read and still there when deleted count.
   */
  private async deleteAll(find: () => Promise<ISession[]>): Promise<number> {
    const seen = new Set<string>();
    let count = 0;

    for (let empty = 0; empty < 2; ) {
      const found = (await find()).filter((s) => !seen.has(s.SessionId));
      empty = found.length === 0 ? empty + 1 : 0;

      for (const session of found) {
        seen.add(session.SessionId);
        if ((await this.delete(session.SessionId)) && !this.isExpired(session)) {
          count++;
        }
      }
    }

    return count;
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
    for await (const page of paginateScan({ client: this.DynamoDb }, { TableName: this.Table, ConsistentRead: true, ...input })) {
      items.push(...(page.Items ?? []));
    }

    return items;
  }

  /**
   * The session of an item; null for an item without a readable Subject, and
   * for one whose Data does not decode. `lenient` (revocation and listing): such
   * an item keeps the owner its attributes give and an empty Data, so one bad
   * item cannot make a revokeAll throw.
   */
  protected toSession(item: AttributeMap, lenient = false): ISession | null {
    const subject = refFromKey(item.Subject?.S);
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
      Impersonator: refFromKey(item.ImpersonatorId?.S),
      State: item.State?.S === 'active' ? 'active' : 'pending',
      Creation: DateTime.fromISO(item.Creation?.S ?? ''),
      Expiration: this.expirationOf(item, subject),
      Data: data,
      ExternalKey: this.textOf(item.ExternalKey),
      Tenant: this.textOf(item.Tenant),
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

  /** A method, not `?.S` inline, so toSession stays under the complexity limit. */
  private textOf(value: AttributeValue | undefined): string | undefined {
    return value?.S;
  }

  /** An Expiration that is not a number counts as already passed. */
  protected instant(value: AttributeValue): DateTime {
    const n = value.N !== undefined ? Number(value.N) : NaN;
    if (!Number.isFinite(n)) {
      return DateTime.fromMillis(0);
    }
    return DateTime.fromMillis(Math.round(n * 1000));
  }
}
