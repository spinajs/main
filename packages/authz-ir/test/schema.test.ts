import 'mocha';
import { expect } from 'chai';
import { Ajv2020 } from 'ajv/dist/2020.js';

import { POLICY_IR_SCHEMA } from '../src/index.js';
import { docsIR } from './fixtures/docs.js';

describe('POLICY_IR_SCHEMA', () => {
  const validate = new Ajv2020({ allErrors: true, strict: true }).compile(POLICY_IR_SCHEMA);

  it('accepts the docs fixture', () => {
    expect(validate(docsIR()), JSON.stringify(validate.errors)).to.equal(true);
  });

  it('round-trips through JSON', () => {
    expect(validate(JSON.parse(JSON.stringify(docsIR())))).to.equal(true);
  });

  it('rejects an unknown rewrite, a wrong version and a malformed subject type', () => {
    const bad = docsIR() as unknown as Record<string, unknown>;
    bad.version = 2;
    const ir = docsIR();
    ir.types.doc.permissions.edit = { bogus: 'x' } as never;
    const subject = docsIR();
    subject.types.doc.relations.banned.allowed = ['group#member#x'];
    expect(validate(bad)).to.equal(false);
    expect(validate(ir)).to.equal(false);
    expect(validate(subject)).to.equal(false);
  });

  it('accepts setsWithin on a relation and refuses an empty type name in it', () => {
    const ir = docsIR();
    ir.types.group.relations.member.setsWithin = ['folder'];
    expect(validate(ir), JSON.stringify(validate.errors)).to.equal(true);
    ir.types.group.relations.member.setsWithin = [''];
    expect(validate(ir)).to.equal(false);
  });

  it("accepts principal.companions 'refuse' and no other value there", () => {
    const refused = docsIR();
    refused.principal.companions = 'refuse';
    const other = docsIR() as unknown as { principal: Record<string, unknown> };
    other.principal.companions = 'allow';
    expect(validate(refused), JSON.stringify(validate.errors)).to.equal(true);
    expect(validate(other)).to.equal(false);
  });

  it('accepts companionsHold: true on a relation and no other value', () => {
    const ir = docsIR();
    ir.types.$global.relations.admin.companionsHold = true;
    const other = docsIR() as unknown as { types: { $global: { relations: { admin: Record<string, unknown> } } } };
    other.types.$global.relations.admin.companionsHold = false;
    expect(validate(ir), JSON.stringify(validate.errors)).to.equal(true);
    expect(validate(other)).to.equal(false);
  });

  it('accepts principalTypes on a caveat: a non-empty list of names', () => {
    const ir = docsIR();
    ir.caveats.not_frozen = { ...ir.caveats.not_frozen, principalTypes: ['user'] };
    const empty = docsIR();
    empty.caveats.not_frozen = { ...empty.caveats.not_frozen, principalTypes: [] };
    expect(validate(ir), JSON.stringify(validate.errors)).to.equal(true);
    expect(validate(empty)).to.equal(false);
  });
});
