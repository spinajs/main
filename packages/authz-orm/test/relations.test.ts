import * as chai from 'chai';
import 'mocha';

import { userPrincipal } from '@spinajs/authz-testing';
import type { ModelBase } from '@spinajs/orm';

import { AccessResource, Owner, Relation } from '../src/index.js';
import { ormRelations } from '../src/relations.js';
import { TestDb } from './support/db.js';

const expect = chai.expect;

describe('ormRelations', function () {
  this.timeout(60000);
  let db: TestDb;

  before(async () => {
    db = await TestDb.open();
  });

  after(async () => {
    await db?.close();
  });

  afterEach(async () => {
    await db.clear();
  });

  it('a @Relation column gives a listable resolver that holds for the principal in the column', async () => {
    const Task = (await db.define({
      name: 'Task',
      columns: { assignee_id: 'TEXT' },
      rows: [{ id: 'a', assignee_id: 'alice' }],
      decorate: (cls, proto) => {
        AccessResource('task')(cls);
        Relation('assignee')(proto, 'assignee_id');
      },
    })) as typeof ModelBase;
    void Task;
    const resolver = ormRelations().find((r) => r.type === 'task' && r.relation === 'assignee');
    expect(resolver?.listable).to.equal(true);
    expect(await resolver!.holds(userPrincipal('alice'), { type: 'task', id: 'a' })).to.equal(true);
    expect(await resolver!.holds(userPrincipal('bob'), { type: 'task', id: 'a' })).to.equal(false);
  });

  it('holds for a companion of the principal, as list plans and RLS do; not for a stranger', async () => {
    await db.define({
      name: 'Doc',
      columns: { owner_id: 'TEXT', reviewer_id: 'TEXT', reviewer_type: 'TEXT' },
      rows: [
        { id: 'own', owner_id: 'alice', reviewer_id: 'x', reviewer_type: 'agent' },
        { id: 'companion', owner_id: 'bob', reviewer_id: 'bot', reviewer_type: 'agent' },
        { id: 'stranger', owner_id: 'carol', reviewer_id: 'other', reviewer_type: 'agent' },
      ],
      decorate: (cls, proto) => {
        AccessResource('doc')(cls);
        Owner()(proto, 'owner_id');
        Relation('reviewer', { typeColumn: 'reviewer_type' })(proto, 'reviewer_id');
      },
    });
    const alice = userPrincipal('alice', { companions: [{ type: 'user', id: 'bob' }, { type: 'agent', id: 'bot' }] });
    const holding = async (relation: string): Promise<string[]> => {
      const resolver = ormRelations().find((r) => r.type === 'doc' && r.relation === relation)!;
      const out: string[] = [];
      for (const id of ['own', 'companion', 'stranger']) if (await resolver.holds(alice, { type: 'doc', id })) out.push(id);
      return out;
    };

    expect({ owner: await holding('owner'), reviewer: await holding('reviewer') }).to.deep.equal({ owner: ['own', 'companion'], reviewer: ['companion'] });
  });

  it('a typed relation holds only when the type column matches too', async () => {
    await db.define({
      name: 'Review',
      columns: { reviewer_id: 'TEXT', reviewer_type: 'TEXT' },
      rows: [{ id: 'r1', reviewer_id: 'bot', reviewer_type: 'agent' }],
      decorate: (cls, proto) => {
        AccessResource('review')(cls);
        Relation('reviewer', { typeColumn: 'reviewer_type' })(proto, 'reviewer_id');
      },
    });
    const resolver = ormRelations().find((r) => r.type === 'review' && r.relation === 'reviewer')!;
    const ref = { type: 'review', id: 'r1' };
    expect(await resolver.holds({ type: 'agent', id: 'bot' } as never, ref)).to.equal(true);
    expect(await resolver.holds(userPrincipal('bot'), ref)).to.equal(false);
  });
});
