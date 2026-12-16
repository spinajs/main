import 'mocha';
import { expect } from 'chai';
import { DEFAULT_RULES } from '../../src/doctor/index.js';

describe('DEFAULT_RULES', () => {
  it('lists the rules in table order with unique codes', () => {
    const codes = DEFAULT_RULES.map((r) => r.code);
    expect(codes).to.deep.equal(['DI001', 'DI002', 'DI003', 'HTTP001', 'HTTP002', 'HTTP006', 'HTTP003', 'HTTP004', 'HTTP005', 'HTTP007', 'CFG001', 'CFG002', 'CFG003', 'CFG004', 'BLD001', 'ORM001', 'SCH003', 'SOCK001', 'AUTHZ003', 'AUTHZ004', 'AUTHZ005', 'AUTHZ007', 'AUTHZ008', 'AUTHZ009', 'AUTHZ001', 'AUTHZ002', 'AUTHZ006', 'WF001', 'WF002', 'WF003', 'SQL001', 'SQL002', 'SQL003', 'SQL004', 'SQL005', 'SQL006', 'SQL010', 'SQL011', 'TEN002', 'TEN003', 'TEN004', 'TEN005', 'TEN006', 'TEN007', 'TEN008', 'TEN009', 'TEN010', 'TEN011', 'TEN013', 'TEN014', 'CACHE001', 'CACHE004', 'CACHE002', 'CACHE003', 'CACHE005', 'CACHE010']);
    expect(new Set(codes).size).to.equal(codes.length);
    for (const r of DEFAULT_RULES) expect(r.describe, r.code).to.be.a('string').and.not.empty;
  });
});
