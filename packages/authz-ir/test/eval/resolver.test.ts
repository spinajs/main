import 'mocha';
import { expect } from 'chai';
import { Ajv2020 } from 'ajv/dist/2020.js';

import { IREvaluator, MemoryTupleSource, POLICY_IR_SCHEMA, TupleSourceGap, canonicalize, readOpenFga, validateIR, writeOpenFga } from '../../src/index.js';
import type { ObjectRef, PolicyIR, RelationName, TupleSource, TupleSubjectRef, TypeName } from '../../src/index.js';

const user = (id: string) => ({ type: 'user', id });
const FILE = { type: 'file', id: 'uploads:reports/q3.pdf' };

/** fs:read on files through the file ACL relation `viewer`, which a RelationResolver answers. */
function filesIR(): PolicyIR {
  return {
    version: 1,
    types: {
      $global: { relations: {}, permissions: {} },
      team: { relations: { member: { allowed: ['user'], source: { kind: 'tuples', store: 'authz_assignment' } } }, permissions: {} },
      file: {
        relations: {
          parent: { allowed: ['$global'], source: { kind: 'ancestor', via: '$global' } },
          viewer: { allowed: ['user', 'user:*', 'team#member'], source: { kind: 'resolver', type: 'file', relation: 'viewer' } },
        },
        permissions: { read: { computed: 'viewer' } },
      },
    },
    permissions: { 'fs:read': { type: 'file', relation: 'read', list: false, source: { origin: 'test' } } },
    caveats: {},
    combine: { default: { algorithm: 'deny-overrides' } },
    principal: { ceiling: false, delegation: false, ancestry: 'parent', roles: {} },
    opaque: [],
  };
}

/** A source that cannot read the relations it is told about, as a replay without their contributor. */
class Unreadable implements TupleSource {
  constructor(
    private readonly inner: MemoryTupleSource,
    private readonly unread: ReadonlySet<string>,
  ) {}

  async *read(object: ObjectRef, relation: RelationName): AsyncIterable<TupleSubjectRef> {
    const key = `${object.type}#${relation}`;
    if (this.unread.has(key)) throw new TupleSourceGap([], [{ key, origin: 'gap', reason: 'no history contributor serves it' }]);
    yield* this.inner.read(object, relation);
  }

  reverse(subject: TupleSubjectRef, relation: RelationName, objectType: TypeName): AsyncIterable<ObjectRef> {
    return this.inner.reverse(subject, relation, objectType);
  }

  column(model: string, column: string, object: ObjectRef): Promise<ObjectRef | undefined> {
    return this.inner.column(model, column, object);
  }
}

describe('relations a RelationResolver answers (source kind resolver)', () => {
  it('are read through TupleSource.read: direct, wildcard and subject-set rows', async () => {
    const ir = filesIR();
    const tuples = new MemoryTupleSource(ir)
      .add(FILE, 'viewer', user('alice'))
      .add(FILE, 'viewer', { type: 'team', id: 't7', relation: 'member' })
      .add({ type: 'team', id: 't7' }, 'member', user('bob'));
    const check = async (who: string) => (await new IREvaluator(ir, tuples).check({ principal: user(who), permission: 'fs:read', resource: FILE })).truth;
    expect([await check('alice'), await check('bob'), await check('carl')]).to.deep.equal(['allow', 'allow', 'deny']);
    tuples.add(FILE, 'viewer', { type: 'user', id: '*' });
    expect(await check('carl')).to.equal('allow');
  });

  it('is unknown, never allow, where the source cannot read it', async () => {
    const ir = filesIR();
    const source = new Unreadable(new MemoryTupleSource(ir).add(FILE, 'viewer', user('alice')), new Set(['file#viewer']));
    expect((await new IREvaluator(ir, source).check({ principal: user('alice'), permission: 'fs:read', resource: FILE })).truth).to.equal('unknown');
  });

  it('is valid IR, held by the schema with its type and relation, and survives the OpenFGA round trip', () => {
    const ir = filesIR();
    expect(validateIR(ir)).to.deep.equal([]);
    const validate = new Ajv2020({ allErrors: true, strict: true }).compile(POLICY_IR_SCHEMA);
    expect(validate(ir), JSON.stringify(validate.errors)).to.equal(true);
    const withoutRelation: unknown = JSON.parse(JSON.stringify(ir).replace('"type":"file","relation":"viewer"', '"type":"file"'));
    expect(validate(withoutRelation)).to.equal(false);
    expect(canonicalize(readOpenFga(writeOpenFga(ir).dsl))).to.equal(canonicalize(ir));
  });
});
