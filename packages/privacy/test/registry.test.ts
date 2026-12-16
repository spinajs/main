import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { ModelBase } from '@spinajs/orm';

import { DataSubject, PrivacyConfigError, dataSubjectKey, registerPersonalData } from '../src/index.js';
import type { PersonalDataRegistry } from '../src/index.js';
import { BadDuration, BadNotNull, BadRetentionFrom, ConstantUniqueEmail, DeletedNotNull, GhostColumn, IndexedNickname, Keyless, NoTimestamps, SecondUsers, Staff, TableUniqueNullable } from './models/refused.js';
import { Device, Newsletter, Order, OrderNote, Phonebook, User } from './models/shop.js';
import { boot, shutdown } from './support/db.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const DAY = 86_400_000;

describe('personal-data registry', function () {
  this.timeout(30000);

  let reg: PersonalDataRegistry;
  const registry = (): PersonalDataRegistry => reg;

  describe('of the fixture models', () => {
    before(async () => {
      reg = await boot();
    });
    after(shutdown);

    it('resolves the personal columns of a marked model with their defaults', () => {
      const spec = registry().personal(Order)!;
      expect(spec.erase).to.eq('blank');
      expect(spec.columns.map((c) => [c.column, c.category, c.erased])).to.deep.eq([['DeliveryAddress', 'address', { kind: 'value', value: null }]]);
      expect([spec.table, spec.pk, spec.id, spec.connection]).to.deep.eq(['orders', 'Id', 'Order', 'sqlite']);
      expect(spec.columns[0].nullable).to.eq(true);
    });

    it('writes a distinct erased value per row for erasedValue unique', () => {
      const spec = registry().personal(User)!;
      const email = spec.columns.find((c) => c.column === 'Email')!;
      expect([registry().erasedValueOf(spec, email, 42), registry().erasedValueOf(spec, email, 7)]).to.deep.eq(['erased:users:42', 'erased:users:7']);
    });

    it('counts retention from CreatedAt and parses years', () => {
      const [phone] = registry().personal(Phonebook)!.columns;
      expect(phone.retention).to.deep.eq({ ms: 2 * 365 * DAY, from: 'CreatedAt' });
    });

    it('takes the columns a base class marks', () => {
      expect(registry().personal(Phonebook)!.columns.map((c) => [c.column, c.category])).to.deep.eq([['Phone', 'contact']]);
    });

    it('takes a column marked through registerPersonalData', () => {
      expect(registry().personal(OrderNote)!.columns.map((c) => [c.column, c.purpose])).to.deep.eq([['Text', 'delivery instructions']]);
    });

    it('resolves model-level retention', () => {
      const spec = registry().personal(Newsletter)!;
      expect([spec.erase, spec.retention]).to.deep.eq(['delete', { ms: 365 * DAY, from: 'SubscribedAt' }]);
    });

    it('lists every personal model the ORM loaded', () => {
      expect(registry().personalModels().map((s) => s.id).sort()).to.deep.eq(['Device', 'Newsletter', 'Order', 'OrderNote', 'Phonebook', 'User']);
    });

    it('names a data subject by its table unless a type is given', () => {
      expect(registry().subject('users').pk).to.eq('Id');
      expect(registry().subjects().map((s) => [s.id, s.type, s.table])).to.deep.eq([['User', 'users', 'users']]);
      expect(dataSubjectKey('users', 42)).to.eq('users:42');
    });

    it('refuses an unknown data subject type', () => {
      expect(() => registry().subject('customers')).to.throw(PrivacyConfigError, /customers/);
    });
  });

  describe('start-up refusals', () => {
    afterEach(shutdown);

    it('refuses a non-nullable personal column without erasedValue', async () => {
      await expect(boot({ extra: BadNotNull })).to.be.rejectedWith(PrivacyConfigError, /BadNotNull\.Name.*erasedValue/);
    });

    it('refuses a constant erasedValue on a unique column', async () => {
      await expect(boot({ extra: ConstantUniqueEmail })).to.be.rejectedWith(PrivacyConfigError, /ConstantUniqueEmail\.Email.*unique/);
    });

    it('refuses the default erased value on a column of a unique @Index', async () => {
      await expect(boot({ extra: IndexedNickname })).to.be.rejectedWith(PrivacyConfigError, /IndexedNickname\.Nickname.*unique/);
    });

    it('refuses retention on a model without CreatedAt or retentionFrom', async () => {
      await expect(boot({ extra: NoTimestamps })).to.be.rejectedWith(PrivacyConfigError, /NoTimestamps\.Phone.*retentionFrom/);
    });

    it('refuses a personal column the table does not have', async () => {
      await expect(boot({ extra: GhostColumn })).to.be.rejectedWith(PrivacyConfigError, /GhostColumn\.Ghost.*no such column/);
    });

    it('refuses a retention it cannot parse', async () => {
      await expect(boot({ extra: BadDuration })).to.be.rejectedWith(PrivacyConfigError, /BadDuration\.Phone.*soon/);
    });

    it('refuses a NOT NULL column without erasedValue on a model erased by delete', async () => {
      await expect(boot({ extra: DeletedNotNull })).to.be.rejectedWith(PrivacyConfigError, /DeletedNotNull\.Email.*erasedValue/);
    });

    it('refuses the default erased value on a column the table declares unique', async () => {
      await expect(boot({ extra: TableUniqueNullable })).to.be.rejectedWith(PrivacyConfigError, /TableUniqueNullable\.Email.*unique/);
    });

    it('refuses retentionFrom naming a column the table lacks', async () => {
      await expect(boot({ extra: BadRetentionFrom })).to.be.rejectedWith(PrivacyConfigError, /retentionFrom names ChangedAt/);
    });

    it('refuses a personal model without a single-column key', async () => {
      await expect(boot({ extra: Keyless })).to.be.rejectedWith(PrivacyConfigError, /Keyless.*single-column primary key/);
    });

    it('refuses two data subjects of one type', async () => {
      await expect(boot({ extra: SecondUsers })).to.be.rejectedWith(PrivacyConfigError, /type users is taken by/);
    });

    it('does not inherit a data subject mark', async () => {
      const staff = await boot({ extra: Staff });
      expect(staff.subjects().map((s) => s.id)).to.deep.eq(['User']);
      expect(staff.personal(Staff)!.table).to.eq('staff');
    });
  });

  describe('without table info', () => {
    after(shutdown);

    it('leaves nullability open when the table info is not loaded', async () => {
      reg = await boot({ tables: false });
      expect(registry().personal(Order)!.columns[0].nullable).to.eq(undefined);
      // Declared by @Uuid(), so the ORM has its descriptor, with the decorator default Nullable: false.
      expect(registry().personal(Device)!.columns[0].nullable).to.eq(undefined);
    });
  });

  describe('declarations', () => {
    it('refuses a category it does not know', () => {
      class Stray extends ModelBase<Stray> {}
      // As a plain JavaScript caller would pass it.
      expect(() => {
        Reflect.apply(registerPersonalData, undefined, [Stray, 'Notes', { category: 'secret' }]);
      }).to.throw(PrivacyConfigError, /Stray\.Notes.*secret/);
    });

    it('refuses a data subject type with a colon', () => {
      class Person extends ModelBase<Person> {}
      expect(() => DataSubject({ type: 'crm:people' })(Person)).to.throw(PrivacyConfigError, /crm:people/);
    });
  });
});
