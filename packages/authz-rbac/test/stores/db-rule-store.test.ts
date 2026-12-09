import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';

import { AuthzAdminFailure, AuthzClock, AuthzConfigError, AuthzDomains, GLOBAL } from '@spinajs/authz';
import type { AuthzTx, ChangeEntry, PrincipalRef, ResourceRef } from '@spinajs/authz';
import type { RuleDef } from '../../src/contracts.js';
import { testHost } from '@spinajs/authz-testing';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { OrmDriver, QueryContext, WriteObserver } from '@spinajs/orm';
import type { CaptureInterest, CapturedWrite, WriteStatement } from '@spinajs/orm';

import { AdminRuleStore, AuthzRbac_2026_10_01_00_00_00, DbRuleStore, readVersion, RULE_LIST_MAX_LIMIT, RuleStore, toRuleRows, RuleRecord, fromDateTime } from '../../src/index.js';
import { bootDb, DB_KINDS, rawQuery, TestDb } from '../support/db.js';
import { CANVAS_RULES, F1, kitRuleSets, O1, P1 } from '../support/rules.js';
import type { Rule } from '../support/rules.js';
import { statementsOf } from '../support/statements.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const AT = new Date('2026-10-01T12:00:00.000Z');
const BEFORE = new Date(AT.getTime() - 1000);
const AFTER = new Date(AT.getTime() + 1000);
const CREATED = new Date('2026-09-30T08:15:30.250Z');

const O2: ResourceRef = { type: 'org', id: 'o2' };
const P2: ResourceRef = { type: 'project', id: 'p2' };
const F2: ResourceRef = { type: 'file', id: 'f2' };
const G1: ResourceRef = { type: 'group', id: 'g1' };

const root: PrincipalRef = { type: 'user', id: 'root' };
const alice: PrincipalRef = { type: 'user', id: 'alice' };
const g1Members = { set: { role: 'group.member', scope: G1 } };

class FixedClock extends AuthzClock {
  now(): Date {
    return CREATED;
  }
}

type Row = Record<string, unknown>;

const restrict = (id: string, scope: ResourceRef, over: Partial<Rule> = {}): Rule => ({ id, kind: 'restrict', scope, allow: [alice], ...over });
const stored = (r: Rule): RuleDef => ({ ...r, expiresAt: r.expiresAt ?? null, source: 'db' });
const ids = (rules: readonly RuleDef[]) => rules.map((r) => r.id);

/** Takes every write of the rule table, as row history in full mode does, so the capture applies its row limit. */
class RuleCapture extends WriteObserver {
  /** The ids each captured DELETE removed, one list a statement. */
  public readonly deleted: string[][] = [];

  /** The captured DELETE (1-based) whose observer fails, failing its statement. */
  public failOn: number | undefined;

  public interest({ model }: WriteStatement): CaptureInterest | undefined {
    return model === RuleRecord ? { columns: '*', transactional: true } : undefined;
  }

  public observe(write: CapturedWrite): Promise<void> {
    if (write.kind !== 'delete') return Promise.resolve();
    this.deleted.push(write.rows.filter((r) => r.after === undefined).map((r) => r.id));
    return this.deleted.length === this.failOn ? Promise.reject(new Error('refused by the test')) : Promise.resolve();
  }
}

/** Runs `work` with {@link RuleCapture} registered and a root Configuration whose db.WriteCapture.MaxRows is `limit`. */
async function captured(limit: number, work: (capture: RuleCapture) => Promise<void>): Promise<void> {
  DI.register(RuleCapture).as(WriteObserver);
  DI.uncache(Array.ofType(WriteObserver));
  await testHost.installHost();
  try {
    testHost.config().set(['db', 'WriteCapture', 'MaxRows'], limit);
    const capture = DI.resolve(Array.ofType(WriteObserver)).find((o) => o instanceof RuleCapture);
    if (!(capture instanceof RuleCapture)) throw new Error('RuleCapture is not registered');
    await work(capture);
  } finally {
    await testHost.uninstallHost();
    DI.unregister(RuleCapture);
    DI.uncache(RuleCapture);
    DI.uncache(Array.ofType(WriteObserver));
  }
}

/** Counts the changelog appends of a call. */
class CountingRuleStore extends DbRuleStore {
  public readonly appends: number[] = [];

  protected override logChanges(entries: readonly ChangeEntry[]): Promise<void> {
    this.appends.push(entries.length);
    return super.logChanges(entries);
  }
}

for (const kind of DB_KINDS) {
  describe(`DbRuleStore (${kind})`, function () {
    this.timeout(60000);

    let db: TestDb;
    let store: DbRuleStore;

    const inTx = <R>(fn: (tx: AuthzTx) => Promise<R>): Promise<R> => db.driver.transaction((driver: OrmDriver) => fn({ driver }));
    const put = (r: Rule) => inTx((tx) => store.put(r, root, tx));

    const ruleRows = async (): Promise<Row[]> => (await db.driver.select().from('authz_rule').orderBy('id')) as Row[];
    const subjectRows = async (ruleId?: string): Promise<Row[]> => {
      const q = db.driver.select().from('authz_rule_subject').orderBy('rule_id').orderBy('list').orderBy('subject_type').orderBy('subject_id').orderBy('subject_role');
      if (ruleId !== undefined) q.where('rule_id', ruleId);
      return (await q) as Row[];
    };
    const version = (domain = 'root') => readVersion(domain);

    /** Counts the SELECT statements `fn` sends on the default connection. */
    const countSelects = async <R>(fn: () => Promise<R>): Promise<{ result: R; selects: number }> => {
      const target = db.driver as unknown as { executeOnDb(stmt: string, params: unknown[], context: QueryContext): Promise<unknown> };
      const original = target.executeOnDb;
      let selects = 0;
      target.executeOnDb = function (stmt, params, context) {
        if (context === QueryContext.Select) selects++;
        return original.call(this, stmt, params, context);
      };
      try {
        return { result: await fn(), selects };
      } finally {
        target.executeOnDb = original;
      }
    };

    before(async function () {
      db = await bootDb(this, kind, 'rule_store', { second: true });
      await new AuthzRbac_2026_10_01_00_00_00().up(db.second!);
      db.container.register(FixedClock).as(AuthzClock);
      store = db.container.resolve(DbRuleStore);
    });

    after(async () => {
      await db?.dispose();
    });

    beforeEach(async () => {
      for (const d of [db.driver, db.second!]) {
        for (const table of ['authz_rule_subject', 'authz_rule', 'authz_version']) await rawQuery(d, `DELETE FROM ${table}`, [], QueryContext.Delete);
      }
    });

    describe('registration', () => {
      it('is an AdminRuleStore named DbRuleStore, registered by that name only', () => {
        expect(store).to.be.instanceOf(AdminRuleStore);
        expect(store).to.be.instanceOf(RuleStore);
        expect(store.name).to.eq('DbRuleStore');
        expect(db.container.resolve('DbRuleStore')).to.be.instanceOf(DbRuleStore);
        expect(DI.RootContainer.hasRegistered(RuleStore)).to.eq(false);
        expect(DI.RootContainer.hasRegistered(AdminRuleStore)).to.eq(false);
      });
    });

    describe('AdminRuleStore port', () => {
      it('put needs no RoleStore: a stored rule is its definition, read back as written', async () => {
        const bare = new DbRuleStore(db.container.child());
        await inTx((tx) => bare.put(restrict('r1', F1), root, tx));
        expect(await store.byId('r1')).to.deep.eq(stored(restrict('r1', F1)));
      });

      it('assertStorable refuses only what the columns cannot hold, as invalid_command', () => {
        const long = (n: number) => 'x'.repeat(n);
        const refused = (rule: Rule, field: string) => {
          let err: unknown;
          try {
            store.assertStorable(rule);
          } catch (e) {
            err = e;
          }
          expect(err, field).to.be.instanceOf(AuthzAdminFailure);
          expect(err, field).to.include({ code: 'invalid_command', field });
        };
        refused(restrict(long(161), F1), 'rule.id');
        refused(restrict('r1', { type: 'file', id: long(65) }), 'rule.scope');
        refused(restrict('r1', F1, { allow: [{ type: 'user', id: long(65) }] }), 'rule.allow');
        refused({ id: 'c', kind: 'cap', scope: P1, stripTags: true, subjects: { refs: [{ type: long(33), id: 'a' }] } }, 'rule.subjects.refs');
        expect(() => store.assertStorable({ id: 't', kind: 'threshold', scope: P1, permissions: ['file:*'], minRole: 'ghost', resource: { attr: 'resource.name', glob: 'a*b*' } })).to.not.throw();
      });

      it('find lists by scope and takes the page as a second argument', async () => {
        await put(restrict('r1', P1));
        await put(restrict('r2', F1));
        expect(await store.find({ scope: P1 })).to.deep.eq({ items: [stored(restrict('r1', P1))], total: 1 });
        expect(await store.find({}, { limit: 1, offset: 1 })).to.deep.eq({ items: [stored(restrict('r2', F1))], total: 2 });
      });
    });

    describe('put', () => {
      it('stores every kit and §8.5 rule as its definition and reads it back unchanged', async () => {
        for (const rule of [...kitRuleSets().flatMap((s) => s.rules), ...CANVAS_RULES]) {
          await put(rule);
          expect(await store.byId(rule.id), rule.id).to.deep.eq(stored(rule));
          const [row] = (await db.driver.select().from('authz_rule').where('id', rule.id)) as Row[];
          expect(Object.keys(row).sort(), rule.id).to.deep.eq(['created_at', 'created_by', 'definition', 'expires_at', 'id', 'kind', 'scope_id', 'scope_type']);
        }
      });

      it('stores a rule the old SQL form refused (a resource glob with two stars)', async () => {
        const rule: Rule = { id: 'g', kind: 'threshold', scope: P1, permissions: ['file:edit'], minRole: 'maintainer', resource: { attr: 'resource.name', glob: 'a*b*' } };
        await put(rule);
        expect(await store.byId('g')).to.deep.eq(stored(rule));
      });

      it('toRuleRows writes the allow and refs lists as subject rows, deduplicated and sorted', () => {
        const rows = toRuleRows({ id: 'r', kind: 'restrict', scope: P1, allow: [alice, g1Members, alice] });
        expect(rows.subjects).to.deep.eq([
          { rule_id: 'r', list: 'allow', subject_type: 'group', subject_id: 'g1', subject_role: 'group.member' },
          { rule_id: 'r', list: 'allow', subject_type: 'user', subject_id: 'alice', subject_role: '' },
        ]);
        expect(rows.rule).to.deep.include({ id: 'r', kind: 'restrict', scope_type: 'project', scope_id: 'p1', expires_at: null });
        expect(rows.rule.definition).to.deep.eq({ kind: 'restrict', allow: [alice, g1Members, alice] });
      });

      it('writes the 150 subject rows of a rule in one statement and reads them back', async () => {
        const allow = Array.from({ length: 150 }, (_, i) => ({ type: 'user', id: `u${String(i).padStart(3, '0')}` }));

        const { statements } = await statementsOf(db.driver, () => put(restrict('big', F1, { allow })));

        expect(statements.filter((s) => (s.context === QueryContext.Insert || s.context === QueryContext.InsertReturning) && /authz_rule_subject/.test(s.sql))).to.have.length(1);
        expect(await subjectRows('big')).to.have.length(150);
        expect((await store.byId('big'))!.allow).to.deep.eq(allow);
      });

      it('writes created_at from AuthzClock and created_by from the actor', async () => {
        await put(restrict('r1', F1));

        const [row] = await ruleRows();
        expect(row.created_by).to.eq('user:root');
        const [record] = await RuleRecord.query().where('id', 'r1');
        expect(fromDateTime(record.created_at).getTime()).to.eq(CREATED.getTime());
      });

      it('replaces a rule with the same id: columns and subject rows, keeping created_*', async () => {
        await put(restrict('r1', F1, { allow: [alice, g1Members] }));
        await inTx((tx) => store.put({ id: 'r1', kind: 'cap', scope: P1, ladder: 'project', maxRole: 'viewer', subjects: { refs: [root] } }, alice, tx));

        const [row] = await ruleRows();
        expect(row).to.include({ kind: 'cap', scope_type: 'project', scope_id: 'p1', created_by: 'user:root' });
        expect(await subjectRows()).to.deep.eq([{ rule_id: 'r1', list: 'refs', subject_type: 'user', subject_id: 'root', subject_role: '' }]);
        expect(await store.byId('r1')).to.deep.eq(stored({ id: 'r1', kind: 'cap', scope: P1, ladder: 'project', maxRole: 'viewer', subjects: { refs: [root] } }));
        expect(await version()).to.eq('2');
      });

      it('rolls back the rule, its subject rows and the version bump with the surrounding transaction', async () => {
        await expect(
          inTx(async (tx) => {
            await store.put(restrict('r1', F1), root, tx);
            throw new Error('abort');
          }),
        ).to.be.rejectedWith('abort');

        expect(await ruleRows()).to.deep.eq([]);
        expect(await subjectRows()).to.deep.eq([]);
        expect(await version()).to.eq('0');
      });

      it('reports a duplicate first insert (a concurrent put) as conflict', async () => {
        await put(restrict('r1', F1));
        class Blind extends DbRuleStore {
          protected override existingRule(): Promise<undefined> {
            return Promise.resolve(undefined);
          }
        }

        await expect(inTx((tx) => new Blind(db.container).put(restrict('r1', F2), root, tx)))
          .to.be.rejectedWith(AuthzAdminFailure)
          .and.eventually.include({ code: 'conflict', field: 'id' });
        expect((await ruleRows()).map((r) => r.scope_id)).to.deep.eq(['f1']);
        expect(await version()).to.eq('1');
      });
    });

    describe('forPath', () => {
      beforeEach(async () => {
        await put(restrict('at-global', GLOBAL));
        await put(restrict('at-o1', O1));
        await put(restrict('at-p1', P1, { allow: [alice, g1Members] }));
        await put(restrict('at-f1', F1));
        await put(restrict('at-o2', O2));
        await put(restrict('at-p2', P2));
        await put(restrict('at-f2', F2));
        await put(restrict('type-file', { type: 'file' }));
        await put(restrict('live', P1, { expiresAt: AFTER }));
        await put(restrict('expires-at-at', P1, { expiresAt: AT }));
        await put(restrict('expired', P1, { expiresAt: BEFORE }));
      });

      it('returns the live rules at the nodes of the path and at GLOBAL', async () => {
        const rules = await store.forPath([F1, P1, O1, GLOBAL], AT);
        expect(ids(rules)).to.deep.eq(['at-f1', 'at-global', 'at-o1', 'at-p1', 'live']);
        expect(rules.find((r) => r.id === 'at-p1')).to.deep.eq(stored(restrict('at-p1', P1, { allow: [alice, g1Members] })));
        expect(rules.find((r) => r.id === 'live')!.expiresAt).to.be.instanceOf(Date);
        expect(rules.find((r) => r.id === 'live')!.expiresAt!.getTime()).to.eq(AFTER.getTime());
      });

      it('adds GLOBAL when the path lacks it; an empty path gives the GLOBAL rules', async () => {
        expect(ids(await store.forPath([P2, O2], AT))).to.deep.eq(['at-global', 'at-o2', 'at-p2']);
        expect(ids(await store.forPath([], AT))).to.deep.eq(['at-global']);
      });

      it('matches a type-level ref (a list request) only to rules held at that type', async () => {
        expect(ids(await store.forPath([{ type: 'file' }, GLOBAL], AT))).to.deep.eq(['at-global', 'type-file']);
      });

      it('excludes a rule that expires exactly at `at`, includes it just before', async () => {
        expect(ids(await store.forPath([P1], BEFORE))).to.include.members(['expires-at-at', 'live']);
        expect(ids(await store.forPath([P1], BEFORE))).to.not.include('expired');
        expect(ids(await store.forPath([P1], AT))).to.not.include('expires-at-at');
      });

      it('sends one query for the rules of a path and one for their subject rows', async () => {
        const path = [F1, ...Array.from({ length: 7 }, (_, i) => ({ type: 'folder', id: `d${i}` })), P1, O1];

        const { result, selects } = await countSelects(() => store.forPath(path, AT));

        expect(ids(result)).to.deep.eq(['at-f1', 'at-global', 'at-o1', 'at-p1', 'live']);
        expect(selects).to.eq(2);
      });

      it('answers a path of 600 nodes with the same two queries', async () => {
        const path = [F1, ...Array.from({ length: 600 }, (_, i) => ({ type: 'folder', id: `d${i}` })), P1, O1];

        const { result, selects } = await countSelects(() => store.forPath(path, AT));

        expect(ids(result)).to.deep.eq(['at-f1', 'at-global', 'at-o1', 'at-p1', 'live']);
        expect(selects).to.eq(2);
      });
    });

    describe('version', () => {
      it("reads authz_version of the store's domain, '0' when absent", async () => {
        expect(await store.version()).to.eq('0');
        await put(restrict('r1', F1));
        await put(restrict('r2', F1));
        expect(await store.version()).to.eq('2');
      });

      describe('in an authz domain', () => {
        let domain: IContainer;

        // AuthzDomains.create reads the root Configuration; the test DB's lives in a child container.
        before(async () => {
          await testHost.installHost();
          domain = DI.resolve(AuthzDomains).create(`l2_t6_${kind}`);
        });

        after(async () => {
          await domain?.dispose();
          await testHost.uninstallHost();
        });

        it("bumps and reads that domain's version, not root's", async () => {
          const s = new DbRuleStore(domain);
          await inTx((tx) => s.put(restrict('r1', F1), root, tx));

          expect(await s.version()).to.eq('1');
          expect(await version(`l2_t6_${kind}`)).to.eq('1');
          expect(await version('root')).to.eq('0');
        });
      });
    });

    describe('delete', () => {
      it('remove deletes the rule and its subject rows, returns it and bumps once', async () => {
        await put(restrict('r1', F1, { allow: [alice, g1Members] }));
        await put(restrict('r2', F1));

        const deleted = await inTx((tx) => store.remove('r1', tx));

        expect(deleted).to.deep.eq(stored(restrict('r1', F1, { allow: [alice, g1Members] })));
        expect((await ruleRows()).map((r) => r.id)).to.deep.eq(['r2']);
        expect((await subjectRows()).map((r) => r.rule_id)).to.deep.eq(['r2']);
        expect(await version()).to.eq('3');
      });

      it('delete (the AdminRuleStore port) removes the same way and resolves to nothing', async () => {
        await put(restrict('r1', F1, { allow: [alice] }));

        expect(await inTx((tx) => store.delete('r1', tx))).to.eq(undefined);
        expect(await ruleRows()).to.deep.eq([]);
        expect(await subjectRows()).to.deep.eq([]);
        expect(await version()).to.eq('2');
      });

      it('refuses an unknown id with not_found and bumps nothing', async () => {
        await expect(inTx((tx) => store.delete('ghost', tx)))
          .to.be.rejectedWith(AuthzAdminFailure)
          .and.eventually.include({ code: 'not_found', field: 'id' });
        expect(await version()).to.eq('0');
      });
    });

    describe('without row history (P5 of the replay lane)', () => {
      it('sends no capture read and no trail insert for a rule put and delete', async () => {
        // authz_rule_subject also starts with the name: \b keeps it out.
        const onRules = (all: readonly { sql: string; context: QueryContext }[]): QueryContext[] => all.filter((s) => /\bauthz_rule\b/i.test(s.sql)).map((s) => s.context);
        const put = await statementsOf(db.driver, () => inTx((tx) => store.put({ id: 'p5', kind: 'restrict', scope: P1, allow: [] }, root, tx)));
        const gone = await statementsOf(db.driver, () => inTx((tx) => store.remove('p5', tx)));

        expect([onRules(put.statements), onRules(gone.statements)]).to.deep.eq([
          [QueryContext.Select, QueryContext.Insert],
          [QueryContext.Select, QueryContext.Delete],
        ]);
        expect([...put.statements, ...gone.statements].filter((s) => /audit|history/i.test(s.sql))).to.deep.eq([]);
      });
    });

    describe('forgetScope', () => {
      it('deletes the rules at the scope (expired too) with their subject rows, and allow entries naming a set there', async () => {
        await put(restrict('at-g1', G1, { allow: [alice] }));
        await put(restrict('at-g1-expired', G1, { expiresAt: BEFORE }));
        await put(restrict('at-p1', P1, { allow: [alice, g1Members, { type: 'group', id: 'g1' }] }));
        await put({ id: 'cap-p2', kind: 'cap', scope: P2, stripTags: true, subjects: { refs: [{ type: 'group', id: 'g1' }] } });
        await put(restrict('below-g1', { type: 'group', id: 'g1x' }));

        const result = await inTx((tx) => store.forgetScopeEntries(G1, tx));

        expect(ids(result.rules)).to.deep.eq(['at-g1', 'at-g1-expired']);
        expect(result.subjects).to.deep.eq([{ ruleId: 'at-p1', list: 'allow', subject: g1Members }]);
        expect((await ruleRows()).map((r) => r.id)).to.deep.eq(['at-p1', 'below-g1', 'cap-p2']);
        expect((await subjectRows()).map((r) => [r.rule_id, r.subject_type, r.subject_id, r.subject_role])).to.deep.eq([
          ['at-p1', 'group', 'g1', ''],
          ['at-p1', 'user', 'alice', ''],
          ['below-g1', 'user', 'alice', ''],
          ['cap-p2', 'group', 'g1', ''],
        ]);
        // single checks see what SQL sees
        expect((await store.byId('at-p1'))!.allow).to.deep.eq([alice, { type: 'group', id: 'g1' }]);
        expect(await version()).to.eq('6');
      });

      it('forgetScope (the AdminRuleStore port) does the same and returns the deleted rules', async () => {
        await put(restrict('at-g1', G1, { allow: [alice] }));
        await put(restrict('at-p1', P1, { allow: [alice, g1Members] }));

        const rules = await inTx((tx) => store.forgetScope(G1, tx));

        expect(rules).to.deep.eq([stored(restrict('at-g1', G1, { allow: [alice] }))]);
        expect((await store.byId('at-p1'))!.allow).to.deep.eq([alice]);
        expect(await version()).to.eq('3');
      });

      it('refuses GLOBAL and type-level refs', async () => {
        await expect(inTx((tx) => store.forgetScope(GLOBAL, tx)))
          .to.be.rejectedWith(AuthzAdminFailure)
          .and.eventually.include({ code: 'wrong_scope_type' });
        await expect(inTx((tx) => store.forgetScope({ type: 'project' }, tx)))
          .to.be.rejectedWith(AuthzAdminFailure)
          .and.eventually.include({ code: 'wrong_scope_type' });
        expect(await version()).to.eq('0');
      });

      describe('in batches', () => {
        /** `n` restrict rules at `scope`, each allowing `perRule` users. */
        const seedRules = async (scope: ResourceRef, prefix: string, n: number, perRule = 1) => {
          const rules = Array.from({ length: n }, (_, i) => ({ id: `${prefix}${String(i).padStart(4, '0')}`, kind: 'restrict', scope_type: scope.type, scope_id: scope.id!, definition: JSON.stringify({ kind: 'restrict', allow: [] }), expires_at: null, created_by: null, created_at: CREATED }));
          const subjects = rules.flatMap((r) => Array.from({ length: perRule }, (_, j) => ({ rule_id: r.id, list: 'allow', subject_type: 'user', subject_id: `u${j}`, subject_role: '' })));
          for (const [table, rows] of [['authz_rule', rules], ['authz_rule_subject', subjects]] as const) {
            for (let i = 0; i < rows.length; i += 100) await db.driver.insert().into(table).values(rows.slice(i, i + 100));
          }
          return rules.map((r) => r.id);
        };
        const placeholders = (all: readonly { sql: string; context: QueryContext }[], table: RegExp) => all.filter((s) => s.context === QueryContext.Delete && table.test(s.sql)).map((s) => (s.sql.match(/\?|\$\d+/g) ?? []).length);

        it('deletes the rules of a scope in statements of 500 rows, then bumps the version and logs the changes once', async () => {
          const seeded = await seedRules(P1, 'r', 607);
          await put(restrict('kept', P2));
          const counting = new CountingRuleStore(db.container);

          const { result: gone, statements } = await statementsOf(db.driver, () => inTx((tx) => counting.forgetScope(P1, tx)));

          expect(ids(gone)).to.deep.eq(seeded);
          expect(placeholders(statements, /\bauthz_rule\b/i)).to.deep.eq([500, 107]);
          expect((await ruleRows()).map((r) => r.id)).to.deep.eq(['kept']);
          expect(await version()).to.eq('2');
          expect(counting.appends).to.deep.eq([607]);
        });

        it('bounds the IN list of the subject-row delete the same way, however many subject rows a rule has', async () => {
          await seedRules(P1, 's', 607, 2);

          const { statements } = await statementsOf(db.driver, () => inTx((tx) => store.forgetScope(P1, tx)));

          expect(placeholders(statements, /authz_rule_subject\b.*\brule_id\b/is)).to.deep.eq([500, 107]);
          expect(await subjectRows()).to.deep.eq([]);
        });

        it('keeps every DELETE within db.WriteCapture.MaxRows once the rule table is captured', async () => {
          const seeded = await seedRules(P1, 'c', 7);
          await captured(3, async (capture) => {
            const gone = await inTx((tx) => store.forgetScope(P1, tx));
            expect(ids(gone)).to.deep.eq(seeded);
            expect(capture.deleted.map((d) => d.length)).to.deep.eq([3, 3, 1]);
            expect(capture.deleted.flat().sort()).to.deep.eq(seeded);
          });
          expect(await ruleRows()).to.deep.eq([]);
        });

        it('sends no later batch after a failure, and the caller transaction rolls the earlier ones back', async () => {
          const seeded = await seedRules(P1, 'f', 7);
          await captured(3, async (capture) => {
            capture.failOn = 2;
            await expect(inTx((tx) => store.forgetScope(P1, tx))).to.be.rejectedWith('refused by the test');
            expect(capture.deleted.map((d) => d.length)).to.deep.eq([3, 3]);
          });
          expect((await ruleRows()).map((r) => r.id)).to.deep.eq(seeded);
          expect(await subjectRows()).to.have.length(7);
          expect(await version()).to.eq('0');
        });

        it('refuses to run outside a transaction before any DELETE', async () => {
          await seedRules(P1, 'n', 3);
          const { result, statements } = await statementsOf(db.driver, () => store.forgetScope(P1, { driver: db.driver }).catch((e: unknown) => e));
          expect(result).to.be.instanceOf(AuthzConfigError).with.property('message').that.matches(/transaction/);
          expect(statements.filter((s) => s.context === QueryContext.Delete)).to.deep.eq([]);
          expect(await ruleRows()).to.have.length(3);
        });
      });
    });

    describe('byId and list', () => {
      beforeEach(async () => {
        await put(restrict('r1', P1));
        await put(restrict('r2', P1, { expiresAt: BEFORE }));
        await put(restrict('r3', F1));
      });

      it('byId returns expired rules too, and null for an unknown id', async () => {
        expect((await store.byId('r2'))!.expiresAt!.getTime()).to.eq(BEFORE.getTime());
        expect(await store.byId('ghost')).to.eq(null);
      });

      it('lists by scope with expired rules, pages, and counts the unpaged result', async () => {
        expect(await store.list({ scope: P1 })).to.deep.eq({ items: [stored(restrict('r1', P1)), stored(restrict('r2', P1, { expiresAt: BEFORE }))], total: 2 });
        expect(await store.list({ page: { limit: 1, offset: 1 } })).to.deep.eq({ items: [stored(restrict('r2', P1, { expiresAt: BEFORE }))], total: 3 });
        expect(await store.list({ page: { limit: 0, offset: 0 } })).to.deep.eq({ items: [], total: 3 });
        expect(RULE_LIST_MAX_LIMIT).to.eq(1000);
      });

      it('refuses a negative or fractional page', async () => {
        await expect(store.list({ page: { limit: -1, offset: 0 } }))
          .to.be.rejectedWith(AuthzAdminFailure)
          .and.eventually.include({ code: 'invalid_page' });
        await expect(store.list({ page: { limit: 1, offset: 0.5 } }))
          .to.be.rejectedWith(AuthzAdminFailure)
          .and.eventually.include({ code: 'invalid_page' });
      });

      it('caps a page at maxListLimit', async () => {
        class Small extends DbRuleStore {
          protected override readonly maxListLimit = 2;
        }
        const small = new Small(db.container);
        expect((await small.list()).items).to.have.length(2);
        expect((await small.list({ page: { limit: 5, offset: 0 } })).items).to.have.length(2);
      });

      it('find without a page returns every match (one rule query); with a page it is capped', async () => {
        class Small extends DbRuleStore {
          protected override readonly maxListLimit = 2;
        }
        const small = new Small(db.container);
        const { result, selects } = await countSelects(() => small.find({}));
        expect(ids(result.items)).to.deep.eq(['r1', 'r2', 'r3']);
        expect(result.total).to.eq(3);
        expect(selects, 'one rule query and one subject query').to.eq(2);
        const paged = await small.find({}, { limit: 5, offset: 0 });
        expect(ids(paged.items)).to.deep.eq(['r1', 'r2']);
        expect(paged.total).to.eq(3);
      });
    });

    describe('writes outside an AuthzAdmin transaction', () => {
      it('are refused without a transaction in scope, or with something that is not a driver', async () => {
        await put(restrict('w1', P1));
        await expect(store.put(restrict('r1', F1), root, { driver: db.driver })).to.be.rejectedWith(AuthzConfigError, /transaction/);
        await expect(store.put(restrict('r1', F1), root, { driver: {} })).to.be.rejectedWith(AuthzConfigError, /OrmDriver/);
        await expect(store.delete('w1', { driver: db.driver })).to.be.rejectedWith(AuthzConfigError, /transaction/);
        await expect(store.forgetScope(P1, { driver: db.driver })).to.be.rejectedWith(AuthzConfigError, /transaction/);
        expect((await ruleRows()).map((r) => r.id)).to.deep.eq(['w1']);
        expect(await version()).to.eq('1');
      });

      it('are refused on a transaction of another connection (D-L2-2)', async () => {
        await put(restrict('w1', P1));
        const other = (fn: (tx: AuthzTx) => Promise<unknown>) => db.second!.transaction((driver: OrmDriver) => fn({ driver }));

        await expect(other((tx) => store.put(restrict('r1', F1), root, tx))).to.be.rejectedWith(AuthzConfigError, /l2-rule_store-second/);
        await expect(other((tx) => store.delete('w1', tx))).to.be.rejectedWith(AuthzConfigError, /connection/);
        await expect(other((tx) => store.forgetScope(P1, tx))).to.be.rejectedWith(AuthzConfigError, /connection/);

        expect(await rawQuery(db.second!, 'SELECT id FROM authz_rule')).to.deep.eq([]);
        expect(await rawQuery(db.second!, 'SELECT domain FROM authz_version')).to.deep.eq([]);
        expect((await ruleRows()).map((r) => r.id)).to.deep.eq(['w1']);
        expect(await version()).to.eq('1');
      });
    });
  });
}
