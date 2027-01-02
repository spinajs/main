import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI } from '@spinajs/di';
import { OptimisticLockError } from '@spinajs/orm';
import type { CustomFieldsSpec } from '../src/custom-field-models.js';
import type { CustomFieldInput } from '../src/definition-input.js';
import type { CustomFieldDefinitionSet } from '../src/definition-set.js';
import { CustomFieldDefinitions } from '../src/definitions.js';
import { resetRows, storeValue, storedValues, useCustomFieldsApp } from './fixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const ENTITY = 'cfx_customers';
const color: CustomFieldInput = { key: 'color', type: 'string', labels: { en: 'Color' } };

/** Runs `rival` once, after a caller read the definitions and before it writes. */
class RacedDefinitions extends CustomFieldDefinitions {
  public rival: (() => Promise<unknown>) | undefined;

  public override async of(entity: string): Promise<CustomFieldDefinitionSet> {
    const set = await super.of(entity);
    const rival = this.rival;
    this.rival = undefined;
    await rival?.();
    return set;
  }
}

/** Fails once the stored values are written, before the definition is. */
class FailingDefinitions extends CustomFieldDefinitions {
  protected override async rewriteValues(...args: Parameters<CustomFieldDefinitions['rewriteValues']>): Promise<void> {
    await super.rewriteValues(...args);
    throw new Error('the next statement failed');
  }

  protected override async deleteValues(spec: CustomFieldsSpec, key: string): Promise<void> {
    await super.deleteValues(spec, key);
    throw new Error('the next statement failed');
  }
}

describe('CustomFieldDefinitions keeps a definition and its values together', () => {
  useCustomFieldsApp();
  let definitions: CustomFieldDefinitions;

  before(async () => {
    definitions = await DI.resolve(CustomFieldDefinitions);
  });

  beforeEach(async () => {
    await resetRows();
    await definitions.define(ENTITY, color);
    await storeValue({ customer_id: 1 }, 'cf:color', 'string', 'red');
  });

  const fields = async (entity = ENTITY) => (await definitions.of(entity)).fields.map((f) => `${f.Key} ${f.Type}`);

  describe('when another caller changed the definition after it was read', () => {
    let raced: RacedDefinitions;

    before(async () => {
      raced = await DI.resolve(RacedDefinitions);
    });

    it('refuses a second rename', async () => {
      raced.rival = () => definitions.change(ENTITY, 'color', { key: 'shade' });
      await expect(raced.change(ENTITY, 'color', { key: 'tone' })).to.be.rejectedWith(OptimisticLockError);
      expect(await fields()).to.deep.eq(['shade string']);
      expect(await storedValues()).to.deep.eq(['customer 1 cf:shade string']);
    });

    it('refuses a change of a removed field', async () => {
      raced.rival = () => definitions.remove(ENTITY, 'color');
      await expect(raced.change(ENTITY, 'color', { required: true })).to.be.rejectedWith(OptimisticLockError);
      expect(await fields()).to.deep.eq([]);
    });

    it('refuses a removal of a renamed field', async () => {
      raced.rival = () => definitions.change(ENTITY, 'color', { key: 'shade' });
      await expect(raced.remove(ENTITY, 'color')).to.be.rejectedWith(OptimisticLockError);
      expect(await fields()).to.deep.eq(['shade string']);
      expect(await storedValues()).to.deep.eq(['customer 1 cf:shade string']);
    });
  });

  describe('when a later statement fails', () => {
    let failing: FailingDefinitions;

    before(async () => {
      failing = await DI.resolve(FailingDefinitions);
    });

    const writes: [string, () => Promise<unknown>][] = [
      ['a rename', () => failing.change(ENTITY, 'color', { key: 'shade' })],
      ['a forced type change', () => failing.change(ENTITY, 'color', { type: 'boolean' }, { force: true })],
      ['a removal', () => failing.remove(ENTITY, 'color')],
    ];
    for (const [name, write] of writes) {
      it(`undoes ${name}`, async () => {
        await expect(write()).to.be.rejectedWith(/the next statement failed/);
        expect(await fields()).to.deep.eq(['color string']);
        expect(await storedValues()).to.deep.eq(['customer 1 cf:color string']);
      });
    }
  });

  describe('when another model keeps its values in the same table', () => {
    beforeEach(async () => {
      await definitions.define('cfx_suppliers', color);
      await storeValue({ supplier_id: 1 }, 'cf:color', 'string', 'blue');
    });

    it('renames only the values of its model', async () => {
      await definitions.change(ENTITY, 'color', { key: 'shade' });
      expect(await storedValues()).to.deep.eq(['customer 1 cf:shade string', 'supplier 1 cf:color string']);
      expect(await fields('cfx_suppliers')).to.deep.eq(['color string']);
    });

    it('counts only the values of its model for a type change', async () => {
      await definitions.remove('cfx_suppliers', 'color');
      await definitions.define('cfx_suppliers', color);
      await definitions.change('cfx_suppliers', 'color', { type: 'boolean' });
      expect(await storedValues()).to.deep.eq(['customer 1 cf:color string']);
    });

    it('deletes only the values of its model', async () => {
      await definitions.remove(ENTITY, 'color');
      expect(await storedValues()).to.deep.eq(['supplier 1 cf:color string']);
    });
  });
});
