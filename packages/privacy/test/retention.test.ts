import { AsyncLocalStorage } from 'node:async_hooks';

import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { CaptureReadScope, DeleteQueryBuilder, Orm, QueryMiddleware, SelectQueryBuilder, UpdateQueryBuilder, WriteObserver } from '@spinajs/orm';
import type { CaptureInterest, CapturedWrite, ModelBaseClass, OrmDriver, QueryBuilder } from '@spinajs/orm';
import { getScheduleDeclarations } from '@spinajs/scheduler';
import { runAcrossTenants, runInTenant } from '@spinajs/tenancy';

import { NoPersonalDataScope, PersonalDataScope, PrivacyConfigError, PrivacyListener, RetentionFailed, applyRetention } from '../src/index.js';
import type { PrivacyEvent, RetentionResult } from '../src/index.js';
import { PRIVACY_RETENTION_SCHEDULE, PrivacyRetentionTask } from '../src/scheduler.js';
import { NewsletterLink, NewsletterTag, RemoteTag } from './models/erase.js';
import { CallLog, Contact, RemoteSubscriptionNote, SubscriberTag, Subscription, SubscriptionNote } from './models/retention.js';
import { Newsletter } from './models/shop.js';
import { boot, shutdown } from './support/db.js';
import { TestPersonalDataScope } from './support/scope.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

type Row = Record<string, unknown>;

const NOW = new Date('2026-06-01T00:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
/** A stored timestamp `days` before NOW, as the ORM writes a DateTime into sqlite. */
const ago = (days: number): string => new Date(NOW.getTime() - days * DAY).toISOString();
const EXPIRED = ago(731);
const FRESH = ago(729);

async function sqlite(): Promise<OrmDriver> {
  const driver = (await DI.resolve(Orm)).Connections.get('sqlite');
  if (!driver) throw new Error('no sqlite connection');
  return driver;
}

async function seed(tables: Record<string, Row[]>): Promise<void> {
  const driver = await sqlite();
  for (const [table, rows] of Object.entries(tables)) if (rows.length > 0) await driver.insert().into(table).values(rows);
}

async function row(table: string, id: number): Promise<Row | undefined> {
  return (await (await sqlite()).select<Row[]>().from(table).where('Id', id))[0];
}

const contact = (Id: number, CreatedAt: string | null, UpdatedAt: string | null = CreatedAt): Row => ({ Id, Phone: `+48 600 000 00${Id}`, Handle: `h${Id}`, CreatedAt, UpdatedAt });

const retain = (now = NOW): Promise<RetentionResult> => applyRetention({ scope: 'global', now });

async function failure(run: Promise<unknown>): Promise<RetentionFailed> {
  const err: unknown = await run.then(() => undefined, (e: unknown) => e);
  if (!(err instanceof RetentionFailed)) throw new Error(`expected RetentionFailed, got ${String(err)}`);
  return err;
}

describe('retention of global personal models', function () {
  this.timeout(30000);

  let first: RetentionResult;

  before(async () => {
    // Two rows per statement: the expired contacts span pages.
    await boot({ extra: [Contact, NewsletterTag], config: { privacy: { retention: { batch: 2 } } } });
    await seed({
      // 4 was updated yesterday: an unrelated write does not postpone retention (GV-Q11 B).
      contacts: [contact(1, EXPIRED), contact(2, FRESH), contact(3, null, ago(1)), contact(4, EXPIRED, ago(1)), contact(5, EXPIRED), contact(6, EXPIRED)],
      // Newsletter keeps rows for a year from SubscribedAt and is erased by delete.
      newsletters: [{ Id: 20, UserId: 42, Email: 'ann@example.com', SubscribedAt: ago(366) }, { Id: 21, UserId: 7, Email: 'bob@example.com', SubscribedAt: ago(364) }],
      newsletter_tags: [{ Id: 1, NewsletterId: 20, Label: 'vip' }, { Id: 2, NewsletterId: 21, Label: 'new' }],
    });
    first = await retain();
  });
  after(shutdown);

  it('blanks Phone of the expired rows only, Handle to its unique erased value', async () => {
    expect(await row('contacts', 1)).to.include({ Phone: null, Handle: 'erased:contacts:1' });
    expect(await row('contacts', 2)).to.include({ Phone: '+48 600 000 002', Handle: 'h2' });
    expect(await row('contacts', 6)).to.include({ Phone: null, Handle: 'erased:contacts:6' });
  });

  it('counts from CreatedAt: a later UpdatedAt does not postpone retention', async () => {
    expect(await row('contacts', 4)).to.include({ Phone: null });
  });

  it('never expires a row whose CreatedAt is NULL', async () => {
    expect(await row('contacts', 3)).to.include({ Phone: '+48 600 000 003', Handle: 'h3' });
  });

  it('deletes an expired newsletter after nullifying the tag that references it', async () => {
    expect(await row('newsletters', 20)).to.eq(undefined);
    expect(await row('newsletters', 21)).to.include({ Email: 'bob@example.com' });
    expect(await row('newsletter_tags', 1)).to.include({ NewsletterId: null, Label: 'vip' });
    expect(await row('newsletter_tags', 2)).to.include({ NewsletterId: 21 });
  });

  it('reports the counts per model', () => {
    expect(first).to.deep.eq({ blanked: { Contact: 4 }, deleted: { Newsletter: 1 }, failed: {} });
  });

  it('writes nothing on a second run', async () => {
    expect(await retain()).to.deep.eq({ blanked: {}, deleted: {}, failed: {} });
  });
});

let concurrent: { readonly model: string; readonly onRead?: true | 'in-transaction'; readonly write: () => Promise<unknown> } | undefined;

/**
 * Stands in for another writer: runs once, just before retention's first write (or `onRead`, read) of the model;
 * `'in-transaction'`: its first read inside a transaction on any connection, after the plan-time reads.
 */
class ConcurrentWriter extends QueryMiddleware {
  public async beforeQueryExecution(query: QueryBuilder): Promise<void> {
    const run = concurrent;
    if (!run || query.Model?.name !== run.model || !(run.onRead ? query instanceof SelectQueryBuilder : query instanceof UpdateQueryBuilder || query instanceof DeleteQueryBuilder)) return;
    if (run.onRead === 'in-transaction' && ![...(await DI.resolve(Orm)).Connections.values()].some((d) => d.Transactions.Current !== undefined)) return;
    concurrent = undefined;
    await run.write();
  }
}

const locks: (string | undefined)[] = [];

/** Records the row lock of each read of Subscription inside a transaction. */
class RowLocks extends QueryMiddleware {
  public async beforeQueryExecution(query: QueryBuilder): Promise<void> {
    if (query instanceof SelectQueryBuilder && query.Model?.name === 'Subscription' && (await sqlite()).Transactions.Current !== undefined) locks.push(query.RowLock ?? 'none');
  }
}

describe('retention of particular rows, and racing another writer', function () {
  this.timeout(30000);

  afterEach(shutdown);

  it('nullifies a reference shared by expired rows read in different chunks once', async () => {
    await boot({ extra: SubscriberTag, config: { privacy: { retention: { batch: 2 } } } });
    await seed({
      newsletters: [20, 21, 22].map((Id) => ({ Id, UserId: Id === 21 ? 7 : 42, Email: `${Id}@example.com`, SubscribedAt: ago(366) })),
      subscriber_tags: [{ Id: 1, NewsletterUserId: 42 }],
    });
    expect(await retain()).to.deep.eq({ blanked: {}, deleted: { Newsletter: 3 }, failed: {} });
    expect(await row('subscriber_tags', 1)).to.include({ NewsletterUserId: null });
  });

  it('deletes a row past both a model and a column retention, and blanks the younger row', async () => {
    await boot({ extra: CallLog });
    await seed({ call_logs: [{ Id: 1, Phone: 'p', Caller: 'c1', CreatedAt: ago(400) }, { Id: 2, Phone: 'q', Caller: 'c2', CreatedAt: ago(40) }] });
    expect(await retain()).to.deep.eq({ blanked: { CallLog: 1 }, deleted: { CallLog: 1 }, failed: {} });
    expect(await row('call_logs', 1)).to.eq(undefined);
    expect(await row('call_logs', 2)).to.include({ Phone: null, Caller: 'c2' });
  });

  it('blanks a row whose other personal column is already erased, and a soft-deleted row', async () => {
    await boot({ extra: Contact });
    await seed({ contacts: [{ ...contact(7, EXPIRED), Phone: null, DeletedAt: null }, { ...contact(8, EXPIRED), DeletedAt: ago(1) }] });
    expect((await retain()).blanked).to.deep.eq({ Contact: 2 });
    expect([await row('contacts', 7), await row('contacts', 8)].map((r) => [r?.Phone, r?.Handle])).to.deep.eq([[null, 'erased:contacts:7'], [null, 'erased:contacts:8']]);
  });

  it('refuses a column found NOT NULL after the registry was built, blanked to null', async () => {
    await boot({ extra: Contact, tables: false });
    await (await sqlite()).schema().createTable('contacts', (t) => {
      t.int('Id').primaryKey();
      t.text('Phone').notNull();
    });
    await (await DI.resolve(Orm)).reloadTableInfo();
    const err = await failure(retain());
    expect(err.result.failed.Contact).to.match(/Contact.Phone: the column is NOT NULL, so retention needs an erasedValue/);
  });

  it('nullifies a key on another connection, in its own transaction, before the delete', async () => {
    await boot({ extra: RemoteTag });
    await seed({ newsletters: [{ Id: 20, UserId: 42, Email: 'ann@example.com', SubscribedAt: ago(366) }] });
    const remote = (await DI.resolve(Orm)).Connections.get('remote');
    await remote?.insert().into('remote_tags').values([{ Id: 1, NewsletterId: 20, Text: 'x' }]);
    expect((await retain()).deleted).to.deep.eq({ Newsletter: 1 });
    expect((await remote?.select<Row[]>().from('remote_tags').where('Id', 1))?.[0]).to.include({ NewsletterId: null });
  });

  it('reads the keys again before a nullify on another connection', async () => {
    concurrent = { model: 'RemoteTag', onRead: true, write: async () => await (await sqlite()).update().in('newsletters').update({ SubscribedAt: NOW.toISOString() }).where('Id', 20) };
    await boot({ extra: RemoteTag, register: (c: IContainer) => c.register(ConcurrentWriter).as(QueryMiddleware) });
    await seed({ newsletters: [{ Id: 20, UserId: 42, Email: 'ann@example.com', SubscribedAt: ago(366) }] });
    const remote = (await DI.resolve(Orm)).Connections.get('remote');
    await remote?.insert().into('remote_tags').values([{ Id: 1, NewsletterId: 20, Text: 'x' }]);
    expect(await retain()).to.deep.eq({ blanked: {}, deleted: {}, failed: {} });
    expect((await remote?.select<Row[]>().from('remote_tags').where('Id', 1))?.[0]).to.include({ NewsletterId: 20 });
  });

  it('reports a reference on another connection unlinked from a row refreshed after its keys were read again', async () => {
    concurrent = { model: 'RemoteTag', write: async () => await (await sqlite()).update().in('newsletters').update({ SubscribedAt: NOW.toISOString() }).where('Id', 20) };
    await boot({ extra: RemoteTag, register: (c: IContainer) => c.register(ConcurrentWriter).as(QueryMiddleware) });
    await seed({
      newsletters: [
        { Id: 20, UserId: 42, Email: 'ann@example.com', SubscribedAt: ago(366) },
        { Id: 21, UserId: 43, Email: 'bob@example.com', SubscribedAt: ago(366) },
      ],
    });
    const remote = (await DI.resolve(Orm)).Connections.get('remote');
    // Tag 2 lost the deleted newsletter 21, so the message names tag 1 only.
    await remote?.insert().into('remote_tags').values([
      { Id: 1, NewsletterId: 20, Text: 'x' },
      { Id: 2, NewsletterId: 21, Text: 'y' },
    ]);
    const err = await failure(retain());
    expect(err.result.failed.Newsletter).to.match(/rows 20 were refreshed during the run after RemoteTag\.NewsletterId of rows 1 on another connection was set to NULL/);
    expect(err.result.deleted).to.deep.eq({ Newsletter: 1 });
    expect(await row('newsletters', 20)).to.include({ Email: 'ann@example.com' });
  });

  it('does not report a reference on another connection of a row still expired after the model rolls back', async () => {
    // On sqlite the refresh joins retention's transaction and rolls back with it, so 20 is still expired afterwards.
    concurrent = { model: 'NewsletterTag', write: async () => await (await sqlite()).update().in('newsletters').update({ SubscribedAt: NOW.toISOString() }).where('Id', 20) };
    await boot({ extra: [NewsletterTag, RemoteTag], register: (c: IContainer) => c.register(ConcurrentWriter).as(QueryMiddleware) });
    await seed({ newsletters: [{ Id: 20, UserId: 42, Email: 'ann@example.com', SubscribedAt: ago(366) }], newsletter_tags: [{ Id: 1, NewsletterId: 20, Label: 'vip' }] });
    await (await DI.resolve(Orm)).Connections.get('remote')?.insert().into('remote_tags').values([{ Id: 1, NewsletterId: 20, Text: 'x' }]);
    const message = (await failure(retain())).result.failed.Newsletter;
    expect(message).to.match(/rows 20 were refreshed after their references were read; rolled back/);
    expect(message).not.to.match(/on another connection/);
  });

  it('reports a reference on another connection unlinked from a refreshed row when the model rolls back', async () => {
    const resubscribe = (Id: number) => async () => await (await sqlite()).update().in('newsletters').update({ SubscribedAt: NOW.toISOString() }).where('Id', Id);
    // ConcurrentWriter clears `concurrent` before the write, so the write arms the next one.
    concurrent = {
      model: 'RemoteTag',
      write: async () => {
        await resubscribe(20)();
        concurrent = { model: 'NewsletterTag', write: resubscribe(22) };
      },
    };
    await boot({ extra: [NewsletterTag, RemoteTag], register: (c: IContainer) => c.register(ConcurrentWriter).as(QueryMiddleware) });
    await seed({ newsletters: [20, 22].map((Id) => ({ Id, UserId: Id, Email: `${Id}@example.com`, SubscribedAt: ago(366) })), newsletter_tags: [{ Id: 1, NewsletterId: 22, Label: 'vip' }] });
    await (await DI.resolve(Orm)).Connections.get('remote')?.insert().into('remote_tags').values([{ Id: 1, NewsletterId: 20, Text: 'x' }]);
    const message = (await failure(retain())).result.failed.Newsletter;
    expect(message).to.match(/rows 22 were refreshed after their references were read; rolled back/);
    expect(message).to.match(/rows 20 were refreshed during the run after RemoteTag\.NewsletterId of rows 1 on another connection was set to NULL/);
  });

  it('reports only the refreshed rows of the run that own a value unlinked on another connection, matched as the database compares', async () => {
    concurrent = { model: 'RemoteSubscriptionNote', write: async () => await (await sqlite()).update().in('subscriptions').update({ CreatedAt: NOW.toISOString() }).where('Id', 1) };
    await boot({ extra: [Subscription, RemoteSubscriptionNote], register: (c: IContainer) => c.register(ConcurrentWriter).as(QueryMiddleware) });
    // Subscription 2 owns the same value under NOCASE but was never expired, so it is not this run's to report.
    await seed({ subscriptions: [{ Id: 1, Email: 'Ann@Example.com', CreatedAt: ago(366) }, { Id: 2, Email: 'ann@example.com', CreatedAt: ago(1) }] });
    await (await DI.resolve(Orm)).Connections.get('remote')?.insert().into('remote_subscription_notes').values([{ Id: 1, SubscriptionEmail: 'ann@example.com' }]);
    const message = (await failure(retain())).result.failed.Subscription;
    expect(message).to.match(/^privacy: retention of Subscription is written, but rows 1 were refreshed during the run after RemoteSubscriptionNote\.SubscriptionEmail of rows 1 on another connection was set to NULL/);
  });

  it('leaves a row whose from column moved past the cutoff after the keys were read', async () => {
    concurrent = { model: 'Contact', write: async () => await (await sqlite()).update().in('contacts').update({ Phone: 'new', CreatedAt: NOW.toISOString() }).where('Id', 1) };
    await boot({ extra: Contact, register: (c: IContainer) => c.register(ConcurrentWriter).as(QueryMiddleware) });
    await seed({ contacts: [contact(1, EXPIRED)] });
    expect(await retain()).to.deep.eq({ blanked: {}, deleted: {}, failed: {} });
    expect(await row('contacts', 1)).to.include({ Phone: 'new', Handle: 'h1' });
  });

  it('keeps a row re-subscribed after the keys were read', async () => {
    concurrent = { model: 'Newsletter', write: async () => await (await sqlite()).update().in('newsletters').update({ SubscribedAt: NOW.toISOString() }).where('Id', 20) };
    await boot({ extra: NewsletterTag, register: (c: IContainer) => c.register(ConcurrentWriter).as(QueryMiddleware) });
    await seed({ newsletters: [{ Id: 20, UserId: 42, Email: 'ann@example.com', SubscribedAt: ago(366) }] });
    expect(await retain()).to.deep.eq({ blanked: {}, deleted: {}, failed: {} });
    expect(await row('newsletters', 20)).to.include({ Email: 'ann@example.com' });
  });

  it('does not unlink a reference of a row re-subscribed after the keys were read', async () => {
    concurrent = { model: 'NewsletterTag', write: async () => await (await sqlite()).update().in('newsletters').update({ SubscribedAt: NOW.toISOString() }).where('Id', 20) };
    await boot({ extra: NewsletterTag, register: (c: IContainer) => c.register(ConcurrentWriter).as(QueryMiddleware) });
    await seed({ newsletters: [{ Id: 20, UserId: 42, Email: 'ann@example.com', SubscribedAt: ago(366) }], newsletter_tags: [{ Id: 1, NewsletterId: 20, Label: 'vip' }] });
    expect((await failure(retain())).result.failed.Newsletter).to.match(/rows 20 were refreshed after their references were read; rolled back/);
    expect(await row('newsletters', 20)).to.include({ Email: 'ann@example.com' });
    expect(await row('newsletter_tags', 1)).to.include({ NewsletterId: 20 });
  });

  it('keeps the references of a row refreshed before the transaction reads the keys again', async () => {
    concurrent = { model: 'RemoteTag', onRead: true, write: async () => await (await sqlite()).update().in('newsletters').update({ SubscribedAt: NOW.toISOString() }).where('Id', 20) };
    await boot({ extra: [NewsletterTag, RemoteTag], register: (c: IContainer) => c.register(ConcurrentWriter).as(QueryMiddleware) });
    await seed({ newsletters: [{ Id: 20, UserId: 42, Email: 'ann@example.com', SubscribedAt: ago(366) }], newsletter_tags: [{ Id: 1, NewsletterId: 20, Label: 'vip' }] });
    expect(await retain()).to.deep.eq({ blanked: {}, deleted: {}, failed: {} });
    expect(await row('newsletter_tags', 1)).to.include({ NewsletterId: 20 });
  });

  it('counts and tells only the rows it deleted, not one another writer deleted after the keys were read', async () => {
    const retained: string[][] = [];
    class Retained extends PrivacyListener {
      public on(event: PrivacyEvent): Promise<void> {
        if (event.type === 'retained') retained.push([...event.keys]);
        return Promise.resolve();
      }
    }
    concurrent = { model: 'RemoteTag', onRead: true, write: async () => await (await sqlite()).del().from('newsletters').where('Id', 21) };
    await boot({
      extra: [NewsletterTag, RemoteTag],
      register: (c: IContainer) => {
        c.register(ConcurrentWriter).as(QueryMiddleware);
        c.register(Retained).as(PrivacyListener);
      },
    });
    await seed({ newsletters: [20, 21].map((Id) => ({ Id, UserId: Id, Email: `${Id}@example.com`, SubscribedAt: ago(366) })) });
    expect(await retain()).to.deep.eq({ blanked: {}, deleted: { Newsletter: 1 }, failed: {} });
    expect(retained).to.deep.eq([['20']]);
  });

  it('deletes the other rows when a row without references was refreshed after the keys were read', async () => {
    concurrent = { model: 'NewsletterTag', write: async () => await (await sqlite()).update().in('newsletters').update({ SubscribedAt: NOW.toISOString() }).where('Id', 21) };
    await boot({ extra: NewsletterTag, register: (c: IContainer) => c.register(ConcurrentWriter).as(QueryMiddleware) });
    const newsletters = [20, 21].map((Id) => ({ Id, UserId: Id, Email: `${Id}@example.com`, SubscribedAt: ago(366) }));
    await seed({ newsletters, newsletter_tags: [{ Id: 1, NewsletterId: 20, Label: 'vip' }] });
    expect(await retain()).to.deep.eq({ blanked: {}, deleted: { Newsletter: 1 }, failed: {} });
    expect(await row('newsletters', 20)).to.eq(undefined);
    expect(await row('newsletters', 21)).to.include({ Email: '21@example.com' });
    expect(await row('newsletter_tags', 1)).to.include({ NewsletterId: null });
  });

  it('fails the model when a row whose reference matched in another case was refreshed after the read', async () => {
    concurrent = { model: 'SubscriptionNote', write: async () => await (await sqlite()).update().in('subscriptions').update({ CreatedAt: NOW.toISOString() }).where('Id', 1) };
    await boot({ extra: [Subscription, SubscriptionNote], register: (c: IContainer) => c.register(ConcurrentWriter).as(QueryMiddleware) });
    await seed({ subscriptions: [{ Id: 1, Email: 'Ann@Example.com', CreatedAt: ago(366) }], subscription_notes: [{ Id: 1, SubscriptionEmail: 'ann@example.com' }] });
    expect((await failure(retain())).result.failed.Subscription).to.match(/rows 1 were refreshed after their references were read; rolled back/);
    expect(await row('subscription_notes', 1)).to.include({ SubscriptionEmail: 'ann@example.com' });
  });

  it('nulls a reference to the non-key value a row holds when the transaction reads it, not the planned one', async () => {
    concurrent = {
      model: 'Subscription',
      onRead: 'in-transaction',
      write: async () => {
        await (await sqlite()).update().in('subscriptions').update({ Email: 'new@example.com' }).where('Id', 1);
        await (await sqlite()).insert().into('subscription_notes').values([{ Id: 2, SubscriptionEmail: 'new@example.com' }]);
      },
    };
    await boot({ extra: [Subscription, SubscriptionNote], register: (c: IContainer) => c.register(ConcurrentWriter).as(QueryMiddleware) });
    await seed({ subscriptions: [{ Id: 1, Email: 'old@example.com', CreatedAt: ago(366) }], subscription_notes: [{ Id: 1, SubscriptionEmail: 'old@example.com' }] });
    expect(await retain()).to.deep.eq({ blanked: {}, deleted: { Subscription: 1 }, failed: {} });
    expect(await row('subscription_notes', 2)).to.include({ SubscriptionEmail: null });
    // No longer the deleted row's value: another row may hold it now.
    expect(await row('subscription_notes', 1)).to.include({ SubscriptionEmail: 'old@example.com' });
  });

  it('nulls a reference on another connection to the non-key value read just before its nullify', async () => {
    concurrent = {
      model: 'Subscription',
      onRead: 'in-transaction',
      write: async () => {
        await (await sqlite()).update().in('subscriptions').update({ Email: 'new@example.com' }).where('Id', 1);
        await (await DI.resolve(Orm)).Connections.get('remote')?.insert().into('remote_subscription_notes').values([{ Id: 2, SubscriptionEmail: 'new@example.com' }]);
      },
    };
    await boot({ extra: [Subscription, RemoteSubscriptionNote], register: (c: IContainer) => c.register(ConcurrentWriter).as(QueryMiddleware) });
    await seed({ subscriptions: [{ Id: 1, Email: 'old@example.com', CreatedAt: ago(366) }] });
    const remote = (await DI.resolve(Orm)).Connections.get('remote');
    await remote?.insert().into('remote_subscription_notes').values([{ Id: 1, SubscriptionEmail: 'old@example.com' }]);
    expect(await retain()).to.deep.eq({ blanked: {}, deleted: { Subscription: 1 }, failed: {} });
    const notes = await remote?.select<Row[]>().from('remote_subscription_notes').orderBy('Id');
    expect(notes?.map((n) => n.SubscriptionEmail)).to.deep.eq(['old@example.com', null]);
  });

  it('fails the model when a reference on another connection holds the non-key value the transaction reads after its nullify', async () => {
    concurrent = {
      model: 'RemoteSubscriptionNote',
      write: async () => {
        await (await sqlite()).update().in('subscriptions').update({ Email: 'new@example.com' }).where('Id', 1);
        await (await DI.resolve(Orm)).Connections.get('remote')?.insert().into('remote_subscription_notes').values([{ Id: 2, SubscriptionEmail: 'new@example.com' }]);
      },
    };
    await boot({ extra: [Subscription, RemoteSubscriptionNote], register: (c: IContainer) => c.register(ConcurrentWriter).as(QueryMiddleware) });
    await seed({ subscriptions: [{ Id: 1, Email: 'old@example.com', CreatedAt: ago(366) }] });
    const remote = (await DI.resolve(Orm)).Connections.get('remote');
    await remote?.insert().into('remote_subscription_notes').values([{ Id: 1, SubscriptionEmail: 'old@example.com' }]);
    const err = await retain().catch((e: unknown) => e);
    expect(err).to.be.instanceOf(RetentionFailed);
    expect((err as RetentionFailed).result.failed.Subscription).to.match(/RemoteSubscriptionNote rows 2 still referencing deleted Subscription rows/);
    expect(await row('subscriptions', 1)).to.include({ Email: 'new@example.com' });
  });

  it("locks the rows it reads inside the delete's transaction, so a change of their values waits for the delete", async () => {
    locks.length = 0;
    await boot({ extra: [Subscription, SubscriptionNote], register: (c: IContainer) => c.register(RowLocks).as(QueryMiddleware) });
    await seed({ subscriptions: [{ Id: 1, Email: 'old@example.com', CreatedAt: ago(366) }], subscription_notes: [{ Id: 1, SubscriptionEmail: 'old@example.com' }] });
    expect(await retain()).to.deep.eq({ blanked: {}, deleted: { Subscription: 1 }, failed: {} });
    // The first read is the one the nullify and the delete act on; the later ones only check the outcome.
    expect(locks[0]).to.eq('update');
  });

  it('fails the model when a row referencing a deleted row was written after the keys were read', async () => {
    concurrent = { model: 'Newsletter', write: async () => await (await sqlite()).insert().into('newsletter_tags').values([{ Id: 9, NewsletterId: 20, Label: 'late' }]) };
    await boot({ extra: NewsletterTag, register: (c: IContainer) => c.register(ConcurrentWriter).as(QueryMiddleware) });
    await seed({ newsletters: [{ Id: 20, UserId: 42, Email: 'ann@example.com', SubscribedAt: ago(366) }] });
    const err = await failure(retain());
    expect(err.result.failed.Newsletter).to.match(/NewsletterTag rows 9 still referencing deleted Newsletter rows through NewsletterId/);
    expect(await row('newsletters', 20)).to.include({ Email: 'ann@example.com' });
  });
});

describe('retention with a blocked inward edge', function () {
  this.timeout(30000);

  before(async () => {
    await boot({ extra: [Contact, NewsletterLink] });
    await seed({
      contacts: [contact(1, EXPIRED)],
      newsletters: [{ Id: 20, UserId: 42, Email: 'ann@example.com', SubscribedAt: ago(366) }],
      newsletter_links: [{ Id: 1, NewsletterId: 20 }],
    });
  });
  after(shutdown);

  it('fails that model, runs the others, and rejects with RetentionFailed', async () => {
    const err = await failure(retain());
    expect(err.result.failed).to.have.keys(['Newsletter']);
    expect(err.result.failed.Newsletter).to.match(/NewsletterLink\.NewsletterId \(references-deleted-rows\)/);
    expect(err.result.blanked).to.deep.eq({ Contact: 1 });
    expect(await row('contacts', 1)).to.include({ Phone: null });
    expect(await row('newsletters', 20)).to.include({ Email: 'ann@example.com' });
  });

  it('puts the result of a failed run on the scheduled run before it rejects', async () => {
    const results: unknown[] = [];
    const err: unknown = await new PrivacyRetentionTask().execute({ result: (data: unknown): void => void results.push(data) }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).to.be.instanceOf(RetentionFailed);
    expect(results).to.deep.eq([{ blanked: {}, deleted: {}, failed: { Newsletter: err instanceof RetentionFailed ? err.result.failed.Newsletter : '' } }]);
  });
});

class History extends WriteObserver {
  public readonly keepsHistory = true;

  public interest(): CaptureInterest {
    return { columns: '*', transactional: false, unrecorded: [] };
  }

  public observe(_write: CapturedWrite): Promise<void> {
    return Promise.resolve();
  }
}

class AuditEraser extends PrivacyListener {
  public readonly required = true;
  public readonly erasesAudit = true;

  public on(): Promise<void> {
    return Promise.resolve();
  }
}

describe('retention with a history trail', function () {
  this.timeout(30000);

  afterEach(shutdown);

  async function bootHistory(listener?: typeof AuditEraser): Promise<void> {
    await boot({
      extra: Contact,
      register: (c: IContainer) => {
        c.register(History).as(WriteObserver);
        if (listener) c.register(listener).as(PrivacyListener);
      },
    });
    await seed({ contacts: [contact(1, EXPIRED)] });
  }

  it('refuses without a required listener that erases the audit, and writes nothing', async () => {
    await bootHistory();
    await expect(retain()).to.be.rejectedWith(PrivacyConfigError, /retention would leave personal data in the history trail \(.*Contact.*\); import @spinajs\/privacy\/audit/);
    expect(await row('contacts', 1)).to.include({ Handle: 'h1' });
  });

  it('runs with a required listener that erases the audit', async () => {
    await bootHistory(AuditEraser);
    expect((await retain()).blanked).to.include({ Contact: 1 });
  });
});

const told: PrivacyEvent[] = [];

class RequiredRecorder extends PrivacyListener {
  public readonly required = true;

  public on(event: PrivacyEvent): Promise<void> {
    told.push(event);
    return Promise.reject(new Error('audit store down'));
  }
}

describe('retention with a failing required listener', function () {
  this.timeout(30000);

  before(async () => {
    await boot({ extra: Contact, register: (c: IContainer) => c.register(RequiredRecorder).as(PrivacyListener) });
    await seed({ contacts: [contact(2, FRESH), contact(3, EXPIRED)] });
  });
  after(shutdown);

  it('fails the run, after telling the listener the keys of the retained rows', async () => {
    told.length = 0;
    const err = await failure(retain());
    expect(err.result.failed.Contact).to.match(/RequiredRecorder \(audit store down\)/);
    expect(told).to.have.length(1);
    expect(told[0]).to.include({ type: 'retained', model: 'Contact', table: 'contacts' });
    expect(told[0]).to.deep.include({ keys: ['3'] });
    // GV11-Q1 A: the rows are written before the listener is told, and stay written.
    expect(err.result.blanked).to.deep.eq({ Contact: 1 });
    expect(await row('contacts', 3)).to.include({ Phone: null, Handle: 'erased:contacts:3' });
  });
});

/** Contact counts as a tenant model; tenancy-orm does not confine it, so only the scope keeps the global run off it. */
class ContactIsTenant extends TestPersonalDataScope {
  public isTenantModel(model: ModelBaseClass): boolean {
    return model === Contact || super.isTenantModel(model);
  }
}

/** NewsletterTag counts as a tenant model: its key references the global Newsletter. */
class TagIsTenant extends TestPersonalDataScope {
  public isTenantModel(model: ModelBaseClass): boolean {
    return model === NewsletterTag || super.isTenantModel(model);
  }
}

/** Newsletter counts as a tenant model and its tags as global: a tag's key can name another tenant's newsletter. */
class NewsletterIsTenant extends TestPersonalDataScope {
  public isTenantModel(model: ModelBaseClass): boolean {
    return model === Newsletter || super.isTenantModel(model);
  }
}

class NewsletterAndTagAreTenant extends TestPersonalDataScope {
  public isTenantModel(model: ModelBaseClass): boolean {
    return model === Newsletter || model === NewsletterTag || super.isTenantModel(model);
  }
}

// The default scope, registered last: a test file that imports the tenancy subpath registered TenantPersonalDataScope after it.
class DefaultScope extends NoPersonalDataScope {}

describe('retention and the tenant scope', function () {
  this.timeout(30000);

  afterEach(shutdown);

  it('leaves tenant models to the per-tenant run', async () => {
    await boot({ extra: Contact, scope: false, register: (c: IContainer) => c.register(ContactIsTenant).as(PersonalDataScope) });
    await seed({ contacts: [contact(1, EXPIRED)] });
    const out = await retain();
    expect(out.blanked).to.not.have.property('Contact');
    expect(await row('contacts', 1)).to.include({ Handle: 'h1' });
  });

  it('fails a global delete model that a tenant model references, before any write', async () => {
    await boot({ extra: NewsletterTag, scope: false, register: (c: IContainer) => c.register(TagIsTenant).as(PersonalDataScope) });
    await seed({ newsletters: [{ Id: 20, UserId: 42, Email: 'ann@example.com', SubscribedAt: ago(366) }], newsletter_tags: [{ Id: 1, NewsletterId: 20, Label: 'vip' }] });
    const err = await failure(retain());
    expect(err.result.failed.Newsletter).to.match(/cannot delete Newsletter rows on the global run: the tenant model NewsletterTag\.NewsletterId references them, .* or make Newsletter a tenant model/);
    expect(await row('newsletters', 20)).to.include({ Email: 'ann@example.com' });
    expect(await row('newsletter_tags', 1)).to.include({ NewsletterId: 20 });
  });

  it('fails it with no expired row too, so the first run shows the configuration error', async () => {
    await boot({ extra: NewsletterTag, scope: false, register: (c: IContainer) => c.register(TagIsTenant).as(PersonalDataScope) });
    await seed({ newsletters: [{ Id: 20, UserId: 42, Email: 'ann@example.com', SubscribedAt: ago(10) }] });
    const err = await failure(retain());
    expect(err.result.failed.Newsletter).to.match(/on the global run: the tenant model NewsletterTag\.NewsletterId/);
  });

  it('fails a tenant delete model that a global model references, before any write', async () => {
    await boot({ extra: NewsletterTag, scope: false, register: (c: IContainer) => c.register(NewsletterIsTenant).as(PersonalDataScope) });
    await seed({ newsletters: [{ Id: 20, UserId: 42, Email: 'ann@example.com', SubscribedAt: ago(366) }], newsletter_tags: [{ Id: 1, NewsletterId: 20, Label: 'vip' }] });
    const err = await failure(runInTenant('acme', () => applyRetention({ scope: 'tenant', now: NOW })));
    expect(err.result.failed.Newsletter).to.match(/cannot delete Newsletter rows inside a tenant: the global model NewsletterTag\.NewsletterId references them, .* or make NewsletterTag a tenant model/);
    expect(await row('newsletters', 20)).to.include({ Email: 'ann@example.com' });
    expect(await row('newsletter_tags', 1)).to.include({ NewsletterId: 20 });
  });

  it('deletes a tenant model that tenant models reference, inside the tenant', async () => {
    await boot({ extra: NewsletterTag, scope: false, register: (c: IContainer) => c.register(NewsletterAndTagAreTenant).as(PersonalDataScope) });
    await seed({ newsletters: [{ Id: 20, UserId: 42, Email: 'ann@example.com', SubscribedAt: ago(366) }], newsletter_tags: [{ Id: 1, NewsletterId: 20, Label: 'vip' }] });
    const out = await runInTenant('acme', () => applyRetention({ scope: 'tenant', now: NOW }));
    expect(out.deleted).to.deep.eq({ Newsletter: 1 });
    expect(await row('newsletter_tags', 1)).to.include({ NewsletterId: null });
  });

  it('runs tenant models only inside one tenant', async () => {
    await boot({ extra: Contact });
    await expect(applyRetention({ scope: 'tenant' })).to.be.rejectedWith(PrivacyConfigError, /inside one tenant/);
    await expect(runAcrossTenants('test', () => applyRetention({ scope: 'tenant' }))).to.be.rejectedWith(PrivacyConfigError, /inside one tenant/);
  });

  it('refuses while tenancy-orm is installed and @spinajs/privacy/tenancy is not imported', async () => {
    await boot({ extra: Contact, scope: false, register: (c: IContainer) => c.register(DefaultScope).as(PersonalDataScope) });
    await seed({ contacts: [contact(1, EXPIRED)] });
    await expect(retain()).to.be.rejectedWith(PrivacyConfigError, /import @spinajs\/privacy\/tenancy/);
    expect(await row('contacts', 1)).to.include({ Handle: 'h1' });
  });
});

describe('the retention schedule', function () {
  this.timeout(30000);

  before(async () => {
    await boot({ extra: Contact });
    await seed({ contacts: [contact(1, ago(800))] });
  });
  after(shutdown);

  it('is declared daily on the leader', () => {
    const declared = getScheduleDeclarations().find((d) => d.name === PRIVACY_RETENTION_SCHEDULE);
    expect(PRIVACY_RETENTION_SCHEDULE).to.eq('privacy.retention');
    expect(declared?.options).to.deep.eq({ every: '24h', runOn: 'leader', overlap: 'skip', misfire: 'run-once' });
  });

  it('runs the global models and puts the result on the run', async () => {
    const results: unknown[] = [];
    const out = await new PrivacyRetentionTask().execute({ result: (data: unknown): void => void results.push(data) });
    expect(out.blanked).to.include({ Contact: 1 });
    expect(results).to.deep.eq([out]);
  });
});

const inCapture = new AsyncLocalStorage<true>();
let hidden: { readonly model: string; readonly id: number } | undefined;

class FlaggingCaptureScope extends CaptureReadScope {
  public run<T>(fn: () => Promise<T>): Promise<T> {
    return inCapture.run(true, fn);
  }
}

/** Stands in for an authorization filter: hides one row from every statement outside the capture read scope. */
class HidesARow extends QueryMiddleware {
  public beforeQueryExecution(query: QueryBuilder): void {
    if (!hidden || query.Model?.name !== hidden.model || inCapture.getStore()) return;
    if (query instanceof SelectQueryBuilder) query.where('Id', '!=', hidden.id);
    if (query instanceof UpdateQueryBuilder) query.where('Id', '!=', hidden.id);
    if (query instanceof DeleteQueryBuilder) query.where('Id', '!=', hidden.id);
  }
}

describe('retention under a filter of the caller', function () {
  this.timeout(30000);

  beforeEach(async () => {
    hidden = undefined;
    await boot({
      extra: [Contact, NewsletterTag],
      register: (c: IContainer) => {
        c.register(FlaggingCaptureScope).as(CaptureReadScope);
        c.register(HidesARow).as(QueryMiddleware);
      },
    });
    await seed({
      contacts: [contact(1, EXPIRED), contact(6, EXPIRED)],
      newsletters: [{ Id: 20, UserId: 42, Email: 'ann@example.com', SubscribedAt: ago(366) }],
      newsletter_tags: [{ Id: 1, NewsletterId: 20, Label: 'vip' }],
    });
  });
  afterEach(shutdown);

  const cases: readonly (readonly [string, string, number, string])[] = [
    ['Contact', 'Contact', 1, 'wrote 1 of 2 Contact rows'],
    ['Newsletter', 'Newsletter', 20, 'deleted 0 of 1 Newsletter rows'],
    ['NewsletterTag', 'Newsletter', 1, 'wrote 0 of 1 NewsletterTag rows'],
  ];
  for (const [model, failing, id, what] of cases) {
    it(`finds the expired rows past the filter, and fails the model when the filter keeps ${model} ${id} from the write`, async () => {
      hidden = { model, id };
      const err = await failure(retain());
      expect(err.result.failed).to.have.keys([failing]);
      expect(Object.values(err.result.failed)[0]).to.include(`privacy: retention ${what}; a filter of the caller kept the others`);
      // The failing model's transaction rolled back; the other model ran.
      if (failing === 'Contact') {
        expect(await row('contacts', 6)).to.include({ Handle: 'h6' });
        expect(await row('newsletters', 20)).to.eq(undefined);
      } else {
        expect(await row('contacts', 6)).to.include({ Handle: 'erased:contacts:6' });
        expect(await row('newsletters', 20)).to.include({ Email: 'ann@example.com' });
        expect(await row('newsletter_tags', 1)).to.include({ NewsletterId: 20 });
      }
    });
  }

  it('fails the model when a row hidden by a filter of the caller is refreshed after its references were nullified', async () => {
    hidden = { model: 'Newsletter', id: 20 };
    concurrent = { model: 'NewsletterTag', write: async () => await (await sqlite()).update().in('newsletters').update({ SubscribedAt: NOW.toISOString() }).where('Id', 20) };
    await boot({
      extra: NewsletterTag,
      register: (c: IContainer) => {
        c.register(FlaggingCaptureScope).as(CaptureReadScope);
        c.register(HidesARow).as(QueryMiddleware);
        c.register(ConcurrentWriter).as(QueryMiddleware);
      },
    });
    await seed({ newsletters: [{ Id: 20, UserId: 42, Email: 'ann@example.com', SubscribedAt: ago(366) }], newsletter_tags: [{ Id: 1, NewsletterId: 20, Label: 'vip' }] });
    expect((await failure(retain())).result.failed.Newsletter).to.match(/rows 20 were refreshed after their references were read; rolled back/);
    expect(await row('newsletter_tags', 1)).to.include({ NewsletterId: 20 });
  });
});
