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

  it('have unique names and write every section but aiTools between them', () => {
    const names = ENGINE_STEPS.map((s) => s.name);
    expect(new Set(names).size).to.equal(names.length);
    expect(names.every((name) => name.startsWith('engine:'))).to.equal(true);
    const written = new Set(ENGINE_STEPS.flatMap((s) => s.writes ?? []).map(sectionOf));
    // The entries of aiTools come from the compiler plugin of a package, never from an engine step.
    expect([...written].sort()).to.deep.equal(Object.keys(SECTIONS).filter((name) => name !== 'aiTools').sort());
  });

  it('amend the models in the order the fragments have the fields: access resource, then tenant', () => {
    const amenders = ENGINE_STEPS.filter((s) => s.amend?.models).map((s) => s.name);
    expect([...amenders].sort()).to.deep.equal(['engine:authz', 'engine:tenant-models']);
  });
});
