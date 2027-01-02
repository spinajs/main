import * as chai from 'chai';
import 'mocha';

import { groupIds } from '../../src/ancestors/group-ids.js';

const expect = chai.expect;

describe('groupIds()', () => {
  it('keeps each id once, in first-seen order, and skips a ref without an id', () => {
    const refs = [{ type: 'task', id: 't2' }, { type: 'project', id: 'p1' }, { type: 'task' }, { type: 'task', id: 't1' }, { type: 'task', id: 't2' }];

    expect([...groupIds(refs)]).to.deep.equal([['task', ['t2', 't1']], ['project', ['p1']]]);
  });
});
