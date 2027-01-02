import * as chai from 'chai';
import 'mocha';
import sinon from 'sinon';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IRFragmentSource, policyHash } from '@spinajs/authz-ir';
import type { IRFragment, PolicyIR } from '@spinajs/authz-ir';
import { AuthorizationModel } from '@spinajs/authz';
import { StaticModel, testHost } from '@spinajs/authz-testing';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';

import { CompileCommand } from '../../src/cli/commands/compile.js';
import { readPolicyVersion } from '../../src/index.js';
import { createChangeLogTables, dropChangeLogTables } from '../support/changelog.js';
import { TestDb } from '../support/db.js';

const expect = chai.expect;

describe('authz:compile', function () {
  this.timeout(60000);
  let db: TestDb;
  let dir: string;
  const out: string[] = [];

  before(async () => {
    db = await TestDb.open();
  });
  after(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'authz-compile-'));
    out.length = 0;
    await createChangeLogTables(db, 'sqlite');
    testHost.activate(DI.RootContainer, 'root', new StaticModel({ name: 'sm', votes: {} }));
  });
  afterEach(async () => {
    sinon.restore();
    await testHost.resetHost();
    await dropChangeLogTables(db, 'sqlite');
    rmSync(dir, { recursive: true, force: true });
    process.exitCode = undefined;
  });

  const file = () => join(dir, 'authz.ir.json');
  const run = async (opts: Record<string, unknown>, orm: Orm = db.orm) => {
    await execute(Object.assign(new CompileCommand(), { Orm: orm, Container: DI.RootContainer }), opts);
  };
  const execute = async (cmd: CompileCommand, opts: Record<string, unknown>) => {
    sinon.stub(cmd as unknown as { out(l: string): void }, 'out').callsFake((l: string) => void out.push(l));
    // The real fail() prints and sets the exit code; the fake keeps the exit code, which the tests assert.
    sinon.stub(cmd as unknown as { fail(l: string): void }, 'fail').callsFake((l: string) => {
      out.push(`FAIL ${l}`);
      process.exitCode = 1;
    });
    await cmd.execute({ out: file(), ...opts });
  };
  const hashLine = () => out.find((l) => l.startsWith('policyHash '))!.split(' ')[1];
  const failed = (text: string) => out.some((l) => l.startsWith('FAIL') && l.includes(text));

  it('writes the policy IR, pretty-printed, and prints its hash', async () => {
    await run({});
    const text = readFileSync(file(), 'utf8');
    expect(text).to.contain('\n  "');
    expect(policyHash(JSON.parse(text) as PolicyIR)).to.equal(hashLine());
    expect(out).to.include(`wrote ${file()}`);
  });

  it('--check passes on a current file, fails on a stale or missing one and writes nothing', async () => {
    await run({});
    out.length = 0;
    await run({ check: true });
    expect(process.exitCode).to.equal(undefined);
    const stale = JSON.stringify({ version: 1, types: {}, permissions: {}, caveats: {}, combine: { default: { algorithm: 'deny-overrides' } }, principal: { ceiling: true, delegation: true, ancestry: 'parent', roles: {} }, opaque: [] });
    writeFileSync(file(), stale);
    await run({ check: true });
    expect(process.exitCode).to.equal(1);
    expect(failed('stale (hash')).to.equal(true);
    expect(readFileSync(file(), 'utf8')).to.equal(stale);
  });

  it('--check names a file it cannot read as unreadable, not as missing', async () => {
    mkdirSync(file());
    await run({ check: true });
    expect(failed('stale (not readable:')).to.equal(true);
    expect(failed('missing')).to.equal(false);
  });

  it('--check reports why: a missing file, invalid JSON and valid JSON that is not a policy IR', async () => {
    await run({ check: true });
    expect(failed('stale (missing)')).to.equal(true);
    out.length = 0;
    writeFileSync(file(), '{ not json');
    await run({ check: true });
    expect(failed('stale (not valid JSON)')).to.equal(true);
    out.length = 0;
    writeFileSync(file(), JSON.stringify({ version: 1 }));
    await run({ check: true });
    expect(failed('stale (invalid IR')).to.equal(true);
    expect(process.exitCode).to.equal(1);
  });

  it('--check refuses the compiled policy with a stray top-level key as not a policy IR', async () => {
    await run({});
    writeFileSync(file(), JSON.stringify({ ...(JSON.parse(readFileSync(file(), 'utf8')) as PolicyIR), policyHash: 'deadbeef' }));
    out.length = 0;
    await run({ check: true });
    expect(failed('stale (invalid IR: not a policy IR)')).to.equal(true);
    expect(process.exitCode).to.equal(1);
  });

  it('--record stores the policy version; --record with --live or --check is refused', async () => {
    await run({ record: true });
    const hash = hashLine();
    expect(await readPolicyVersion(hash)).to.not.equal(undefined);
    out.length = 0;
    await run({ record: true, live: true });
    expect(process.exitCode).to.equal(1);
    await dropChangeLogTables(db, 'sqlite');
    await createChangeLogTables(db, 'sqlite');
    process.exitCode = undefined;
    await run({ record: true, check: true });
    expect(process.exitCode).to.equal(1);
    expect(failed('--check')).to.equal(true);
    expect(await readPolicyVersion(hash)).to.equal(undefined);
  });

  it('refuses to run when the Orm booted before the command imported its records, naming them', async () => {
    // As when a CLI hook or an earlier command resolved the Orm in this process: it knows only the models of its boot.
    await run({ record: true }, new Orm());
    expect(process.exitCode).to.equal(1);
    expect(failed('PolicyVersionRecord: the Orm was resolved before this command imported')).to.equal(true);
    expect(out.some((l) => l.startsWith('wrote '))).to.equal(false);
  });

  it('--live says its hash is not a policy version', async () => {
    await run({ live: true });
    expect(out.find((l) => l.startsWith('policyHash '))).to.contain('effective policy');
  });

  describe('--domain, on the command as spinajs resolves it', () => {
    beforeEach(() => {
      testHost.registerInRoot(AuthorizationModel, testHost.named('ops-model', testHost.instance(new StaticModel({ name: 'ops-model', votes: {} }))));
      testHost.config().set(['authz', 'domains', 'ops', 'models'], ['ops-model']);
    });

    it('compiles a domain authz.domains configures', async () => {
      await execute(await DI.resolve(CompileCommand), { domain: 'ops' });
      expect(out.filter((l) => l.startsWith('FAIL'))).to.deep.equal([]);
      expect(out.find((l) => l.startsWith('opaque '))).to.contain('ops-model');
    });

    it('refuses an unknown domain and lists the live ones', async () => {
      await execute(await DI.resolve(CompileCommand), { domain: 'nope' });
      expect(failed('Authz domain "nope" does not exist (live domains: root, ops)')).to.equal(true);
      expect(existsSync(file())).to.equal(false);
    });

    it('compiles root without it', async () => {
      await execute(await DI.resolve(CompileCommand), {});
      expect(out.find((l) => l.startsWith('opaque '))).to.not.contain('ops-model');
    });
  });

  it('the file feeds authz:export and authz:verify unchanged (a bare PolicyIR)', async () => {
    await run({});
    const ir = JSON.parse(readFileSync(file(), 'utf8')) as Record<string, unknown>;
    expect(Object.keys(ir).sort()).to.deep.equal(['caveats', 'combine', 'opaque', 'permissions', 'principal', 'types', 'version']);
  });

  describe('relations a registered IRFragmentSource declares', () => {
    const relation = (store: string): IRFragment['types'] => ({ shelf: { relations: { parent: { allowed: ['crate'], source: { kind: 'tuples', store } } }, permissions: {} } });
    /** The scope chain of an adapter's refs, as `@spinajs/authz-fs` declares the fs one. */
    class ShelfChain extends IRFragmentSource {
      fragment(): IRFragment {
        return { model: 'adapter:shelf', types: { shelf: { relations: { parent: { allowed: ['$global'], source: { kind: 'ancestor', via: 'shelf' } } }, permissions: {} } } };
      }
    }
    /** A fragment merged after ShelfChain (its model sorts after it): the chain is kept and the other definition reported. */
    class LaterShelves extends IRFragmentSource {
      fragment(): IRFragment {
        return { model: 'adapter:shelves', types: relation('later') };
      }
    }
    /** A model whose IR types the adapter's refs itself: models merge before every source, so its `parent` replaces the chain. */
    class FragmentModel extends StaticModel {
      constructor(
        name: string,
        private readonly types: IRFragment['types'],
      ) {
        super({ name, votes: {} });
      }

      toIR(): IRFragment {
        return { model: this.name, types: this.types };
      }
    }

    beforeEach(() => DI.register(ShelfChain).as(IRFragmentSource));
    afterEach(() => {
      DI.unregister(IRFragmentSource, ShelfChain);
      DI.unregister(IRFragmentSource, LaterShelves);
      DI.uncache(Array.ofType(IRFragmentSource));
    });

    it('refuses a model that redefines one, and writes nothing', async () => {
      testHost.activate(DI.RootContainer, 'root', new FragmentModel('shelves', relation('shelves')));
      await run({});
      expect(process.exitCode).to.equal(1);
      expect(failed('types.shelf.relations.parent')).to.equal(true);
      expect(existsSync(file())).to.equal(false);
    });

    it('refuses a fragment merged after the source that defines one otherwise', async () => {
      DI.register(LaterShelves).as(IRFragmentSource);
      await run({});
      expect(process.exitCode).to.equal(1);
      expect(failed('types.shelf.relations.parent')).to.equal(true);
      expect(existsSync(file())).to.equal(false);
    });

    it('--check refuses it before comparing the file', async () => {
      await run({});
      expect(process.exitCode).to.equal(undefined);
      DI.register(LaterShelves).as(IRFragmentSource);
      DI.uncache(Array.ofType(IRFragmentSource));
      await run({ check: true });
      expect(process.exitCode).to.equal(1);
      expect(failed('types.shelf.relations.parent')).to.equal(true);
      expect(failed('stale')).to.equal(false);
    });

    it('writes the policy when models conflict on a relation no source declares, and reports the conflict', async () => {
      const crate = (store: string): IRFragment['types'] => ({ crate: { relations: { owner: { allowed: ['user'], source: { kind: 'tuples', store } } }, permissions: {} } });
      testHost.activate(DI.RootContainer, 'root', new FragmentModel('crates-a', crate('a')));
      testHost.activate(DI.RootContainer, 'root', new FragmentModel('crates-b', crate('b')));
      await run({});
      expect(process.exitCode).to.equal(undefined);
      expect(out.some((l) => l.startsWith('conflict types.crate.relations.owner'))).to.equal(true);
      expect(existsSync(file())).to.equal(true);
    });
  });
});
