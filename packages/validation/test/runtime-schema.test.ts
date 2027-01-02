import 'mocha';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import '@spinajs/log';

import { DataValidator } from '../src/validator.js';

class RuntimeConfiguration extends FrameworkConfiguration {
  // The tests are written against no package config; the file sources would load every installed @spinajs package's.
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad() {
    return {
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
      validation: { allErrors: true, coerceTypes: true, useDefaults: true },
    };
  }
}

const form = (maxLength: number) => ({
  type: 'object',
  additionalProperties: false,
  required: ['name'],
  properties: { name: { type: 'string', maxLength }, due: { type: 'string', format: 'date' }, rate: { type: 'number' } },
});

describe('schemas made at run time', function () {
  this.timeout(30000);

  let validator: DataValidator;
  let createAjv: sinon.SinonSpy;

  beforeEach(async () => {
    DI.clearCache();
    DI.register(RuntimeConfiguration).as(Configuration);
    await DI.resolve(Configuration);
    createAjv = sinon.spy(DataValidator.prototype as unknown as { createAjv(o: object): unknown }, 'createAjv');
    validator = await DI.resolve(DataValidator);
  });

  afterEach(() => {
    sinon.restore();
    DI.unregister(RuntimeConfiguration);
    DI.clearCache();
  });

  it('give the results and errors of a call without type conversion', () => {
    const refused = { name: 'too long', due: 'never', rate: '5', secret: 'x' };
    const result = validator.tryValidateRuntimeSchema(form(3), refused);
    expect(result).to.deep.equal(validator.tryValidate(form(3), refused, { coerceTypes: false }));
    expect(result[1]!.map((e) => e.keyword)).to.have.members(['additionalProperties', 'maxLength', 'format', 'type']);
    expect(JSON.stringify(result[1])).to.not.include('too long');
    expect(validator.tryValidateRuntimeSchema(form(3), { name: 'abc', rate: 5 })).to.deep.equal([true, null]);
    expect(validator.tryValidateRuntimeSchema({ type: 'object' }, { rate: Infinity })[1]![0]).to.include({ keyword: 'type', instancePath: '/rate' });
  });

  it('follow the schema as it is at the call, not the object it was in before', () => {
    const schema = form(3);
    expect(validator.tryValidateRuntimeSchema(schema, { name: 'abcd' })[0]).to.equal(false);
    schema.properties.name.maxLength = 4;
    expect(validator.tryValidateRuntimeSchema(schema, { name: 'abcd' })[0]).to.equal(true);
  });

  it('can share an $id and refer to registered schemas', () => {
    validator.addSchema({ $id: 'app.code', type: 'string', maxLength: 2 }, 'app.code');
    const schema = (key: string) => ({ $id: 'app.form', type: 'object', properties: { [key]: { $ref: 'app.code' }, late: { $ref: 'app.late' } } });
    validator.tryValidateRuntimeSchema({ type: 'object' }, {});
    validator.addSchema({ $id: 'app.late', type: 'string' }, 'app.late');

    expect(validator.tryValidateRuntimeSchema(schema('a'), { a: 'abc' })[0]).to.equal(false);
    expect(validator.tryValidateRuntimeSchema(schema('b'), { b: 'ab', late: 'abc' })[0]).to.equal(true);
    expect(validator.hasSchema('app.form')).to.equal(false);
  });

  it('follow a registered schema that was removed and added again with other rules', () => {
    const accepts = (code: string) => validator.tryValidateRuntimeSchema({ type: 'object', properties: { code: { $ref: 'app.code' } } }, { code })[0];
    const replace = (maxLength: number) => {
      validator.removeSchema('app.code');
      validator.addSchema({ $id: 'app.code', type: 'string', maxLength }, 'app.code');
    };
    replace(2);
    expect([accepts('ab'), accepts('abcd')]).to.deep.equal([true, false]);
    replace(9);
    expect(accepts('abcd')).to.equal(true);
    replace(2);
    expect(accepts('abcd')).to.equal(false);
    validator.removeSchema('app.code');
    expect(() => accepts('ab')).to.throw(/app\.code/);
  });

  it('throw on every call when they break the meta-schema', () => {
    const call = () => validator.tryValidateRuntimeSchema({ type: 'object', properties: { name: { type: 'string', maxLength: -1 } } }, { name: 'a' });
    expect(call).to.throw(/schema is invalid/);
    expect(call).to.throw(/schema is invalid/);
  });

  it('are dropped together with their Ajv instance when there are 2000, and work again', () => {
    const check = (from: number, to: number) => {
      for (let maximum = from; maximum <= to; maximum++) {
        const schema = { type: 'object', properties: { rate: { type: 'number', maximum } } };
        expect(validator.tryValidateRuntimeSchema(schema, { rate: maximum })[0]).to.equal(true);
        expect(validator.tryValidateRuntimeSchema(schema, { rate: maximum + 1 })[0]).to.equal(false);
      }
    };
    check(1, 2000);
    check(1, 2000);
    expect(createAjv.callCount).to.equal(2);

    check(2001, 2001);
    expect(createAjv.callCount).to.equal(3);
    check(1, 2);
    check(2001, 2001);
    expect(createAjv.callCount).to.equal(3);
  });
});
