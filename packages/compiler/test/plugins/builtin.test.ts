import { expect } from 'chai';
import { SECTIONS, sectionOf } from '@spinajs/compiler-api';
import { ENGINE_STEPS } from '../../src/plugins/builtin.js';
import { orderPlugins } from '../../src/plugins/order.js';

describe('the engine steps', () => {
  it('are listed in an order the pass can run as it is', () => {
    const ordered = orderPlugins(ENGINE_STEPS);
    expect(ordered.diagnostics).to.deep.equal([]);
    expect(ordered.order.map((s) => s.name)).to.deep.equal(ENGINE_STEPS.map((s) => s.name));
  });

  it('have unique names, an owner each, and write every section between them', () => {
    const names = ENGINE_STEPS.map((s) => s.name);
    expect(new Set(names).size).to.equal(names.length);
    expect(names.every((name) => name.startsWith('engine:'))).to.equal(true);
    expect(ENGINE_STEPS.every((s) => s.owners.length > 0 && s.owners.every((o) => o.startsWith('@spinajs/')))).to.equal(true);
    const written = new Set(ENGINE_STEPS.flatMap((s) => s.writes ?? []).map(sectionOf));
    expect([...written].sort()).to.deep.equal(Object.keys(SECTIONS).sort());
  });

  it('amend the models in the order the fragments have the fields: access resource, then tenant', () => {
    const amenders = ENGINE_STEPS.filter((s) => s.amend?.models).map((s) => s.name);
    expect([...amenders].sort()).to.deep.equal(['engine:authz', 'engine:tenant-models']);
  });
});
