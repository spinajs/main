import 'mocha';
import { expect } from 'chai';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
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
    expect(state.noticeShown).to.equal(true);
    expect(state.machineId).to.equal(body.properties.machineId);
    expect(Object.keys(state.lastSent ?? {})).to.have.length(1);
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
    expect((await h.store.read()).lastSent).to.equal(undefined);
  });

  it('skips the ping while the PostHog key is empty', async () => {
    const h = harness({ projectKey: '' });
    expect(await runUsage(options(), h.deps)).to.equal('skipped');
    expect(h.sent).to.deep.equal([]);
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
