import { expect } from 'chai';
import 'mocha';
import { MemoryAuditStore } from '@spinajs/audit/testing';

import { Badge, Club } from '../models/audit.js';
import { NewsletterTag } from '../models/erase.js';
import { Newsletter, Order, OrderNote, User } from '../models/shop.js';
import { auditOptions } from '../support/audit.js';
import { boot, shutdown } from '../support/db.js';

const subjectsOf = (type: string): unknown[] =>
  MemoryAuditStore.events('history')
    .filter((e) => e.subject?.type === type)
    .map((e) => [e.action, e.subject?.id, e.dataSubject]);

describe('PersonalDataSubjectResolver', function () {
  this.timeout(30000);

  before(async () => {
    await boot({ ...auditOptions(), extra: [NewsletterTag, Club, Badge] });
    await User.insert({ Id: 42, Email: 'ann@example.com', Name: 'Ann' });
    await Order.insert({ Id: 10, UserId: 42, DeliveryAddress: 'Main 1', Amount: 5 });
    await Order.update({ DeliveryAddress: 'Side 2' }).where('Id', 10);
    await Order.destroy().where('Id', 10);
    await OrderNote.insert({ Id: 100, OrderId: 10, Text: 'ring twice' });
    await Newsletter.insert({ Id: 20, UserId: 42, Email: 'ann@example.com', SubscribedAt: '2026-01-01 00:00:00' });
    await NewsletterTag.insert({ Id: 1, NewsletterId: 20, Label: 'vip' });
    await Club.insert({ Id: 9, Code: 'gold-club' });
    await Badge.insert({ Id: 3, ClubId: 9, ClubCode: 'gold-club', Label: 'gold' });
  });
  after(shutdown);

  it('names users:42 on the history of user 42 and of an order of user 42, from after and from before', () => {
    expect(subjectsOf('users')).to.deep.eq([['insert', '42', 'users:42']]);
    expect(subjectsOf('orders')).to.deep.eq([
      ['insert', '10', 'users:42'],
      ['update', '10', 'users:42'],
      ['delete', '10', 'users:42'],
    ]);
    expect(subjectsOf('newsletters')).to.deep.eq([['insert', '20', 'users:42']]);
  });

  it('names club:9, by the @DataSubject type, on the club and on a badge whose key into the club only the club declares', () => {
    expect(subjectsOf('clubs')).to.deep.eq([['insert', '9', 'club:9']]);
    expect(subjectsOf('badges')).to.deep.eq([['insert', '3', 'club:9']]);
  });

  it('names nobody on a row two hops away or of a model that is not personal', () => {
    expect(subjectsOf('order_notes')).to.deep.eq([['insert', '100', undefined]]);
    expect(subjectsOf('newsletter_tags')).to.deep.eq([['insert', '1', undefined]]);
  });
});
