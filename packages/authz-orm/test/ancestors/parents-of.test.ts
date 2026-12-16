import * as chai from 'chai';
import 'mocha';

import { parentsOf } from '../../src/ancestors/middleware.js';

const expect = chai.expect;

const entry = { type: 'task', parents: [{ property: 'projectId', column: 'project_id', type: 'project', nullable: true }] };

describe('parentsOf (a move\'s parents from the capture)', () => {
  it('takes the parents of each after-image, none for a NULL parent', () => {
    const rows = [
      { id: 't1', before: { project_id: 'p1' }, after: { project_id: 'p2' } },
      { id: 't2', before: { project_id: 'p1' }, after: { project_id: null } },
    ];
    expect([...parentsOf(entry, rows)]).to.deep.equal([
      ['task:t1', [{ type: 'project', id: 'p2' }]],
      ['task:t2', []],
    ]);
  });

  it('leaves out a row whose after-image lacks the @Parent column, or that has none', () => {
    const rows = [
      { id: 't1', before: { project_id: 'p1' }, after: { title: 'x' } },
      { id: 't2', before: { project_id: 'p1' }, after: undefined },
    ];
    expect([...parentsOf(entry, rows)]).to.deep.equal([]);
  });
});
