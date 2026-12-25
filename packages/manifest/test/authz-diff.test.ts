import { expect } from 'chai';
import 'mocha';
import { diffAuthz, diffManifest, failsOn, isOpenAccess, renderMarkdown } from '../src/index.js';
import type { AuthzPermissionInput, AuthzSection, Manifest, ManifestDiff, PermissionChangeRow, PolicyRef } from '../src/index.js';
import { controllerEntry, manifestWith, routeEntry, src } from './support.js';

type Entry = AuthzSection['entryPoints'][number];

const access = (...options: unknown[]): PolicyRef[][] => [[{ type: 'AccessPolicy', options }]];
const section = (over: Partial<AuthzSection> = {}): AuthzSection => ({ flow: { entryPoints: 0, unresolvedRoots: 0, opaqueCalls: 0, externalCalls: 0, foreignModelQueries: 0 }, resources: [], permissions: [], entryPoints: [], findings: [], ignores: [], ...over });
const withAuthz = (over: Partial<AuthzSection>): Manifest => manifestWith({ authz: section(over) });
const entry = (kind: Entry['kind'], id: string, groups: PolicyRef[][]): Entry => ({ kind, id, access: groups, source: src() });
const socketAccess = (...options: unknown[]): PolicyRef[][] => [[{ type: 'SocketAccessPolicy', options }]];
const command = (groups: PolicyRef[][]): Manifest => withAuthz({ entryPoints: [entry('socket-command', 'notes.add', groups)] });
const route = (groups: PolicyRef[][]): Manifest => withAuthz({ entryPoints: [entry('route', 'GET /notes', groups)] });
const summary = (base: Manifest, head: Manifest) => diffAuthz(base, head).map((c) => [c.kind, c.id, c.breaking, c.widening ?? false, c.detail]);

describe('isOpenAccess', () => {
  const open = (type: string): PolicyRef => ({ type });

  it('is open with no group, or with one group of open declarations alone: groups are alternatives', () => {
    expect(isOpenAccess([])).to.equal(true);
    expect(isOpenAccess([[open('Public')]])).to.equal(true);
    expect(isOpenAccess([[open('AllowAnonymous')]])).to.equal(true);
    expect(isOpenAccess([[open('Public'), open('AllowAnonymous')]])).to.equal(true);
    expect(isOpenAccess([...access('notes:read'), [open('AllowAnonymous')]])).to.equal(true);
  });

  it('is guarded when every group requires something, an open declaration beside a requirement included', () => {
    expect(isOpenAccess(access('notes:read'))).to.equal(false);
    expect(isOpenAccess([[open('Public'), ...access('notes:read')[0]]])).to.equal(false);
    expect(isOpenAccess([...access('notes:read'), [open('RateLimit')]])).to.equal(false);
    expect(isOpenAccess(access({ allowAnonymous: true }))).to.equal(false);
  });

  it('ignores an empty group, which the route builder drops', () => {
    expect(isOpenAccess([[]])).to.equal(true);
    expect(isOpenAccess([[], ...access('notes:read')])).to.equal(false);
  });
});

describe('diffAuthz', () => {
  it('keeps the OR/AND structure of entry access and flags newly guarded entries as breaking', () => {
    expect(summary(command([]), command(access('note:create', 'note:write')))).to.deep.equal([['changed', 'socket-command notes.add', true, false, 'access none -> (note:create OR note:write)']]);
  });

  it('shows the options object of an access policy, and anonymous access as a widening', () => {
    expect(summary(command(access('note:read')), command(access('note:read', { allowAnonymous: true })))).to.deep.equal([
      ['changed', 'socket-command notes.add', false, true, 'access (note:read) -> (note:read {"allowAnonymous":true})'],
    ]);
  });

  it('reads Public and AllowAnonymous as open declarations, not as guards', () => {
    const open: PolicyRef[][] = [[{ type: 'Public', options: ['probe'] }]];
    expect(summary(command([]), command(open))).to.deep.equal([['changed', 'socket-command notes.add', false, false, 'access none -> (Public(probe))']]);
    expect(summary(command(open), command(access('note:read'))).map((c) => [c[2], c[3]])).to.deep.equal([[true, false]]);
    expect(summary(command(access('note:read')), command([[{ type: 'AllowAnonymous', options: [] }]]))).to.deep.equal([['changed', 'socket-command notes.add', false, true, 'access (note:read) -> (AllowAnonymous)']]);
  });

  it('leaves a route to the permissions and routes sections unless the change widens or lies in the options', () => {
    expect(summary(route(access('note:read', 'note:write')), route(access('note:read')))).to.deep.equal([]);
    expect(summary(withAuthz({}), route(access('note:read')))).to.deep.equal([]);
    expect(summary(route(access('note:read')), route(access('note:read', { resource: { type: 'note' } })))).to.deep.equal([
      ['changed', 'route GET /notes', false, false, 'access (note:read) -> (note:read {"resource":{"type":"note"}})'],
    ]);
    expect(summary(route(access('note:read')), route([]))).to.deep.equal([['changed', 'route GET /notes', false, true, 'access (note:read) -> none']]);
  });

  it('a change that is not a pure strengthening is a widening: a requirement dropped or swapped, an alternative added', () => {
    const either: PolicyRef[][] = [...access('note:read'), ...access('note:audit')];
    expect(summary(command(access('note:admin')), command(access('note:read')))).to.deep.equal([['changed', 'socket-command notes.add', false, true, 'access (note:admin) -> (note:read)']]);
    expect(summary(command(access('note:read')), command(either))).to.deep.equal([['changed', 'socket-command notes.add', false, true, 'access (note:read) -> (note:read) OR (note:audit)']]);
    expect(summary(command(access('note:read', { resource: { type: 'note' } })), command(access('note:read', { resource: { type: 'doc' } }))).map((c) => c[3])).to.deep.equal([true]);
    expect(summary(route(access('note:admin')), route(access('note:read')))).to.deep.equal([['changed', 'route GET /notes', false, true, 'access (note:admin) -> (note:read)']]);
  });

  it('reads access groups as alternatives: an open group leaves the entry unguarded', () => {
    const orAnonymous: PolicyRef[][] = [...access('note:read'), [{ type: 'AllowAnonymous', options: [] }]];
    expect(summary(command(access('note:read')), command(orAnonymous))).to.deep.equal([['changed', 'socket-command notes.add', false, true, 'access (note:read) -> (note:read) OR (AllowAnonymous)']]);
    expect(summary(command(orAnonymous), command(access('note:read')))).to.deep.equal([['changed', 'socket-command notes.add', true, false, 'access (note:read) OR (AllowAnonymous) -> (note:read)']]);
  });

  it('ignores an empty access group, which the route builder drops', () => {
    expect(summary(command(access('note:read')), command([...access('note:read'), []]))).to.deep.equal([['changed', 'socket-command notes.add', false, false, 'access (note:read) -> (note:read) OR ()']]);
  });

  it('reads the permissions of one access policy as alternatives: one added is a widening, one dropped is not', () => {
    const wider = 'access (note:write) -> (note:write OR note:read)';
    expect(summary(route(access('note:write')), route(access('note:write', 'note:read')))).to.deep.equal([['changed', 'route GET /notes', false, true, wider]]);
    expect(summary(command(socketAccess('note:write')), command(socketAccess('note:write', 'note:read')))).to.deep.equal([['changed', 'socket-command notes.add', false, true, wider]]);
    expect(summary(command(socketAccess('note:write', 'note:read')), command(socketAccess('note:write')))).to.deep.equal([['changed', 'socket-command notes.add', false, false, 'access (note:write OR note:read) -> (note:write)']]);
    expect(summary(route(access('note:write', 'note:read')), route(access('note:write', 'note:audit'))).map((c) => c[3])).to.deep.equal([true]);
  });

  it('reads several policies of one group as all required', () => {
    const both = (...groups: PolicyRef[][][]): PolicyRef[][] => [groups.flatMap((g) => g[0])];
    const classAndHandler = both(socketAccess('note:read', 'note:write'), socketAccess('note:admin'));
    expect(summary(command(socketAccess('note:read', 'note:write')), command(classAndHandler))).to.deep.equal([
      ['changed', 'socket-command notes.add', false, false, 'access (note:read OR note:write) -> ((note:read OR note:write) AND note:admin)'],
    ]);
    expect(summary(command(classAndHandler), command(socketAccess('note:admin'))).map((c) => c[3])).to.deep.equal([true]);
    expect(summary(command(classAndHandler), command(both(socketAccess('note:read'), socketAccess('note:admin')))).map((c) => c[3])).to.deep.equal([false]);
  });

  it('a pure strengthening is not: a requirement added, an alternative removed', () => {
    const either: PolicyRef[][] = [...access('note:read'), ...access('note:audit')];
    expect(summary(command(access('note:read')), command([[...access('note:read')[0], { type: 'OwnerPolicy', options: [] }]])).map((c) => c[3])).to.deep.equal([false]);
    expect(summary(command(either), command(access('note:audit'))).map((c) => c[3])).to.deep.equal([false]);
  });

  it('lists added and removed resources, ignores and a changed policy hash', () => {
    const base = withAuthz({ resources: [{ type: 'doc', model: 'app:Doc', relations: [], source: src() }], policyHash: 'a'.repeat(64) });
    const head = withAuthz({
      ignores: [{ code: 'AUTHZ001', reason: 'nightly export', source: { ...src(), line: 9 } }],
      policyHash: 'b'.repeat(64),
    });
    expect(diffAuthz(base, head).map((c) => [c.kind, c.id, c.breaking, c.widening ?? false])).to.deep.equal([
      ['removed', 'resource doc', false, true],
      ['added', 'ignore AUTHZ001 app/src/x.ts: nightly export', false, false],
      ['changed', 'policyHash', false, false],
    ]);
  });

  it('is empty when neither manifest has an authz section', () => {
    expect(diffAuthz(manifestWith(), manifestWith())).to.deep.equal([]);
  });
});

describe('diffManifest with permission rows', () => {
  const rows: AuthzPermissionInput = {
    rows: [
      { holder: 'role:accountant@org', permission: 'invoice:delete', before: 'never', after: 'always', widening: true, code: 'AZV010', engine: 'exact', counterexample: 'user:u1 with org:o1#accountant@user:u1 can now invoice:delete invoice:i1' },
      { holder: 'invoice#owner', permission: 'invoice:approve', before: 'always', after: 'never', widening: false },
    ],
  };

  it('says in the permissions section that a list of permissions is one requirement', () => {
    const app = (...permissions: string[]): Manifest => manifestWith({ controllers: [controllerEntry({ className: 'NotesController', routes: [routeEntry('get', '/notes', { access: permissions })] })] });
    expect(diffManifest(app('note:write'), app('note:write', 'note:read')).changes.map((c) => [c.section, c.breaking, c.detail])).to.deep.equal([
      ['permissions', false, 'note:read OR note:write now required on GET /notes; note:write no longer required on GET /notes'],
    ]);
    expect(diffManifest(app('note:write', 'note:read'), app('note:read', 'note:write')).changes).to.deep.equal([]);
  });

  it('carries the rows; a narrowing is breaking and a widening is flagged', () => {
    const diff = diffManifest(manifestWith(), manifestWith(), { permissions: rows });
    expect(diff.authz).to.deep.equal(rows);
    expect([diff.breaking, diff.widening]).to.deep.equal([true, true]);
  });

  it('renders the permission table with the verdict and the counterexample', () => {
    const md = renderMarkdown(diffManifest(manifestWith(), manifestWith(), { permissions: rows }));
    expect(md).to.contain('Result: **BREAKING** (1 breaking of 2 changes)');
    expect(md).to.contain('Access: widened, or a widening could not be ruled out (see authz)');
    expect(md).to.contain('### authz permissions');
    expect(md).to.contain('| Holder | Permission | Before | After | Verdict | Counterexample |');
    expect(md).to.contain('| `role:accountant@org` | `invoice:delete` | never | always | AZV010 exact | user:u1 with org:o1#accountant@user:u1 can now invoice:delete invoice:i1 |');
    expect(md).to.contain('| `invoice#owner` | `invoice:approve` | always | never |  | narrowing (breaking for clients) |');
  });

  it('prints the note when the rows could not be computed', () => {
    const md = renderMarkdown(diffManifest(manifestWith(), manifestWith(), { permissions: { rows: [], note: 'install @spinajs/authz-verify to compare the permission matrix', gap: 'verifier-missing' } }));
    expect(md).to.contain('> **authz:** install @spinajs/authz-verify to compare the permission matrix');
  });

  it('leaves a diff without options as it was', () => {
    expect(diffManifest(manifestWith(), manifestWith())).to.deep.equal({ base: '0'.repeat(64), head: '0'.repeat(64), changes: [], breaking: false });
  });
});

describe('failsOn: one test per row of the fail-level table', () => {
  const row = (over: Partial<PermissionChangeRow> = {}): PermissionChangeRow => ({ holder: 'role:viewer@org', permission: 'invoice:read', before: 'never', after: 'always', widening: true, ...over });
  const withRows = (permissions: AuthzPermissionInput): ManifestDiff => diffManifest(manifestWith(), manifestWith(), { permissions });
  const levels = (diff: ManifestDiff): boolean[] => [failsOn(diff, 'breaking'), failsOn(diff, 'widening')];

  it('a breaking change of a section fails both levels', () => {
    expect(levels(diffManifest(command([]), command(access('note:read'))))).to.deep.equal([true, true]);
  });

  it('a holder that loses a permission fails both levels', () => {
    expect(levels(withRows({ rows: [row({ before: 'always', after: 'never', widening: false })] }))).to.deep.equal([true, true]);
  });

  it('a head that lost the policy IR of its base fails both levels', () => {
    expect(levels(withRows({ rows: [], gap: 'head-ir-missing' }))).to.deep.equal([true, true]);
  });

  it('a holder that gains a permission fails widening only', () => {
    expect(levels(withRows({ rows: [row({ code: 'AZV010', engine: 'exact', counterexample: 'user:u1 can now invoice:read invoice:i1' })] }))).to.deep.equal([false, true]);
  });

  it('a widening row without a counterexample fails widening only', () => {
    for (const code of ['AZV090', 'AZV003', 'AZV007', 'AZV002']) expect(levels(withRows({ rows: [row({ after: 'conditional', code })] })), code).to.deep.equal([false, true]);
  });

  it('a new opaque part a permission reaches fails widening only', () => {
    expect(levels(withRows({ rows: [row({ holder: 'opaque', after: 'conditional', code: 'AZV003' })] }))).to.deep.equal([false, true]);
  });

  it('an entry point that loses its guard or has it weakened, and a removed access resource, fail widening only', () => {
    expect(levels(diffManifest(command(access('note:read')), command([])))).to.deep.equal([false, true]);
    expect(levels(diffManifest(command(access('note:admin')), command(access('note:read'))))).to.deep.equal([false, true]);
    expect(levels(diffManifest(withAuthz({ resources: [{ type: 'doc', model: 'app:Doc', relations: [], source: src() }] }), withAuthz({})))).to.deep.equal([false, true]);
  });

  it('a missing verifier and a change outside the matrix fail widening only', () => {
    expect(levels(withRows({ rows: [], gap: 'verifier-missing' }))).to.deep.equal([false, true]);
    expect(levels(withRows({ rows: [], gap: 'outside-matrix' }))).to.deep.equal([false, true]);
  });

  it('a base without a policy IR, and no change at all, fail neither level', () => {
    expect(levels(withRows({ rows: [], gap: 'base-ir-missing' }))).to.deep.equal([false, false]);
    expect(levels(diffManifest(manifestWith(), manifestWith()))).to.deep.equal([false, false]);
  });
});
