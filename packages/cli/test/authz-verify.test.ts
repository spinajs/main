import 'mocha';
import { expect } from 'chai';
import { resolve } from 'node:path';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { AuthzVerifyCommand } from '../src/cli/AuthzVerify.js';
import { failsRun } from '../src/verify-module.js';
import { Cli, CommanderError } from '../src/index.js';

const fixture = (name: string) => resolve(process.cwd(), 'test/fixtures/authz-verify', name);

class VerifyConf extends FrameworkConfiguration {
  protected onLoad() {
    return {
      logger: {
        targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '${message}' }],
        rules: [{ name: '*', level: 'trace', target: 'Empty' }],
      },
    };
  }
}

describe('spinajs authz:verify', function () {
  this.timeout(60000);

  let lines: string[];
  let cmd: AuthzVerifyCommand;
  const run = (assertions: string, extra: { format?: 'text' | 'json' | 'github'; failOn?: 'warning' | 'error' | 'bounded'; ir?: string; bound?: number } = {}) =>
    cmd.execute({ ir: fixture(extra.ir ?? 'authz.ir.json'), assertions: fixture(assertions), format: extra.format ?? 'text', bound: extra.bound ?? 2, failOn: extra.failOn ?? 'error' });

  beforeEach(async () => {
    DI.clearCache();
    DI.register(VerifyConf).as(Configuration);
    await DI.resolve(Configuration);
    lines = [];
    cmd = await DI.resolve(AuthzVerifyCommand);
    (cmd as unknown as { Print: (l: string) => void }).Print = (l) => lines.push(l);
    process.exitCode = undefined;
  });

  afterEach(() => {
    process.exitCode = undefined;
  });

  it('prints holding assertions and leaves the exit code unset', async () => {
    await run('holds.assertions.js');
    expect(lines).to.deep.equal(['ok   AZV002 implies(folder:update, folder:read)  holds (exact)', 'ok   AZV002 never(public, *:update)              holds (exact)', '0 error(s), 0 warning(s), 2 info']);
    expect(process.exitCode).to.equal(undefined);
  });

  it('prints a violated assertion with its counterexample and sets exit code 1', async () => {
    await run('violated.assertions.js');
    expect(lines[0]).to.equal('fail AZV001 never(public, folder:read)  violated (exact)');
    expect(lines[1]).to.equal('     principal user:u1 with folder:f1#viewer@user:* gets folder:read allow on folder:f1');
    expect(process.exitCode).to.equal(1);
  });

  it('fails a misspelt permission with AZV006 and a misspelt holder with AZV005 instead of printing a proof, under either --fail-on', async () => {
    for (const failOn of ['error', 'warning'] as const) {
      lines = [];
      process.exitCode = undefined;
      await run('typo.assertions.js', { failOn });
      expect(lines).to.deep.equal([
        'ok   AZV002 implies(folder:update, folder:read)  holds (exact)',
        'fail AZV006 never(public, folder:updaet)         folder:updaet names no permission of the policy',
        'fail AZV005 never(folder#viewr, folder:update)   folder#viewr names no role or relation of the policy',
        '2 error(s), 0 warning(s), 1 info',
      ]);
      expect(process.exitCode, `--fail-on ${failOn}`).to.equal(1);
    }
    lines = [];
    await run('typo.assertions.js', { format: 'json' });
    const json = JSON.parse(lines[0]) as { results: Array<{ verdict: { result: string; code?: string } }> };
    expect(json.results[1].verdict).to.include({ result: 'unknown', code: 'AZV006' });
    expect(json.results[2].verdict).to.include({ result: 'unknown', code: 'AZV005' });
  });

  it('fails a holder that is not a string with AZV005, and an unknown permission and holder with AZV006 alone, under either --fail-on', async () => {
    for (const failOn of ['error', 'warning'] as const) {
      lines = [];
      process.exitCode = undefined;
      await run('refused.assertions.js', { failOn });
      expect(lines).to.deep.equal([
        'fail AZV005 never(["folder#viewer"], folder:read)  ["folder#viewer"] names no role or relation of the policy',
        'fail AZV006 never(folder#viewr, folder:raed)       folder:raed names no permission of the policy',
        '2 error(s), 0 warning(s), 0 info',
      ]);
      expect(process.exitCode, `--fail-on ${failOn}`).to.equal(1);
    }
  });

  it('prints one json line', async () => {
    await run('violated.assertions.js', { format: 'json' });
    expect(lines).to.have.length(1);
    expect((JSON.parse(lines[0]) as { summary: { error: number } }).summary.error).to.equal(1);
  });

  it('fails never() of a relation and a role whose only members are public', async () => {
    for (const bound of [2, 3]) {
      for (const failOn of ['error', 'warning'] as const) {
        lines = [];
        process.exitCode = undefined;
        await run('public-members.assertions.js', { ir: 'public-members.ir.json', bound, failOn });
        expect(lines).to.deep.equal([
          'fail AZV001 never(tenant#member, tenant:enter)  violated (exact)',
          '     principal user:u1 with tenant:t1#member@user:* gets tenant:enter allow on tenant:t1',
          'fail AZV001 never(role:member, tenant:enter)    violated (exact)',
          '     principal user:u1 with tenant:t1#member@user:* gets tenant:enter allow on tenant:t1',
          '2 error(s), 0 warning(s), 0 info',
        ]);
        expect(process.exitCode, `-k ${bound} --fail-on ${failOn}`).to.equal(1);
      }
    }
  });

  it('fails never() of a role that shares its relation with a role earlier in sort order', async () => {
    for (const bound of [2, 3]) {
      lines = [];
      process.exitCode = undefined;
      await run('second-role.assertions.js', { ir: 'second-role.ir.json', bound });
      expect(lines).to.deep.equal([
        'fail AZV001 never(role:reader, doc:read)  violated (exact)',
        '     principal user:u1 with doc:d1#viewer@user:u1 gets doc:read allow on doc:d1',
        '1 error(s), 0 warning(s), 0 info',
      ]);
      expect(process.exitCode, `-k ${bound}`).to.equal(1);
    }
  });

  it('fails isolated() whose exception names a relation that holds a public group', async () => {
    for (const bound of [2, 3]) {
      for (const failOn of ['error', 'warning'] as const) {
        lines = [];
        process.exitCode = undefined;
        await run('subject-set-public.assertions.js', { ir: 'subject-set-public.ir.json', bound, failOn });
        expect(lines[0]).to.equal(`fail AZV001 isolated(tenant, except tenant#member)  violated (bounded k=${bound})`);
        expect(lines[1]).to.match(/^ {5}principal user:u1 with tenant:t\d#member@group:g\d#member, group:g\d#member@user:\* gets tenant:enter allow on tenant:t\d$/);
        expect(lines.at(-1)).to.equal('1 error(s), 0 warning(s), 0 info');
        expect(process.exitCode, `-k ${bound} --fail-on ${failOn}`).to.equal(1);
      }
    }
  });

  describe('a holds that only the bounded engine found', () => {
    const fixtures = [
      { ir: 'bounded-closed.ir.json', assertions: 'bounded-holds.assertions.js', control: [], summary: '0 error(s), 2 warning(s), 0 info' },
      { ir: 'bounded-intersect.ir.json', assertions: 'bounded-holds-control.assertions.js', control: ['ok   AZV002 never(public, tenant:enter)             holds (exact)'], summary: '0 error(s), 2 warning(s), 1 info' },
    ];

    it('prints a warning with AZV007 and leaves the default exit code unset', async () => {
      for (const f of fixtures) {
        for (const bound of [2, 3]) {
          lines = [];
          process.exitCode = undefined;
          await run(f.assertions, { ir: f.ir, bound });
          expect(lines, `${f.ir} -k ${bound}`).to.deep.equal([
            `warn AZV007 never(role:other, tenant:enter)         holds only up to k=${bound} (not proven)`,
            `warn AZV007 never(role:other@tenant, tenant:enter)  holds only up to k=${bound} (not proven)`,
            ...f.control,
            f.summary,
          ]);
          expect(process.exitCode, `${f.ir} -k ${bound}`).to.equal(undefined);
        }
      }
    });

    it('fails under --fail-on bounded and --fail-on warning', async () => {
      for (const f of fixtures) {
        for (const bound of [2, 3]) {
          for (const failOn of ['bounded', 'warning'] as const) {
            process.exitCode = undefined;
            await run(f.assertions, { ir: f.ir, bound, failOn });
            expect(process.exitCode, `${f.ir} -k ${bound} --fail-on ${failOn}`).to.equal(1);
          }
        }
      }
    });

    it('carries AZV007 in the json and github output in the shape of every diagnostic', async () => {
      await run('bounded-holds.assertions.js', { ir: 'bounded-closed.ir.json', format: 'json' });
      const json = JSON.parse(lines[0]) as { results: { diagnostics: unknown[] }[]; summary: unknown };
      expect(json.results.map((r) => r.diagnostics)).to.deep.equal([
        [{ code: 'AZV007', severity: 'warning', assertion: 'never(role:other, tenant:enter)', message: 'holds only up to k=2 (not proven)' }],
        [{ code: 'AZV007', severity: 'warning', assertion: 'never(role:other@tenant, tenant:enter)', message: 'holds only up to k=2 (not proven)' }],
      ]);
      expect(json.summary).to.deep.equal({ error: 0, warning: 2, info: 0 });
      lines = [];
      await run('bounded-holds.assertions.js', { ir: 'bounded-closed.ir.json', format: 'github' });
      expect(lines[0]).to.equal('::warning title=AZV007 never(role%3Aother%2C tenant%3Aenter)::holds only up to k=2 (not proven)');
    });
  });

  it('--fail-on bounded fails on an error and on every verdict that is not an exact proof, not on another warning', async () => {
    const cases = [
      { assertions: 'opaque.assertions.js', ir: 'opaque.ir.json', bound: 2, exit: undefined },
      { assertions: 'holds.assertions.js', ir: 'authz.ir.json', bound: 2, exit: undefined },
      { assertions: 'violated.assertions.js', ir: 'authz.ir.json', bound: 2, exit: 1 },
      // isolated() needs k >= 2: not decided (AZV003), which is no proof either.
      { assertions: 'bounded.assertions.js', ir: 'authz.ir.json', bound: 1, exit: 1 },
    ];
    for (const c of cases) {
      lines = [];
      process.exitCode = undefined;
      await run(c.assertions, { ir: c.ir, bound: c.bound, failOn: 'bounded' });
      expect(process.exitCode, `${c.assertions} -k ${c.bound}`).to.equal(c.exit);
    }
    expect(lines).to.deep.equal(['warn AZV003 isolated(folder, except public)  not decided: isolated(folder) needs k >= 2', '0 error(s), 1 warning(s), 0 info']);
    lines = [];
    process.exitCode = undefined;
    await run('opaque.assertions.js', { ir: 'opaque.ir.json', failOn: 'warning' });
    expect(lines).to.deep.equal(['ok   AZV002 never(public, tenant:enter)  holds (exact)', "warn AZV003 never(public, tenant:enter)  depends on opaque: model 'legacy'", '0 error(s), 1 warning(s), 1 info']);
    expect(process.exitCode).to.equal(1);
  });

  it('--fail-on bounded fails on an assertion that had no solver (AZV090)', () => {
    // The command cannot run without z3-solver in this repository, so the rule is fed a hand-built result.
    const noSolver = { verdict: { result: 'unknown', engine: 'bounded' }, diagnostics: [{ code: 'AZV090' }] } as const;
    expect(failsRun('bounded', [noSolver], { error: 0, warning: 1 })).to.equal(true);
    expect(failsRun('error', [noSolver], { error: 0, warning: 1 })).to.equal(false);
  });

  it('refuses a module whose default export is not an assertion set', async () => {
    let error: unknown;
    try {
      await run('not-a-set.js');
    } catch (e) {
      error = e;
    }
    expect((error as Error).message).to.match(/must export defineAssertions/);
  });
});

class VerifyCliConf extends VerifyConf {
  public async resolve(): Promise<void> {
    await super.resolve();
    // Only this source folder: the merged dirs also list the built copy of this command.
    this.set(['system', 'dirs', 'cli'], [resolve(process.cwd(), 'src/cli')]);
  }
}

describe('spinajs authz:verify -k', function () {
  this.timeout(60000);

  let lines: string[];
  let cmd: AuthzVerifyCommand;
  const spinajs = async (...args: string[]) => {
    DI.register(() => ['node', 'spinajs', 'authz:verify', '--ir', fixture('authz.ir.json'), '-a', fixture('bounded.assertions.js'), ...args]).as('__cli_argv_provider__');
    await DI.resolve(Cli);
  };

  beforeEach(async () => {
    DI.clearCache();
    DI.register(VerifyCliConf).as(Configuration);
    await DI.resolve(Configuration);
    lines = [];
    cmd = await DI.resolve(AuthzVerifyCommand);
    (cmd as unknown as { Print: (l: string) => void }).Print = (l) => lines.push(l);
    process.exitCode = undefined;
  });

  afterEach(() => {
    process.exitCode = undefined;
  });

  /** Replaces the verifier run: a large bound must be shown to reach it without paying for it. */
  const recordBounds = () => {
    const bounds: number[] = [];
    cmd.execute = (options) => {
      bounds.push(options.bound);
      return Promise.resolve();
    };
    return bounds;
  };

  for (const k of ['0', '-1', '1.5', 'abc', '', '65', '5000000', '4294967296']) {
    it(`refuses -k '${k}' as a usage error before verifying anything`, async () => {
      const bounds = recordBounds();
      let error: unknown;
      try {
        await spinajs('-k', k);
      } catch (e) {
        error = e;
      }
      expect(String(error)).to.equal(`CommanderError: error: option '-k, --bound <k>' argument '${k}' is invalid. The bound must be a whole number from 1 to 64.`);
      expect(error).to.be.instanceOf(CommanderError).and.include({ code: 'commander.invalidArgument', exitCode: 1 });
      expect(bounds).to.deep.equal([]);
      expect(lines).to.deep.equal([]);
      expect(process.exitCode).to.equal(undefined);
    });
  }

  it('searches one object per type with -k 1', async () => {
    await spinajs('-k', '1');
    expect(lines).to.deep.equal(['warn AZV003 isolated(folder, except public)  not decided: isolated(folder) needs k >= 2', '0 error(s), 1 warning(s), 0 info']);
    expect(process.exitCode).to.equal(undefined);
  });

  it('searches two objects per type with -k 2', async () => {
    await spinajs('-k', '2');
    expect(lines).to.deep.equal(['warn AZV007 isolated(folder, except public)  holds only up to k=2 (not proven)', '0 error(s), 1 warning(s), 0 info']);
  });

  it('accepts -k 64, the largest bound', async () => {
    const bounds = recordBounds();
    await spinajs('-k', '64');
    expect(bounds).to.deep.equal([64]);
  });

  it('searches three objects per type without -k', async () => {
    await spinajs();
    expect(lines).to.deep.equal(['warn AZV007 isolated(folder, except public)  holds only up to k=3 (not proven)', '0 error(s), 1 warning(s), 0 info']);
    expect(process.exitCode).to.equal(undefined);
  });
});
