import { InvalidConfiguration, OptionsSchema, checkOptions } from '@spinajs/configuration';
import { MAX_TIMER_MS } from '@spinajs/util';
import { expect } from 'chai';
import { QUEUE_CONNECTION_KEYS } from '../src/index.js';

@OptionsSchema({ type: 'object', required: ['name'], properties: { ...QUEUE_CONNECTION_KEYS } })
class Transport {}

const check = (extra: object = {}) => checkOptions(Transport, { service: 'Transport', name: 'broker', ...extra });

describe('QUEUE_CONNECTION_KEYS', () => {
  it('gives an entry the defaults every transport shares', () => {
    expect(check()).to.deep.equal({ service: 'Transport', name: 'broker', retryDelay: 0, shutdownTimeout: 10_000 });
  });

  it('refuses a negative retryDelay and an empty name', () => {
    expect(() => check({ retryDelay: -1 })).to.throw(InvalidConfiguration, /retryDelay/);
    expect(() => check({ name: '' })).to.throw(InvalidConfiguration, /name/);
  });

  it('takes a shutdownTimeout from 0 to the longest timer', () => {
    expect(check({ shutdownTimeout: 0 })).to.include({ shutdownTimeout: 0 });
    expect(check({ shutdownTimeout: MAX_TIMER_MS })).to.include({ shutdownTimeout: MAX_TIMER_MS });
    expect(() => check({ shutdownTimeout: -1 })).to.throw(InvalidConfiguration, /shutdownTimeout/);
    expect(() => check({ shutdownTimeout: MAX_TIMER_MS + 1 })).to.throw(InvalidConfiguration, /shutdownTimeout/);
  });
});
