import { AsyncLocalStorage } from 'node:async_hooks';

import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { CaptureReadScope, DeleteQueryBuilder, Orm, QueryMiddleware, SelectQueryBuilder, UpdateQueryBuilder } from '@spinajs/orm';
import type { QueryBuilder } from '@spinajs/orm';

import { ErasureFailed, PrivacyListener, privacy } from '../src/index.js';
import type { ErasureReport, PrivacyEvent } from '../src/index.js';
import { NewsletterTag } from './models/erase.js';
import { GRAPH_MODELS } from './models/graph.js';
import { boot, shutdown } from './support/db.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

type Row = Record<string, unknown>;

const inCapture = new AsyncLocalStorage<true>();
let hidden: { readonly model: string; readonly id: number } | undefined;
const told: PrivacyEvent[] = [];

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

class Recording extends PrivacyListener {
  public on(event: PrivacyEvent): Promise<void> {
    told.push(event);
    return Promise.resolve();
  }
}

async function row(table: string, id: number): Promise<Row | undefined> {
  const driver = (await DI.resolve(Orm)).Connections.get('sqlite');
  if (!driver) throw new Error('no sqlite connection');
  return (await driver.select<Row[]>().from(table).where('Id', id))[0];
}

// Device and Phonebook (shop.ts) are personal models no relation reaches.
const erase42 = (dryRun = false): Promise<ErasureReport> => privacy().erase({ type: 'users', id: 42 }, { allowUnreachable: true, dryRun });

const counts = (report: ErasureReport) => report.steps.map((s) => [s.model, s.action, s.rows, s.keys]);

describe('erase self-check and dry runs', function () {
  this.timeout(30000);

  beforeEach(async () => {
    hidden = undefined;
    told.length = 0;
    await boot({
      extra: [...GRAPH_MODELS.keys(), NewsletterTag],
      register: (c: IContainer) => {
        c.register(FlaggingCaptureScope).as(CaptureReadScope);
        c.register(HidesARow).as(QueryMiddleware);
        c.register(Recording).as(PrivacyListener);
      },
    });
    const driver = (await DI.resolve(Orm)).Connections.get('sqlite');
    if (!driver) throw new Error('no sqlite connection');
    await driver.insert().into('addresses').values([{ Id: 1, Street: 'Main 1' }]);
    await driver.insert().into('users').values([{ Id: 42, Email: 'ann@example.com', Name: 'Ann', AddressId: 1 }]);
    await driver.insert().into('orders').values([
      { Id: 10, UserId: 42, DeliveryAddress: 'Main 1', Amount: 5 },
      { Id: 11, UserId: 42, DeliveryAddress: 'Main 1', Amount: 6 },
    ]);
    await driver.insert().into('newsletters').values([{ Id: 20, UserId: 42, Email: 'ann@example.com', SubscribedAt: '2026-01-01 00:00:00' }]);
    await driver.insert().into('newsletter_tags').values([{ Id: 1, NewsletterId: 20, Label: 'vip' }]);
  });
  afterEach(shutdown);

  const cases: readonly (readonly [string, number, string])[] = [
    ['Order', 11, 'still hold personal data'],
    ['Newsletter', 20, 'are not deleted'],
    ['NewsletterTag', 1, 'still reference deleted rows through NewsletterId'],
    ['Address', 1, 'still hold personal data'],
  ];
  for (const [model, id, what] of cases) {
    it(`fails the step when a filter hid ${model} ${id} from the write, and rolls its connection back`, async () => {
      hidden = { model, id };
      const err: unknown = await erase42().then(
        () => undefined,
        (e: unknown) => e,
      );
      if (!(err instanceof ErasureFailed)) throw new Error('expected ErasureFailed');
      expect(err.message).to.include(`the self-check found ${model} rows ${id} ${what}`);
      expect([(await row('orders', 10))?.DeliveryAddress, (await row('users', 42))?.Email]).to.deep.eq(['Main 1', 'ann@example.com']);
    });
  }

  it('passes for a column erased to NULL and for a unique erased value', async () => {
    await erase42();
    expect((await row('orders', 11))?.DeliveryAddress).to.eq(null);
    expect((await row('users', 42))?.Email).to.eq('erased:users:42');
  });

  it('reports the keys a real run writes without writing or telling listeners', async () => {
    const dry = await erase42(true);
    expect(dry.dryRun).to.eq(true);
    expect(told).to.deep.eq([]);
    expect((await row('orders', 10))?.DeliveryAddress).to.eq('Main 1');
    expect(await row('newsletters', 20)).to.not.eq(undefined);
    expect((await row('newsletter_tags', 1))?.NewsletterId).to.eq(20);
    expect(counts(await erase42())).to.deep.eq(counts(dry));
  });
});
