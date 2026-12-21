import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import { AuditNotSupported, AuditWriteFailed, ERASURE } from '@spinajs/audit';
import { MemoryAuditStore } from '@spinajs/audit/testing';
import { DecisionLogReader } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { collectEvidence } from '../src/index.js';
import { DeletionsSource } from '../src/sections/deletions.js';
import { DenialsSource } from '../src/sections/denials.js';
import { IntegritySource } from '../src/sections/integrity.js';
import { PersonalReadsSource } from '../src/sections/personal-reads.js';
import { SecuritySource } from '../src/sections/security.js';
import type { EvidenceOptions } from '../src/index.js';
import { ELSEWHERE, MemoryDecisionLog, REPORT, REPORTS, SPREAD_ORDERS, decision, event, inTenant, seed, seedElsewhere } from './fixtures/logs.js';
import { manifestWith } from './fixtures/manifest.js';
import { auditModule, eachPage, notInstalled } from '../src/sections/trails.js';

const window = { from: new Date('2026-10-01T00:00:00Z'), to: new Date('2026-12-31T23:59:59Z') };
const all: EvidenceOptions = { scope: 'all' };
const current: EvidenceOptions = { scope: 'current' };
const manifest = manifestWith();

const TRAILS = {
  default: { store: 'ScopedAuditStore' },
  history: { store: 'ScopedAuditStore' },
  security: { store: 'ScopedAuditStore' },
  sealed: { store: 'ScopedAuditStore', integrity: 'sealed' },
  stopped: { store: 'ScopedAuditStore', integrity: 'sealed' },
  spread: { store: 'ScopedAuditStore', integrity: 'sealed' },
  orphan: { store: 'NoSuchStore', integrity: 'sealed' },
  unverifiable: { store: 'MemoryAuditStore', integrity: 'sealed' },
  logged: { store: 'LogAuditStore' },
};

describe('activity evidence sections', function () {
  this.timeout(20000);
  let app: TestApp | undefined;

  beforeEach(async () => {
    MemoryAuditStore.clear();
    MemoryDecisionLog.records = [];
    app = await createTestApp({ bootstrap: false, config: { audit: { trails: TRAILS } } });
  });

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
  });

  it('deletions: counts deletes per subject type and lists every erasure record by kind', async () => {
    await seed('history', [
      event({ kind: 'data', action: 'delete', subject: { type: 'invoices', id: '1' } }),
      event({ kind: 'data', action: 'delete', subject: { type: 'invoices', id: '2' } }),
      event({ kind: 'data', action: 'delete', subject: { type: 'users', id: '9' } }),
      event({ kind: 'data', action: 'update', subject: { type: 'users', id: '9' } }),
      event({ kind: 'data', action: 'delete', subject: { type: 'users', id: '8' }, at: new Date('2026-09-30T23:59:59Z') }),
      event({ ...ERASURE, subject: { type: 'users', id: '9' }, actor: 'user:admin', data: { redacted: 4 } }),
    ]);
    await seed('default', [
      event({ ...ERASURE, subject: { type: 'data_subject', id: 'users:42' }, data: { redacted: 2 } }),
      event({ kind: 'custom', action: 'privacy.erasure', subject: { type: 'data_subject', id: 'users:42' }, actor: 'user:dpo' }),
    ]);

    const data = (await new DeletionsSource().collect(manifest, window, all))!.data;

    expect(data.deletes).to.deep.equal([
      { subjectType: 'invoices', count: 2 },
      { subjectType: 'users', count: 1 },
    ]);
    expect(data.subjectErasures.map((e) => [e.trail, e.subjectType, e.actor, e.redacted])).to.deep.equal([['history', 'users', 'user:admin', 4]]);
    expect(data.dataSubjectErasures.map((e) => [e.trail, e.subjectType, e.redacted, e.at])).to.deep.equal([['default', 'data_subject', 2, '2026-11-15T10:00:00.000Z']]);
    expect(data.dataSubjectErasures[0]).to.not.have.property('subject');
    expect(data.privacyErasures.map((e) => [e.subjectType, e.actor])).to.deep.equal([['data_subject', 'user:dpo']]);
    expect(data.unreadable.map((u) => u.trail)).to.deep.equal(['logged', 'orphan']);
  });

  it('personal-reads: counts read events per subject type and actor type, every page of the window', async () => {
    const many = Array.from({ length: 1001 }, (_, i) => event({ kind: 'read', action: 'patient.read', subject: { type: 'patients', id: String(i) }, actor: 'user:7', data: { email: 'a@b.c' } }));
    await seed('default', many);
    await seed('history', [event({ kind: 'read', action: 'invoice.read', subject: { type: 'invoices', id: '1' }, actor: 'service:billing', at: new Date('2026-10-02T00:00:00Z') }), event({ kind: 'action', action: 'invoice.export' })]);

    const data = (await new PersonalReadsSource().collect(manifest, window, all))!.data;

    expect(data.total).to.equal(1002);
    expect(data.counts).to.deep.equal([
      { subjectType: 'invoices', actorType: 'service', count: 1 },
      { subjectType: 'patients', actorType: 'user', count: 1001 },
    ]);
    expect(data.first).to.have.length(100);
    expect(data.first[0]).to.include({ trail: 'history', action: 'invoice.read', actor: 'service:billing' });
    expect(data.first[1]).to.include({ trail: 'default', action: 'patient.read', actor: 'user:7' });
    expect(data.first[1]).to.not.have.property('data');

    const audit = (await auditModule())!;
    const pages: Array<[string, number]> = [];
    await eachPage(audit, window, all, { kinds: ['read'] }, (trail, page) => {
      if (page.length > 0) pages.push([trail, page.length]);
    });
    expect(pages).to.deep.equal([
      ['default', 1000],
      ['default', 1],
      ['history', 1],
    ]);
  });

  it('reads every connection that holds a trail table: events and erasure records written elsewhere are counted, and their refs name the connection', async () => {
    // Written elsewhere first, so at the same time the other connection's seq is the lower one.
    await seedElsewhere('default', [
      event({ kind: 'read', action: 'patient.read', subject: { type: 'patients', id: '2' }, at: new Date('2026-11-14T10:00:00Z') }),
      event({ kind: 'read', action: 'patient.read', subject: { type: 'patients', id: '3' } }),
      event({ kind: 'data', action: 'delete', subject: { type: 'orders', id: '7' } }),
      event({ ...ERASURE, subject: { type: 'orders', id: '7' }, data: { redacted: 3 } }),
    ]);
    await seed('default', [
      event({ kind: 'read', action: 'patient.read', subject: { type: 'patients', id: '1' } }),
      event({ ...ERASURE, subject: { type: 'orders', id: '8' }, data: { redacted: 1 }, at: new Date('2026-11-16T10:00:00Z') }),
    ]);

    const reads = (await new PersonalReadsSource().collect(manifest, window, all))!.data;
    expect(reads.total).to.equal(3);
    expect(reads.first.map((e) => [e.subject?.id, e.connection])).to.deep.equal([
      ['2', ELSEWHERE],
      ['1', undefined],
      ['3', ELSEWHERE],
    ]);
    expect(reads.first[1]).to.not.have.property('connection');

    const deletions = (await new DeletionsSource().collect(manifest, window, all))!.data;
    expect(deletions.deletes).to.deep.equal([{ subjectType: 'orders', count: 1 }]);
    // The own connection is walked first; the list is by time, so the earlier erasure written elsewhere leads.
    expect(deletions.subjectErasures.map((e) => [e.trail, e.connection, e.subjectType, e.redacted])).to.deep.equal([
      ['default', ELSEWHERE, 'orders', 3],
      ['default', undefined, 'orders', 1],
    ]);
  });

  it('optional @spinajs/audit: only a missing @spinajs/audit itself means not installed', () => {
    const missing = (message: string) => Object.assign(new Error(message), { code: 'ERR_MODULE_NOT_FOUND' });
    expect(notInstalled(missing("Cannot find package '@spinajs/audit' imported from /app/node_modules/@spinajs/compliance/lib/sections/trails.js"))).to.equal(true);
    expect(notInstalled(missing("Cannot find package 'luxon' imported from /app/node_modules/@spinajs/audit/lib/audit.js"))).to.equal(false);
    expect(notInstalled(new Error("Cannot find package '@spinajs/audit'"))).to.equal(false);
  });

  it('security: counts security events by action and outcome', async () => {
    await seed('security', [event({ kind: 'security', action: 'login', outcome: 'ok' }), event({ kind: 'security', action: 'login', outcome: 'failed' }), event({ kind: 'security', action: 'login', outcome: 'failed' }), event({ kind: 'security', action: 'lockout' })]);

    const data = (await new SecuritySource().collect(manifest, window, all))!.data;

    expect(data.total).to.equal(4);
    expect(data.counts).to.deep.equal([
      { action: 'lockout', outcome: 'ok', count: 1 },
      { action: 'login', outcome: 'failed', count: 2 },
      { action: 'login', outcome: 'ok', count: 1 },
    ]);
  });

  it('integrity: verifies each sealed trail and reports one that cannot verify without failing the bundle', async () => {
    const data = (await new IntegritySource().collect(manifest, window, all))!.data;

    expect(data.find((r) => r.trail === 'sealed')).to.deep.equal({ trail: 'sealed', sealed: true, verified: true, tampered: false, complete: true, intact: 7, redacted: 1, unsealed: 3, keylessHead: false, staleUnsealed: 0, unexplainedRedactions: 0, earlyPrunes: 0, report: REPORT });
    expect(data.find((r) => r.trail === 'stopped')).to.deep.include({ verified: true, tampered: false, complete: false, staleUnsealed: 2, unexplainedRedactions: 1, earlyPrunes: 1, report: REPORTS.stopped });
    const unverifiable = data.find((r) => r.trail === 'unverifiable');
    expect(unverifiable).to.include({ sealed: true, verified: false });
    expect(unverifiable && 'reason' in unverifiable ? unverifiable.reason : '').to.contain('cannot verify seals');
    const orphan = data.find((r) => r.trail === 'orphan');
    expect(orphan).to.include({ sealed: true, verified: false });
    expect(orphan && 'reason' in orphan ? orphan.reason : '').to.contain('no AuditStore is registered');
    expect(data.find((r) => r.trail === 'default')).to.deep.equal({ trail: 'default', sealed: false });
    expect((await collectEvidence(manifest, window)).sections.map((s) => s.id)).to.include('integrity');
  });

  it('integrity: verifies a sealed trail on every connection that holds its table, one row per connection', async () => {
    const rows = (await new IntegritySource().collect(manifest, window, all))!.data.filter((r) => r.trail === 'spread');

    expect(rows).to.have.length(2);
    expect(rows[0]).to.deep.include({ trail: 'spread', verified: true, tampered: false }).and.not.have.property('connection');
    expect(rows[1]).to.deep.include({ trail: 'spread', connection: 'orders', sealed: true, verified: true, tampered: true, complete: false, intact: 1, report: SPREAD_ORDERS });
    const current = await inTenant('acme', () => new IntegritySource().collect(manifest, window, { scope: 'current' }));
    expect(current!.data.filter((r) => r.trail === 'spread')[1]).to.deep.equal({ trail: 'spread', connection: 'orders', sealed: true, verified: true, tampered: true, complete: false });
  });

  it('integrity: a trail whose walk fails before or after its first verdict fails the bundle', async () => {
    for (const [trail, error, message] of [
      ['cut', AuditNotSupported, 'audit: connection orders cannot be verified'],
      ['walled', AuditWriteFailed, 'could not look for table audit_walled on connection "orders"'],
    ] as const) {
      await app?.dispose();
      app = await createTestApp({ bootstrap: false, config: { audit: { trails: { ...TRAILS, [trail]: { store: 'ScopedAuditStore', integrity: 'sealed' } } } } });
      const failure: unknown = await new IntegritySource().collect(manifest, window, all).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(failure).to.be.instanceOf(error).and.have.property('message').that.contains(message);
    }
  });

  it('integrity: a trail whose reader verifies no connection is reported not verified', async () => {
    await app?.dispose();
    app = await createTestApp({ bootstrap: false, config: { audit: { trails: { ...TRAILS, hollow: { store: 'ScopedAuditStore', integrity: 'sealed' } } } } });
    const rows = (await new IntegritySource().collect(manifest, window, all))!.data.filter((r) => r.trail === 'hollow');

    expect(rows).to.deep.equal([{ trail: 'hollow', sealed: true, verified: false, reason: 'audit: the reader of trail "hollow" verified no connection' }]);
  });

  it('denials: the decision log summary and the first denied records; no reader omits the section with a note', async () => {
    expect((await collectEvidence(manifest, window)).notes).to.include('denials: no DecisionLogReader is registered (import @spinajs/authz-orm/audit with a database decision log)');

    DI.register(MemoryDecisionLog).as(DecisionLogReader);
    MemoryDecisionLog.records = [{ record: decision({ id: 'd1', allowed: true, permission: 'invoice:read' }) }, { record: decision({ id: 'd2', allowed: false, permission: 'invoice:approve', reason: 'not an accountant', tenant: 'acme', facts: { principal: { type: 'user', id: '1' } } }) }, { record: decision({ id: 'd3', allowed: false, permission: 'invoice:approve', at: '2027-01-01T00:00:00.000Z' }) }];

    const data = (await new DenialsSource().collect(manifest, window, all))!.data;

    expect(data.summary).to.deep.equal({ total: 2, denied: 1, byPermission: { 'invoice:read': { allowed: 1, denied: 0 }, 'invoice:approve': { allowed: 0, denied: 1 } } });
    expect(data.first).to.deep.equal([{ id: 'd2', at: '2026-11-15T10:00:00.000Z', domain: 'default', principal: 'user:1', permission: 'invoice:approve', resource: { type: 'invoice', id: '7' }, reason: 'not an accountant', tenant: 'acme', policyHash: 'p' }]);
  });

  it("two tenants: scope 'current' inside acme reads acme's records only; scope 'all' inside acme fails naming --all-tenants", async () => {
    DI.register(MemoryDecisionLog).as(DecisionLogReader);
    MemoryDecisionLog.records = [{ tenant: 'acme', record: decision({ id: 'a1', allowed: false, permission: 'invoice:read' }) }, { tenant: 'globex', record: decision({ id: 'g1', allowed: false, permission: 'invoice:read' }) }];
    await seed('default', [event({ kind: 'read', action: 'patient.read', tenant: 'acme' }), event({ kind: 'read', action: 'patient.read', tenant: 'globex' }), event({ kind: 'read', action: 'patient.read', tenant: 'globex' })]);

    const acme = await inTenant('acme', () => collectEvidence(manifest, window, { scope: 'current' }));
    expect(acme.sections.find((s) => s.id === 'personal-reads')?.data).to.include({ total: 1 });
    expect(acme.sections.find((s) => s.id === 'denials')?.data).to.deep.include({ first: [decision({ id: 'a1', allowed: false, permission: 'invoice:read' })].map(({ id, at, domain, principal, permission, resource, policyHash }) => ({ id, at, domain, principal, permission, resource, policyHash })) });
    expect(acme.sections.find((s) => s.id === 'denials')?.data).to.deep.include({ summary: { total: 1, denied: 1, byPermission: { 'invoice:read': { allowed: 0, denied: 1 } } } });
    const integrity = await inTenant('acme', () => new IntegritySource().collect(manifest, window, current));
    expect(integrity!.data.find((r) => r.trail === 'sealed')).to.deep.equal({ trail: 'sealed', sealed: true, verified: true, tampered: false, complete: true });
    expect((await new PersonalReadsSource().collect(manifest, window, all))!.data.total).to.equal(3);
    expect((await new PersonalReadsSource().collect(manifest, window, current))!.data.total).to.equal(3);

    const refused = await inTenant('acme', () => collectEvidence(manifest, window)).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(refused).to.be.instanceOf(InvalidOperation);
    expect(refused instanceof Error ? refused.message : '').to.contain('could not read its log').and.contain('--all-tenants <reason>').and.contain('reads or changes the rows of every tenant');

    expect((await new DenialsSource().collect(manifest, window, all))!.data.summary.total).to.equal(2);
    const denials = await inTenant('acme', () => new DenialsSource().collect(manifest, window, all)).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(denials instanceof Error ? denials.message : '').to.contain('section denials could not read its log').and.contain('--all-tenants <reason>');

    // Each trail section asks for every scope itself: collectEvidence above already fails on the denials section.
    for (const source of [new PersonalReadsSource(), new DeletionsSource(), new SecuritySource()]) {
      const failed = await inTenant('acme', (): Promise<unknown> => source.collect(manifest, window, all)).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(failed, source.id).to.be.instanceOf(InvalidOperation);
      expect(failed instanceof Error ? failed.message : '', source.id).to.contain(`section ${source.id} could not read its log`).and.contain('--all-tenants <reason>');
    }
  });
});
