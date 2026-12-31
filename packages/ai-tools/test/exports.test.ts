import 'mocha';
import { expect } from 'chai';
import * as api from '../src/index.js';

describe('root exports of @spinajs/ai-tools', () => {
  it('are the contract and nothing else', () => {
    expect(Object.keys(api).sort()).to.deep.equal(['AI_TOOL_DEFAULTS', 'AI_TOOL_DESCRIPTOR', 'AI_TOOL_TARGETS', 'AiTool', 'RESERVED_TOOL_GROUPS', 'TOOL_NAME', 'TOOL_NAME_MAX', 'aiToolForRoute', 'aiToolMarksOf', 'fromArg', 'toolGroupOf']);
  });

  it('give the defaults of the optional options, frozen', () => {
    expect(api.AI_TOOL_DEFAULTS).to.deep.equal({ effect: 'write', origin: 'untrusted' });
    expect(Object.isFrozen(api.AI_TOOL_DEFAULTS)).to.equal(true);
  });

  it('keep the two keys that other packages read', () => {
    expect(api.AI_TOOL_DESCRIPTOR).to.equal(Symbol.for('@spinajs/ai-tools:marks'));
    expect(api.AI_TOOL_TARGETS.key).to.equal('__ai_tool_targets__');
  });
});
