import * as chai from 'chai';
import 'mocha';

import { validatorOf } from '../../src/schemas/compile.js';

const expect = chai.expect;

describe('validatorOf', () => {
  it('compiles a schema object once', () => {
    const schema = { type: 'string' };
    expect(validatorOf(schema)).to.equal(validatorOf(schema));
  });

  it('compiles two schemas of one $id, each with its own rules', () => {
    const $id = 'authz.test.Same';
    const text = validatorOf({ $id, type: 'string' });
    const list = validatorOf({ $id, type: 'array', items: { type: 'string' } });
    expect([text('a'), text(['a']), list('a'), list(['a'])]).to.deep.equal([true, false, false, true]);
  });

  it('neither coerces a value nor fills a default in', () => {
    const validate = validatorOf({ type: 'object', properties: { n: { type: 'number' }, on: { type: 'boolean', default: true } } });
    const value = {};
    expect(validate(value)).to.equal(true);
    expect(value).to.deep.equal({});
    expect(validate({ n: '1' })).to.equal(false);
  });

  it('refuses a schema with a misspelled keyword or a format, on every call', () => {
    for (const [schema, text] of [
      [{ type: 'string', minLenght: 1 }, /unknown keyword: "minLenght"/],
      [{ type: 'string', format: 'email' }, /unknown format "email"/],
    ] as const) {
      expect(() => validatorOf(schema)).to.throw(text);
      expect(() => validatorOf(schema)).to.throw(text);
    }
  });
});
