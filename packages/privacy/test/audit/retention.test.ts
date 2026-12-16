import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { MemoryAuditStore } from '@spinajs/audit/testing';
import { DateTime } from 'luxon';

import { PrivacyConfigError, applyRetention, tellPrivacyListeners } from '../../src/index.js';
import { CallLog, Contact } from '../models/retention.js';
import { Order, User } from '../models/shop.js';
import { auditOptions, eventsOf } from '../support/audit.js';
import { boot, shutdown } from '../support/db.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const log = { warn: () => undefined };
// Three years on: every row written now is past Contact's two-year retention.
const LATER = new Date(Date.now() + 3 * 365 * 24 * 60 * 60 * 1000);

// The `retained` event as a retention run tells it after blanking rows; the run itself is tested with the scheduler task.
describe('privacy/audit: retention', function () {
  this.timeout(30000);

  before(async () => {
    await boot(auditOptions({ trails: { legal: { store: 'MemoryAuditStore' } }, keep: ['legal'] }));
    await User.insert({ Id: 42, Email: 'ann@example.com', Name: 'Ann' });
    for (const id of [10, 11]) await Order.insert({ Id: id, UserId: 42, DeliveryAddress: `street ${id}`, Amount: 5 });
    await Order.update({ DeliveryAddress: null }).where('Id', 10);
  });
  after(shutdown);

  it('redacts the history of the retained rows only, on every trail but the kept ones, and records no erasure', async () => {
    const outcome = await tellPrivacyListeners({ type: 'retained', model: 'Order', table: 'orders', keys: ['10'] }, log);
    expect(outcome.failures).to.deep.eq([]);
    expect(outcome.audit?.erased).to.deep.eq(['default', 'history']);
    expect(outcome.audit?.notErasable.map((n) => n.trail)).to.deep.eq(['security']);
    expect(eventsOf('history', 'orders', '10').map((e) => [e.action, e.redacted])).to.deep.eq([
      ['insert', true],
      ['update', true],
    ]);
    expect(eventsOf('history', 'orders', '11').map((e) => e.redacted)).to.deep.eq([false]);
    expect(eventsOf('history', 'users', '42').map((e) => e.redacted)).to.deep.eq([false]);
    expect(MemoryAuditStore.events('default').filter((e) => e.action === 'privacy.erasure')).to.deep.eq([]);
  });
});

describe('privacy/audit: applyRetention', function () {
  this.timeout(30000);

  afterEach(shutdown);

  async function seedContacts(): Promise<void> {
    for (const id of [1, 2]) await Contact.insert({ Id: id, Phone: `+48 600 000 00${id}`, Handle: `h${id}`, CreatedAt: DateTime.now() });
    await Contact.update({ Phone: '+48 600 000 009' }).where('Id', 1);
    await Order.insert({ Id: 10, UserId: 42, DeliveryAddress: 'street 10', Amount: 5 });
  }

  it('redacts the history of every retained row, the run’s own writes included, and leaves the other rows’', async () => {
    await boot({ ...auditOptions(), extra: Contact });
    await seedContacts();
    const result = await applyRetention({ scope: 'global', now: LATER });
    expect(result.blanked).to.include({ Contact: 2 });
    for (const id of ['1', '2']) {
      const events = eventsOf('history', 'contacts', id);
      expect(events.map((e) => e.action), `contacts:${id}`).to.include('update');
      expect(events.map((e) => e.redacted), `contacts:${id}`).to.not.include(false);
    }
    expect(eventsOf('history', 'contacts', '1')).to.have.length(3);
    expect(eventsOf('history', 'orders', '10').map((e) => e.redacted)).to.deep.eq([false]);
    expect(MemoryAuditStore.events('default').filter((e) => e.action === 'privacy.erasure')).to.deep.eq([]);
  });

  it('redacts the history of a row retention deletes, the delete event included', async () => {
    await boot({ ...auditOptions(), extra: CallLog });
    await CallLog.insert({ Id: 1, Phone: '+48 600 000 001', Caller: 'c1', CreatedAt: DateTime.now() });
    expect((await applyRetention({ scope: 'global', now: LATER })).deleted).to.deep.eq({ CallLog: 1 });
    expect(eventsOf('history', 'call_logs', '1').map((e) => [e.action, e.redacted])).to.deep.eq([
      ['insert', true],
      ['delete', true],
    ]);
  });

  it('lifts the history refusal of retention only once the recorder is registered', async () => {
    const { config } = auditOptions();
    await boot({ config, extra: Contact, register: () => MemoryAuditStore.clear() });
    await seedContacts();
    await expect(applyRetention({ scope: 'global', now: LATER })).to.be.rejectedWith(PrivacyConfigError, /retention would leave personal data in the history trail \(.*Contact.*\); import @spinajs\/privacy\/audit/);
    expect(eventsOf('history', 'contacts', '2').map((e) => e.action)).to.deep.eq(['insert']);
    expect((await Contact.where('Id', 2).first())?.Phone).to.eq('+48 600 000 002');
  });
});
