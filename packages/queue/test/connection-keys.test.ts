import { InvalidConfiguration, OptionsSchema, checkOptions } from '@spinajs/configuration';
import { expect } from 'chai';
import { QUEUE_CONNECTION_KEYS } from '../src/index.js';

@OptionsSchema({ type: 'object', required: ['name'], properties: { ...QUEUE_CONNECTION_KEYS } })
class Transport {}

const check = (extra: object = {}) => checkOptions(Transport, { service: 'Transport', name: 'broker', ...extra });

describe('QUEUE_CONNECTION_KEYS', () => {
  it('gives an entry the defaults every transport shares', () => {
    expect(check()).to.deep.equal({ service: 'Transport', name: 'broker', retryDelay: 0 });
  });

  it('refuses a negative retryDelay and an empty name', () => {
    expect(() => check({ retryDelay: -1 })).to.throw(InvalidConfiguration, /retryDelay/);
    expect(() => check({ name: '' })).to.throw(InvalidConfiguration, /name/);
  });
});
