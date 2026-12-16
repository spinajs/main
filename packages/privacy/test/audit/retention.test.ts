import { expect } from 'chai';
import 'mocha';
import { MemoryAuditStore } from '@spinajs/audit/testing';

import { tellPrivacyListeners } from '../../src/index.js';
import { Order, User } from '../models/shop.js';
import { auditOptions, eventsOf } from '../support/audit.js';
import { boot, shutdown } from '../support/db.js';

const log = { warn: () => undefined };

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
