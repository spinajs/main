import 'mocha';
import { expect } from 'chai';
import * as api from '../src/index.js';

describe('root exports of @spinajs/ai-tools', () => {
  it('are the contract and nothing else', () => {
    expect(Object.keys(api).sort()).to.deep.equal(['AI_TOOL_DEFAULTS', 'RESERVED_TOOL_GROUPS', 'TOOL_NAME', 'TOOL_NAME_MAX', 'toolGroupOf']);
  });

  it('give the defaults of the optional options, frozen', () => {
    expect(api.AI_TOOL_DEFAULTS).to.deep.equal({ effect: 'write', origin: 'untrusted' });
    expect(Object.isFrozen(api.AI_TOOL_DEFAULTS)).to.equal(true);
  });
});
