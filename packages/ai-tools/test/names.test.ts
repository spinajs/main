import 'mocha';
import { expect } from 'chai';
import { InvalidArgument } from '@spinajs/exceptions';
import { RESERVED_TOOL_GROUPS, TOOL_NAME, TOOL_NAME_MAX, toolGroupOf } from '../src/index.js';
import { assertToolName } from '../src/names.js';

describe('tool names', () => {
  it('accepts two or more dotted parts of lower-case letters and digits', () => {
    for (const name of ['invoices.remind', 'teams.members.add', 'crm2.leads.top10']) {
      expect(TOOL_NAME.test(name), name).to.equal(true);
      expect(() => assertToolName(name), name).not.to.throw();
    }
  });

  it('refuses one part, upper case, a leading digit, other characters and empty parts', () => {
    for (const name of ['invoices', 'Invoices.remind', 'invoices.remindAll', 'invoices.2nd', '2crm.leads', 'invoices.re_mind', 'invoices.re-mind', 'invoices..remind', 'invoices.', '']) {
      expect(TOOL_NAME.test(name), name).to.equal(false);
      expect(() => assertToolName(name), name).to.throw(InvalidArgument, 'is not a tool name');
    }
  });

  it('refuses a name longer than the limit', () => {
    expect(TOOL_NAME_MAX).to.equal(48);
    const longest = 'invoices.'.padEnd(TOOL_NAME_MAX, 'a');
    expect(() => assertToolName(longest)).not.to.throw();
    expect(() => assertToolName(`${longest}a`)).to.throw(InvalidArgument, `the limit is ${TOOL_NAME_MAX}`);
  });

  it('refuses the reserved groups', () => {
    expect([...RESERVED_TOOL_GROUPS]).to.have.members(['agent', 'dev']);
    expect(() => assertToolName('dev.tax.rate')).to.throw(InvalidArgument, "reserved group 'dev'");
    expect(() => assertToolName('agent.memory.read')).to.throw(InvalidArgument, "reserved group 'agent'");
    expect(() => assertToolName('developers.list')).not.to.throw();
  });

  it('names the group of a tool', () => {
    expect(toolGroupOf('teams.members.add')).to.equal('teams');
    expect(toolGroupOf('teams')).to.equal('teams');
  });

  it('exports the rule frozen and without flags', () => {
    expect(Object.isFrozen(TOOL_NAME)).to.equal(true);
    expect(TOOL_NAME.flags).to.equal('');
  });
});
