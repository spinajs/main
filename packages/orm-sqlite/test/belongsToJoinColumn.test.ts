import { DI } from '@spinajs/di';
import { BelongsTo, Connection, Model, ModelBase, Primary, SingleRelation } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { bootUow, registerUowConnection, rows, UowAltOwner, UowAltTarget, UowBinOwner, UowBinTarget } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

@Connection('sqlite')
@Model('uow_alt_target')
class UowTargetById extends ModelBase {
  @Primary()
  public Id: number;

  public Code: string;
}

/** Two relations on one column: the first joins on Code, the second on the primary key of its target. */
@Connection('sqlite')
@Model('uow_alt_owner')
class UowSharedColumnOwner extends ModelBase {
  @Primary()
  public Id: number;

  public target_code: string;

  @BelongsTo(UowAltTarget, 'target_code', 'Code')
  public ByCode: SingleRelation<UowAltTarget>;

  @BelongsTo(UowTargetById, 'target_code')
  public ById: SingleRelation<UowTargetById>;
}

// UowAltOwner joins uow_alt_target on Code, not on its primary key.
describe('sqlite: a @BelongsTo that names its own join column stores that column', function () {
  this.timeout(10000);

  const stored = async () => (await rows<{ target_code: string }>('uow_alt_owner')).map((r) => r.target_code);
  const target = (code: string) => UowAltTarget.where({ Code: code }).first();

  /** Plain data that holds a model; the static signatures take a `SingleRelation` under the relation's name. */
  const holding = (key: 'Target' | 'target_code', model: UowAltTarget): object => ({ [key]: model });

  before(() => registerUowConnection());
  beforeEach(async () => {
    await bootUow();
    await UowAltTarget.insert([
      { Code: 'ALPHA', Label: 'first' },
      { Code: 'BETA', Label: 'second' },
    ]);
  });
  afterEach(() => DI.clearCache());

  describe('static writes', () => {
    it('insert() of an object with a model under the relation', async () => {
      await UowAltOwner.insert(holding('Target', await target('BETA')));

      expect(await stored()).to.deep.eq(['BETA']);
    });

    it('insert() of several objects', async () => {
      await UowAltOwner.insert([holding('Target', await target('BETA')), holding('Target', await target('ALPHA'))]);

      expect(await stored()).to.deep.eq(['BETA', 'ALPHA']);
    });

    it('update() of an object with a model under the relation', async () => {
      await UowAltOwner.insert({ target_code: 'ALPHA' });

      await UowAltOwner.update(holding('Target', await target('BETA'))).where({ Id: 1 });

      expect(await stored()).to.deep.eq(['BETA']);
    });

    it('insert() of a model built with a model under the foreign key', async () => {
      await UowAltOwner.insert(new UowAltOwner(holding('target_code', await target('BETA'))));

      expect(await stored()).to.deep.eq(['BETA']);
    });
  });

  describe('instance writes', () => {
    for (const key of ['Target', 'target_code'] as const) {
      for (const write of ['insert', 'save'] as const) {
        it(`${write}() of a new model with a model under ${key}`, async () => {
          const owner = new UowAltOwner(holding(key, await target('BETA')));
          expect(owner.target_code).to.eq('BETA');

          await owner[write]();

          expect(await stored()).to.deep.eq(['BETA']);
          expect(owner.IsDirty).to.be.false;
        });
      }

      for (const write of ['update', 'save'] as const) {
        it(`${write}() of a loaded model filled with a model under ${key}`, async () => {
          await UowAltOwner.insert({ target_code: 'ALPHA' });
          const owner = await UowAltOwner.where({ Id: 1 }).first();
          owner.fill(holding(key, await target('BETA')));

          await owner[write]();

          expect(await stored()).to.deep.eq(['BETA']);
        });
      }
    }
  });

  describe('conditions', () => {
    // The second target carries the primary key of the first one, BETA, as its code.
    beforeEach(async () => {
      await UowAltTarget.insert({ Code: '2', Label: 'third' });
      await UowAltOwner.insert(holding('Target', await target('BETA')));
      await UowAltOwner.insert(holding('Target', await target('2')));
    });

    for (const key of ['Target', 'target_code'] as const) {
      it(`where() by the model under ${key} finds the row that was stored with it`, async () => {
        const found = await UowAltOwner.where(holding(key, await target('BETA')));

        expect(found.map((o) => o.Id)).to.deep.eq([1]);
      });
    }

    it('update().where() by a model writes the row of that model', async () => {
      const alpha = await target('ALPHA');

      await UowAltOwner.update({ target_code: alpha.Code }).where(holding('Target', await target('BETA')));

      expect(await stored()).to.deep.eq(['ALPHA', '2']);
    });

    it('where() refuses a model without a value in the join column', async () => {
      const byNewTarget = async () => UowAltOwner.where(holding('Target', new UowAltTarget()));

      await expect(byNewTarget()).to.be.rejectedWith(/UowAltTarget.*Code/);
    });

    it('where() by a model with a binary uuid key finds the row', async () => {
      const bin = new UowBinTarget({ Id: '00000000-0000-4000-8000-000000000007', Name: 'bin' });
      await bin.insert();
      await UowBinOwner.insert(new UowBinOwner({ target_id: bin.Id }));

      const found = await UowBinOwner.where({ target_id: bin });

      expect(found.map((o) => o.Id)).to.deep.eq([1]);
    });
  });

  describe('two relations on one column', () => {
    // Row 1 belongs to target 2 by its primary key, row 2 to the same target by its code.
    let byId: UowTargetById;
    beforeEach(async () => {
      await UowSharedColumnOwner.insert([{ target_code: '2' }, { target_code: 'BETA' }]);
      byId = await UowTargetById.where({ Id: 2 }).first();
    });

    for (const key of ['ById', 'target_code'] as const) {
      it(`where() by a model of the second relation under ${key} compares its primary key`, async () => {
        const condition: object = { [key]: byId };

        const found = await UowSharedColumnOwner.where(condition);

        expect(found.map((o) => o.Id)).to.deep.eq([1]);
      });
    }

    it('destroy().where() by a model of the second relation deletes the row of that model', async () => {
      const condition: object = { ById: byId };

      await UowSharedColumnOwner.destroy().where(condition);

      expect(await stored()).to.deep.eq(['BETA']);
    });

    it('where() by a model of the first relation compares the column that one joins on', async () => {
      const condition: object = { ByCode: await target('BETA') };

      const found = await UowSharedColumnOwner.where(condition);

      expect(found.map((o) => o.Id)).to.deep.eq([2]);
    });

    it('a model of the second relation under the foreign key gives its primary key', () => {
      const values: object = { target_code: byId };

      expect(new UowSharedColumnOwner(values).target_code).to.eq(2);
    });
  });

  it('dehydrate() gives the join column of a target the foreign key column does not hold yet', async () => {
    const owner = new UowAltOwner();
    owner.Target.Value = await target('BETA');

    expect(owner.dehydrate()).to.include({ target_code: 'BETA' });
  });
});
