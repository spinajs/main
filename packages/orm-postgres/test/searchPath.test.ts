import 'mocha';
import { expect } from 'chai';
import { hasSearchPathList, searchPathOf, searchPathSql } from '../src/index.js';

describe('search path of a postgres connection', () => {
  it('reads one schema, a list, and nothing', () => {
    expect(searchPathOf({ Options: { Schema: 'sales' } })).to.deep.equal(['sales']);
    expect(searchPathOf({ Options: { Schema: ['t_acme', 'public'] } })).to.deep.equal(['t_acme', 'public']);
    expect(searchPathOf({ Options: { Schema: '' } })).to.equal(undefined);
    expect(searchPathOf({ Options: { Schema: [] } })).to.equal(undefined);
    expect(searchPathOf({ Options: { Schema: ['', 7, 'public'] } })).to.deep.equal(['public']);
    expect(searchPathOf({ Options: {} })).to.equal(undefined);
    expect(searchPathOf({})).to.equal(undefined);
  });

  it('tells a list from a single schema', () => {
    expect(hasSearchPathList({ Options: { Schema: ['t_acme'] } })).to.equal(true);
    expect(hasSearchPathList({ Options: { Schema: 't_acme' } })).to.equal(false);
    expect(hasSearchPathList({})).to.equal(false);
  });

  it('quotes every schema of the path as an identifier', () => {
    expect(searchPathSql(['t_acme', 'Sales', 'a"b'])).to.equal('"t_acme", "Sales", "a""b"');
  });
});
