import 'mocha';
import { expect } from 'chai';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type * as Verify from '@spinajs/authz-verify';
import type { FailLevel, Manifest } from '@spinajs/manifest';
import { ManifestDiff } from '../src/cli/ManifestDiff.js';
import type { VerifyModule } from '../src/cli/verify-module.js';
import { invoicesIR } from '../../authz-verify/test/fixtures/invoices.js';

const appBasic = fileURLToPath(new URL('../../compiler/test/fixtures/app-basic/app.manifest.json', import.meta.url));

/** The base policy, or the head one: the same with `invoice:delete` on the accountant's relation. */
function ir(name: 'base' | 'head'): string {
  const policy = invoicesIR();
  if (name === 'head') policy.permissions['invoice:delete'] = { type: 'invoice', relation: 'approve', list: false, source: { origin: 'config:authz' } };
  return JSON.stringify(policy);
}

// Stops compiling when the interface the CLI declares for itself no longer fits the package.
const conforms = (m: typeof Verify): VerifyModule => m;

class Captured extends ManifestDiff {
  public output = '';
  protected override write(text: string): void {
    this.output += text;
  }
}

/** The command on a machine without `@spinajs/authz-verify`. */
class WithoutVerifier extends Captured {
  protected override verifier(): Promise<undefined> {
    return Promise.resolve(undefined);
  }
}

describe('manifest:diff, authz permissions', function () {
  this.timeout(60000);

  let dir: string;
  const write = (name: string, policy?: string): string => {
    const m = JSON.parse(readFileSync(appBasic, 'utf8')) as Manifest;
    m.authz = { flow: { entryPoints: 0, unresolvedRoots: 0, opaqueCalls: 0, externalCalls: 0, foreignModelQueries: 0 }, resources: [], permissions: [], entryPoints: [], findings: [], ignores: [], ...(policy === undefined ? {} : { ir: policy }) };
    const file = join(dir, `${name}.json`);
    writeFileSync(file, JSON.stringify(m));
    return file;
  };
  /** The exit code `--fail-on level` leaves for the two manifests. */
  const exit = async (cmd: ManifestDiff, base: string, head: string, level: FailLevel): Promise<number | undefined> => {
    process.exitCode = undefined;
    await cmd.execute(base, head, { format: 'json', failOn: level });
    return typeof process.exitCode === 'number' ? process.exitCode : undefined;
  };
  /** The base policy with a caveat edited: no holder x permission cell changes. */
  const caveatEdited = (): string => {
    const policy = JSON.parse(ir('base')) as { caveats: Record<string, { expr: unknown }> };
    policy.caveats.status_is_frozen.expr = { attr: 'resource.status', eq: 'locked' };
    return JSON.stringify(policy);
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'spinajs-manifest-diff-authz-'));
    process.exitCode = undefined;
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    process.exitCode = undefined;
  });

  it('declares an interface that fits @spinajs/authz-verify', async () => {
    expect(conforms(await import('@spinajs/authz-verify'))).to.have.property('permissionDiff');
  });

  it('adds the widened cells with their verdict and counterexample', async () => {
    const cmd = new Captured();
    await cmd.execute(write('base', ir('base')), write('head', ir('head')), { format: 'json' });
    const diff = JSON.parse(cmd.output) as { widening?: boolean; authz: { rows: Array<{ holder: string; permission: string; code?: string; engine?: string; counterexample?: string }> } };
    expect(diff.authz.rows.map((r) => [r.holder, r.permission, r.code, r.engine, r.counterexample])).to.deep.equal([
      ['group#member', 'invoice:delete', 'AZV010', 'exact', 'user:u1 with invoice:i1#parent@project:p1, project:p1#parent@org:o1, org:o1#accountant@group:g1#member, group:g1#member@user:u1 can now invoice:delete invoice:i1'],
      ['role:accountant@org', 'invoice:delete', 'AZV010', 'exact', 'user:u1 with invoice:i1#parent@project:p1, project:p1#parent@org:o1, org:o1#accountant@user:u1 can now invoice:delete invoice:i1'],
    ]);
    expect(diff.widening).to.equal(true);
  });

  it('a holder that gains a permission passes --fail-on breaking and fails --fail-on widening', async () => {
    const [base, head] = [write('base', ir('base')), write('head', ir('head'))];
    expect(await exit(new Captured(), base, head, 'breaking')).to.equal(undefined);
    expect(await exit(new Captured(), base, head, 'widening')).to.equal(1);
  });

  it('a holder that loses a permission fails both levels', async () => {
    const [base, head] = [write('base', ir('head')), write('head', ir('base'))];
    expect(await exit(new Captured(), base, head, 'breaking')).to.equal(1);
    expect(await exit(new Captured(), base, head, 'widening')).to.equal(1);
  });

  it('a head without the policy IR its base has says so and fails both levels', async () => {
    const [base, head] = [write('base', ir('base')), write('head')];
    const cmd = new Captured();
    await cmd.execute(base, head, { format: 'markdown' });
    expect(cmd.output).to.contain('> **authz:** the head manifest has no policy IR and the base has one (AUTHZ010): the permission matrix is not compared');
    expect(await exit(new Captured(), base, head, 'breaking')).to.equal(1);
    expect(await exit(new Captured(), base, head, 'widening')).to.equal(1);
  });

  it('a base without a policy IR is an adoption and fails neither level', async () => {
    const [base, head] = [write('base'), write('head', ir('head'))];
    const cmd = new Captured();
    await cmd.execute(base, head, { format: 'markdown' });
    expect(cmd.output).to.contain('> **authz:** the base manifest has no policy IR (AUTHZ010): the permission matrix is not compared');
    expect(await exit(new Captured(), base, head, 'breaking')).to.equal(undefined);
    expect(await exit(new Captured(), base, head, 'widening')).to.equal(undefined);
  });

  it('adds nothing and fails nothing when neither side has a policy IR, or both have the same', async () => {
    for (const policy of [undefined, ir('base')]) {
      const cmd = new Captured();
      await cmd.execute(write('base', policy), write('head', policy), { format: 'json', failOn: 'widening' });
      expect((JSON.parse(cmd.output) as { authz?: unknown }).authz).to.equal(undefined);
      expect(process.exitCode).to.equal(undefined);
    }
  });

  it('without @spinajs/authz-verify it says so, passes breaking and fails widening', async () => {
    const [base, head] = [write('base', ir('base')), write('head', ir('head'))];
    const cmd = new WithoutVerifier();
    await cmd.execute(base, head, { format: 'markdown' });
    expect(cmd.output).to.contain('> **authz:** install @spinajs/authz-verify to compare the permission matrix');
    expect(await exit(new WithoutVerifier(), base, head, 'breaking')).to.equal(undefined);
    expect(await exit(new WithoutVerifier(), base, head, 'widening')).to.equal(1);
  });

  it('a policy that changed outside the matrix says so, passes breaking and fails widening', async () => {
    const [base, head] = [write('base', ir('base')), write('head', caveatEdited())];
    const cmd = new Captured();
    await cmd.execute(base, head, { format: 'markdown' });
    expect(cmd.output).to.contain('> **authz:** the policies differ, but no holder x permission cell does: the change is outside what the matrix compares');
    expect(await exit(new Captured(), base, head, 'breaking')).to.equal(undefined);
    expect(await exit(new Captured(), base, head, 'widening')).to.equal(1);
  });
});
