import 'mocha';
import { expect } from 'chai';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';

import { reportUsage, runUsage, USAGE_NOTICE, type UsageDeps, type UsageOptions } from '../src/report.js';
import { UsageStore } from '../src/store.js';

describe('usage report', () => {
  let tmp: string;

  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'spinajs-usage-report-'));
    const orm = join(tmp, 'app', 'node_modules', '@spinajs', 'orm');
    await mkdir(orm, { recursive: true });
    await writeFile(join(orm, 'package.json'), JSON.stringify({ version: '4.0.3' }));
    await writeFile(join(tmp, 'app', 'package.json'), JSON.stringify({ name: 'fixture-app' }));
  });
  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  function options(patch: Partial<UsageOptions> = {}): UsageOptions {
    return { cwd: join(tmp, 'app'), enabled: true, environment: 'dev', env: {}, ...patch };
  }

  function harness(patch: Partial<UsageDeps> = {}) {
    const sent: Array<{ url: string; body: string }> = [];
    const lines: string[] = [];
    let clock = new Date('2026-12-03T10:00:00.000Z');
    const store = new UsageStore(join(tmp, 'state'));
    const deps: UsageDeps = {
      store,
      git: () => Promise.resolve('git@github.com:acme/shop.git'),
      transport: (url, body) => {
        sent.push({ url, body });
        return Promise.resolve(true);
      },
      stderr: (line) => lines.push(line),
      now: () => clock,
      testRunner: false,
      projectKey: 'phc_test',
      packagesRoot: tmp,
      ...patch,
    };
    return { deps, sent, lines, store, advanceHours: (h: number) => (clock = new Date(clock.getTime() + h * 3_600_000)) };
  }

  it('prints the notice once and sends one event on the first run', async () => {
    const h = harness();
    expect(await runUsage(options(), h.deps)).to.equal('sent');
    expect(h.lines).to.deep.equal([USAGE_NOTICE]);
    expect(h.sent).to.have.length(1);
    expect(h.sent[0].url).to.equal('https://eu.i.posthog.com/i/v0/e/');
    const body = JSON.parse(h.sent[0].body) as { event: string; api_key: string; properties: { packages: Record<string, string>; machineId: string } };
    expect(body.event).to.equal('spinajs_app_start');
    expect(body.api_key).to.equal('phc_test');
    expect(body.properties.packages).to.deep.equal({ '@spinajs/orm': '4.0.3' });
    const state = await h.store.read();
    expect(state?.noticeShown).to.equal(true);
    expect(state?.machineId).to.equal(body.properties.machineId);
    expect(Object.keys(state?.lastSent ?? {})).to.have.length(1);
  });

  it('sends at most once per 24 hours per project', async () => {
    const h = harness();
    await runUsage(options(), h.deps);
    h.advanceHours(23);
    expect(await runUsage(options(), h.deps)).to.equal('skipped');
    h.advanceHours(2);
    expect(await runUsage(options(), h.deps)).to.equal('sent');
    expect(h.sent).to.have.length(2);
    expect(h.lines).to.deep.equal([USAGE_NOTICE]);
  });

  it('sends neither a path nor the host name', async () => {
    const h = harness();
    await runUsage(options(), h.deps);
    const body = h.sent[0].body;
    expect(body).not.to.include(tmp);
    expect(body).not.to.include(JSON.stringify(tmp).slice(1, -1));
    expect(body).not.to.include(hostname());
    const pathSalt = (await h.store.read())?.pathSalt;
    expect(pathSalt).to.be.a('string').and.not.equal('');
    expect(body).not.to.include(String(pathSalt));
  });

  it('does nothing at all when disabled', async () => {
    const h = harness();
    expect(await runUsage(options({ env: { DO_NOT_TRACK: '1' } }), h.deps)).to.equal('skipped');
    expect(h.lines).to.deep.equal([]);
    expect(h.sent).to.deep.equal([]);
    expect(existsSync(h.store.file)).to.equal(false);
  });

  it('honours the machine-wide store flag', async () => {
    const h = harness();
    await h.store.write({ disabled: true });
    expect(await runUsage(options(), h.deps)).to.equal('skipped');
    expect(h.sent).to.deep.equal([]);
  });

  it('prints the notice but skips the ping when the store cannot be written', async () => {
    await writeFile(join(tmp, 'blocker'), 'a file, not a directory');
    const h = harness({ store: new UsageStore(join(tmp, 'blocker', 'state')) });
    expect(await runUsage(options(), h.deps)).to.equal('skipped');
    expect(h.lines).to.deep.equal([USAGE_NOTICE]);
    expect(h.sent).to.deep.equal([]);
  });

  it('prints the payload instead of sending it in debug mode', async () => {
    const h = harness();
    expect(await runUsage(options({ env: { SPINAJS_USAGE_DEBUG: '1' } }), h.deps)).to.equal('printed');
    expect(h.sent).to.deep.equal([]);
    expect(h.lines[1]).to.include('"event":"spinajs_app_start"');
    expect((await h.store.read())?.lastSent).to.equal(undefined);
  });

  it('prints the notice in debug mode without recording it, so the first send shows it', async () => {
    const h = harness();
    expect(await runUsage(options({ env: { SPINAJS_USAGE_DEBUG: '1' } }), h.deps)).to.equal('printed');
    expect(h.lines[0]).to.equal(USAGE_NOTICE);
    const printed = JSON.parse(h.lines[1]) as { properties: { machineId: string } };
    expect((await h.store.read())?.noticeShown).to.equal(undefined);

    h.lines.length = 0;
    expect(await runUsage(options(), h.deps)).to.equal('sent');
    expect(h.lines).to.deep.equal([USAGE_NOTICE]);
    expect((await h.store.read())?.noticeShown).to.equal(true);
    const sent = JSON.parse(h.sent[0].body) as { properties: { machineId: string } };
    expect(sent.properties.machineId).to.equal(printed.properties.machineId);
  });

  it('prints the notice on every debug run until a run that sends has shown it', async () => {
    const h = harness();
    await runUsage(options({ env: { SPINAJS_USAGE_DEBUG: '1' } }), h.deps);
    await runUsage(options({ env: { SPINAJS_USAGE_DEBUG: '1' } }), h.deps);
    expect(h.lines.filter((line) => line === USAGE_NOTICE)).to.have.length(2);
  });

  it('shows the notice on the first send after a debug run made while the key was empty', async () => {
    const h = harness({ projectKey: '' });
    expect(await runUsage(options({ env: { SPINAJS_USAGE_DEBUG: '1' } }), h.deps)).to.equal('printed');
    h.lines.length = 0;
    expect(await runUsage(options(), { ...h.deps, projectKey: 'phc_test' })).to.equal('sent');
    expect(h.lines).to.deep.equal([USAGE_NOTICE]);
  });

  it('stays silent while the PostHog key is empty', async () => {
    let gitCalls = 0;
    const h = harness({
      projectKey: '',
      git: () => {
        gitCalls++;
        return Promise.resolve('git@github.com:acme/shop.git');
      },
    });
    expect(await runUsage(options(), h.deps)).to.equal('skipped');
    expect(h.sent).to.deep.equal([]);
    expect(h.lines).to.deep.equal([]);
    expect(existsSync(h.store.file)).to.equal(false);
    expect(gitCalls).to.equal(0);
  });

  function pathId(salt: string, cwd: string): string {
    return createHash('sha256').update(`spinajs:path:${salt}:${cwd}`).digest('hex');
  }

  async function namelessProject(): Promise<string> {
    const cwd = join(tmp, 'app');
    await writeFile(join(cwd, 'package.json'), '{}');
    return cwd;
  }

  it('salts the path fallback with the stored path salt, not the machine id', async () => {
    const h = harness({ git: () => Promise.resolve(undefined) });
    const cwd = await namelessProject();
    await h.store.write({ machineId: 'machine-a', pathSalt: 'salt-a', noticeShown: true });
    expect(await runUsage(options({ env: { SPINAJS_USAGE_DEBUG: '1' } }), h.deps)).to.equal('printed');
    const project = (JSON.parse(h.lines[0]) as { distinct_id: string }).distinct_id;
    expect(project).to.equal(pathId('salt-a', cwd));
  });

  it('persists a new path salt on the first debug run, without the notice', async () => {
    const h = harness({ git: () => Promise.resolve(undefined) });
    const cwd = await namelessProject();
    expect(await runUsage(options({ env: { SPINAJS_USAGE_DEBUG: '1' } }), h.deps)).to.equal('printed');
    const state = await h.store.read();
    expect(state?.lastSent).to.equal(undefined);
    expect(state?.noticeShown).to.equal(undefined);
    expect(state?.pathSalt).to.be.a('string').and.not.equal('');
    expect(state?.pathSalt).not.to.equal(state?.machineId);
    const project = (JSON.parse(h.lines[1]) as { distinct_id: string }).distinct_id;
    expect(project).to.equal(pathId(String(state?.pathSalt), cwd));
  });

  it('persists a new path salt with the send when the notice was already shown', async () => {
    const h = harness({ git: () => Promise.resolve(undefined) });
    const cwd = await namelessProject();
    await h.store.write({ machineId: 'machine-a', noticeShown: true });
    expect(await runUsage(options(), h.deps)).to.equal('sent');
    const state = await h.store.read();
    expect(state?.pathSalt).to.be.a('string').and.not.equal('');
    expect(Object.keys(state?.lastSent ?? {})).to.deep.equal([pathId(String(state?.pathSalt), cwd)]);
  });

  it('prints the notice and the event in debug mode while the PostHog key is empty', async () => {
    const h = harness({ projectKey: '' });
    expect(await runUsage(options({ env: { SPINAJS_USAGE_DEBUG: '1' } }), h.deps)).to.equal('printed');
    expect(h.lines).to.have.length(2);
    expect(h.lines[0]).to.equal(USAGE_NOTICE);
    expect((JSON.parse(h.lines[1]) as { event: string }).event).to.equal('spinajs_app_start');
    expect(h.sent).to.deep.equal([]);
  });

  it('leaves an unparseable store untouched and sends nothing', async () => {
    const h = harness();
    const content = '{"disabled": true,}';
    await mkdir(join(tmp, 'state'), { recursive: true });
    await writeFile(h.store.file, content);
    expect(await runUsage(options(), h.deps)).to.equal('skipped');
    expect(h.sent).to.deep.equal([]);
    expect(h.lines).to.deep.equal([]);
    expect(await readFile(h.store.file, 'utf8')).to.equal(content);
  });

  it('honours a lenient store flag', async () => {
    for (const disabled of ['true', 1]) {
      const h = harness();
      await mkdir(join(tmp, 'state'), { recursive: true });
      await writeFile(h.store.file, JSON.stringify({ disabled }));
      expect(await runUsage(options(), h.deps)).to.equal('skipped');
      expect(h.sent).to.deep.equal([]);
    }
  });

  it('treats a last send in the future as stale', async () => {
    const h = harness();
    await h.store.write({ noticeShown: true });
    await runUsage(options({ env: { SPINAJS_USAGE_DEBUG: '1' } }), h.deps);
    const project = (JSON.parse(h.lines[0]) as { distinct_id: string }).distinct_id;
    await h.store.write({ noticeShown: true, lastSent: { [project]: '2026-12-03T11:00:00.000Z' } });
    expect(await runUsage(options(), h.deps)).to.equal('sent');
    expect((await h.store.read())?.lastSent).to.deep.equal({ [project]: '2026-12-03T10:00:00.000Z' });
  });

  it('replaces a machine id that is not a string', async () => {
    const h = harness();
    await mkdir(join(tmp, 'state'), { recursive: true });
    await writeFile(h.store.file, JSON.stringify({ machineId: 12345, noticeShown: true }));
    expect(await runUsage(options(), h.deps)).to.equal('sent');
    const body = JSON.parse(h.sent[0].body) as { properties: { machineId: unknown } };
    expect(body.properties.machineId).to.be.a('string');
  });

  it('prints the event in debug mode even when the throttle would skip', async () => {
    const h = harness();
    expect(await runUsage(options(), h.deps)).to.equal('sent');
    h.advanceHours(1);
    expect(await runUsage(options({ env: { SPINAJS_USAGE_DEBUG: '1' } }), h.deps)).to.equal('printed');
    expect(h.lines[1]).to.include('"event":"spinajs_app_start"');
  });

  it('records the send before the request, so a failed request is not retried at once', async () => {
    const h = harness({ transport: () => Promise.resolve(false) });
    expect(await runUsage(options(), h.deps)).to.equal('failed');
    expect(await runUsage(options(), h.deps)).to.equal('skipped');
  });

  it('swallows failures and runs once per process', async () => {
    const rejections: unknown[] = [];
    const onRejection = (e: unknown) => rejections.push(e);
    process.on('unhandledRejection', onRejection);
    try {
      const failing = harness({ git: () => Promise.reject(new Error('git exploded')) });
      expect(reportUsage(options(), failing.deps)).to.equal(undefined);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const second = harness();
      reportUsage(options(), second.deps);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(second.sent).to.deep.equal([]);
      expect(rejections).to.deep.equal([]);
    } finally {
      process.off('unhandledRejection', onRejection);
    }
  });
});
