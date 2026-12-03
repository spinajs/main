import * as chai from 'chai';
import 'mocha';

import { AuthzConfigError } from '@spinajs/authz';

import { TupleCaveatConflict } from '../../src/index.js';
import type { TupleReadOptions, TupleStore } from '../../src/index.js';
import { subjectKey } from '../../src/keys.js';
import { d1, d2, d3, f1, ref, set, tuple, user } from './world.js';

const expect = chai.expect;

const ADMIN = user('admin');
const ids = (refs: readonly { readonly id?: string }[]): string[] => refs.map((r) => r.id!).sort();

/** The TupleStore contract every store passes; `make` gives an empty store. */
export function tupleStoreContract(name: string, make: () => Promise<TupleStore> | TupleStore): void {
  describe(`${name}: the TupleStore contract`, () => {
    let store: TupleStore;

    beforeEach(async () => {
      store = await make();
      await store.write([tuple(d1, 'viewer', user('alice')), tuple(d1, 'viewer', set('group', 'eng', 'member')), tuple(d2, 'viewer', user('alice')), tuple(d2, 'parent', { type: 'folder', id: 'f1' }), tuple(d1, 'owner', user('bob'))], [], ADMIN);
    });

    it('reads the tuples of object#relation, with both subject shapes', async () => {
      const read = await store.read(d1, 'viewer');
      expect(read).to.have.deep.members([tuple(d1, 'viewer', user('alice')), tuple(d1, 'viewer', set('group', 'eng', 'member'))]);
      expect(await store.read(d1, 'editor')).to.deep.equal([]);
      expect(await store.read(ref('doc', 'd9'), 'viewer')).to.deep.equal([]);
    });

    it('reverses a subject to the objects of a type, matching the subject exactly', async () => {
      expect(ids(await store.reverse(user('alice'), 'viewer', 'doc'))).to.deep.equal(['d1', 'd2']);
      expect(ids(await store.reverse(set('group', 'eng', 'member'), 'viewer', 'doc'))).to.deep.equal(['d1']);
      expect(ids(await store.reverse(set('group', 'eng', 'owner'), 'viewer', 'doc'))).to.deep.equal([]);
      expect(ids(await store.reverse({ type: 'folder', id: 'f1' }, 'parent', 'doc'))).to.deep.equal(['d2']);
      expect(ids(await store.reverse(user('alice'), 'viewer', 'folder'))).to.deep.equal([]);
      expect(ids(await store.reverseMany([user('alice'), user('bob'), set('group', 'eng', 'member')], 'viewer', 'doc'))).to.deep.equal(['d1', 'd2']);
      expect(await store.reverseMany([], 'viewer', 'doc')).to.deep.equal([]);
    });

    it('read honours a limit: at most that many tuples of object#relation, every one when fewer exist, none for 0', async () => {
      await store.write([tuple(d1, 'viewer', user('carol'))], [], ADMIN);
      const all = await store.read(d1, 'viewer');
      expect(all).to.have.length(3);

      const two = await store.read(d1, 'viewer', { limit: 2 });
      expect(two).to.have.length(2);
      for (const t of two) expect(all).to.deep.include(t);
      expect(new Set(two.map((t) => subjectKey(t.subject))).size).to.equal(2);
      expect(await store.read(d1, 'viewer', { limit: 3 })).to.have.deep.members(all);
      expect(await store.read(d1, 'viewer', { limit: 10 })).to.have.deep.members(all);
      expect(await store.read(d1, 'viewer', { limit: 0 })).to.deep.equal([]);
      expect(await store.read(d1, 'owner', { limit: 5 })).to.deep.equal([tuple(d1, 'owner', user('bob'))]);
    });

    it('reverse honours a limit: at most that many distinct objects the subject reaches, none for 0', async () => {
      // alice also views folder f1: an object of another type that a limited reverse must not return as a doc.
      await store.write([tuple(d3, 'viewer', user('alice')), tuple(d3, 'viewer', user('carol')), tuple(f1, 'viewer', user('alice'))], [], ADMIN);
      expect(ids(await store.reverse(user('alice'), 'viewer', 'doc'))).to.deep.equal(['d1', 'd2', 'd3']);

      const two = ids(await store.reverse(user('alice'), 'viewer', 'doc', { limit: 2 }));
      expect(two).to.have.length(2);
      expect(new Set(two).size).to.equal(2);
      for (const id of two) expect(['d1', 'd2', 'd3']).to.include(id);
      expect(ids(await store.reverse(user('alice'), 'viewer', 'doc', { limit: 5 }))).to.deep.equal(['d1', 'd2', 'd3']);
      expect(await store.reverse(user('alice'), 'viewer', 'doc', { limit: 0 })).to.deep.equal([]);
      expect(ids(await store.reverse(user('carol'), 'viewer', 'doc', { limit: 1 }))).to.deep.equal(['d3']);
    });

    it('refuses a limit that is no whole number of 0 or more, in read and reverse alike', async () => {
      // '2' as a value a caller could take from a query string unparsed.
      const invalid: TupleReadOptions[] = [{ limit: -1 }, { limit: 1.5 }, { limit: Number.NaN }, { limit: Number.POSITIVE_INFINITY }, JSON.parse('{"limit":"2"}') as TupleReadOptions];
      const refusal = async (call: () => Promise<unknown>): Promise<string> => {
        try {
          await call();
        } catch (e) {
          return e instanceof AuthzConfigError ? e.message : `not an AuthzConfigError: ${String(e)}`;
        }
        return 'no error';
      };
      const messages: string[] = [];
      for (const options of invalid) {
        messages.push(await refusal(() => store.read(d1, 'viewer', options)));
        messages.push(await refusal(() => store.reverse(user('alice'), 'viewer', 'doc', options)));
      }
      expect(messages).to.have.length(10);
      for (const m of messages) expect(m).to.match(/^TupleStore: limit must be a whole number, 0 or more, got /);
      expect(await store.read(d1, 'viewer', { limit: 0 })).to.deep.equal([]);
    });

    it('writes idempotently and removes before it adds', async () => {
      await store.write([tuple(d1, 'viewer', user('alice'))], [], ADMIN);
      expect(await store.read(d1, 'viewer')).to.have.length(2);
      await store.write([], [tuple(d1, 'viewer', user('alice')), tuple(d1, 'viewer', user('nobody'))], ADMIN);
      expect(await store.read(d1, 'viewer')).to.deep.equal([tuple(d1, 'viewer', set('group', 'eng', 'member'))]);
      await store.write([tuple(d1, 'viewer', user('carol'))], [tuple(d1, 'viewer', user('carol'))], ADMIN);
      expect(ids(await store.reverse(user('carol'), 'viewer', 'doc'))).to.deep.equal(['d1']);
    });

    it('returns a new version on every write', async () => {
      const a = await store.write([tuple(f1, 'viewer', user('dave'))], [], ADMIN);
      const b = await store.write([], [tuple(f1, 'viewer', user('dave'))], ADMIN);
      expect(a).to.be.a('string').and.not.equal('');
      expect(b).to.not.equal(a);
    });

    it('finds by object, namespace, relation and subject, in order, with pages', async () => {
      const all = await store.find({});
      expect(all.total).to.equal(5);
      expect(all.items.map((t) => [t.object.id, t.relation])).to.deep.equal([
        ['d1', 'owner'],
        ['d1', 'viewer'],
        ['d1', 'viewer'],
        ['d2', 'parent'],
        ['d2', 'viewer'],
      ]);
      expect((await store.find({ object: d1 })).total).to.equal(3);
      expect((await store.find({ object: { type: 'doc' } })).total).to.equal(5);
      expect((await store.find({ object: { type: 'folder' } })).total).to.equal(0);
      expect((await store.find({ relation: 'viewer' })).total).to.equal(3);
      expect((await store.find({ subject: user('alice') })).items).to.have.deep.members([tuple(d1, 'viewer', user('alice')), tuple(d2, 'viewer', user('alice'))]);
      expect((await store.find({ subject: set('group', 'eng', 'member') })).items).to.deep.equal([tuple(d1, 'viewer', set('group', 'eng', 'member'))]);
      const page = await store.find({}, { limit: 2, offset: 3 });
      expect(page.total).to.equal(5);
      expect(page.items.map((t) => [t.object.id, t.relation])).to.deep.equal([
        ['d2', 'parent'],
        ['d2', 'viewer'],
      ]);
    });

    it('refuses a malformed tuple', async () => {
      let error: unknown;
      try {
        await store.write([{ object: { type: 'doc' }, relation: 'viewer', subject: user('alice') }], [], ADMIN);
      } catch (e) {
        error = e;
      }
      expect(error).to.be.instanceOf(Error);
      expect((error as Error).message).to.include('object must name one object');
    });

    describe('caveats', () => {
      const bobIp = { ...tuple(d1, 'viewer', user('bob')), caveat: { name: 'office_ip' } };
      const bobUntil = { ...tuple(d1, 'viewer', user('bob')), caveat: { name: 'not_expired', context: { 'env.until': 20 } } };

      it('keeps the caveat; a tuple without one reads without the key', async () => {
        await store.write([bobUntil], [], ADMIN);
        expect(await store.read(d1, 'viewer')).to.deep.include(bobUntil);
        expect((await store.read(d1, 'owner'))[0]).to.not.have.property('caveat');
        expect(store.caveats).to.equal(true);
      });

      it('writing the same caveat again is a no-op; another caveat is a conflict; remove + add changes it', async () => {
        await store.write([bobIp], [], ADMIN);
        await store.write([bobIp], [], ADMIN);
        let err: unknown;
        try {
          await store.write([bobUntil], [], ADMIN);
        } catch (e) {
          err = e;
        }
        expect(err).to.be.instanceOf(TupleCaveatConflict);
        expect((await store.read(d1, 'viewer')).find((t) => subjectKey(t.subject) === 'user:bob')).to.deep.equal(bobIp);
        await store.write([bobUntil], [tuple(d1, 'viewer', user('bob'))], ADMIN);
        expect((await store.read(d1, 'viewer')).find((t) => subjectKey(t.subject) === 'user:bob')).to.deep.equal(bobUntil);
      });

      it('a conflicting write changes nothing, also the tuples before it', async () => {
        await store.write([bobIp], [], ADMIN);
        let err: unknown;
        try {
          await store.write([tuple(d1, 'viewer', user('carol')), bobUntil], [], ADMIN);
        } catch (e) {
          err = e;
        }
        expect(err).to.be.instanceOf(TupleCaveatConflict);
        expect(ids(await store.reverse(user('carol'), 'viewer', 'doc'))).to.deep.equal([]);
      });

      it('reverse lists conditional tuples too; reverseTuples and caveatsOn carry the caveat', async () => {
        const d2Ip = { ...tuple(d2, 'viewer', user('bob')), caveat: { name: 'office_ip' } };
        await store.write([bobUntil, d2Ip], [], ADMIN);
        expect(ids(await store.reverse(user('bob'), 'viewer', 'doc'))).to.deep.equal(['d1', 'd2']);
        expect(await store.reverseTuples([user('bob')], 'viewer', 'doc')).to.have.deep.members([bobUntil, d2Ip]);
        expect(await store.caveatsOn('doc', 'viewer', [user('bob'), user('alice')])).to.have.deep.members([bobUntil.caveat, { name: 'office_ip' }]);
      });
    });
  });
}
