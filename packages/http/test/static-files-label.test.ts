import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { Intl } from '@spinajs/intl';
import { Log, MemoryTarget, Perf, PerfSink } from '@spinajs/log';
import type { IPerfRollup } from '@spinajs/log';
import type { TestApp } from '@spinajs/testing';
import { useInMemorySpans } from '@spinajs/tracing/testing';
import type { InMemorySpans } from '@spinajs/tracing/testing';

import { httpApp, req } from './common.js';
import { Controllers, HttpServer } from '../src/index.js';

const MEMORY = 'StaticFilesLabelMemory';

class RecordingSink extends PerfSink {
  public rollups: IPerfRollup[] = [];

  public collect(): void {}

  public onScopeEnd(rollup: IPerfRollup): void {
    this.rollups.push(rollup);
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function accessPaths(): unknown[] {
  return ((DI.get(MemoryTarget) as MemoryTarget | undefined)?.getRecords() ?? []).filter((r) => r.Variables.logger === 'http.access').map((r) => r.Variables.path);
}

function logText(): string {
  return JSON.stringify((DI.get(MemoryTarget) as MemoryTarget | undefined)?.getRecords() ?? []);
}

describe('http: the label of a request a static mount answers', function () {
  this.timeout(30000);

  let app: TestApp;
  let sink: RecordingSink;
  let spans: InMemorySpans;

  // The access line, the rollup and the span end on `finish`, which can come after the client read the reply.
  async function labelsOf(path: string): Promise<{ status: number; access: unknown; perf: unknown; span: unknown; text: string }> {
    (DI.get(MemoryTarget) as MemoryTarget | undefined)?.clear();
    sink.rollups = [];
    spans.reset();
    const res = await req().get(path);
    for (let i = 0; i < 100 && (accessPaths().length === 0 || sink.rollups.length === 0 || spans.spans().length === 0); i++) await sleep(20);
    const server = spans.spans().find((s) => s.attributes['http.request.method'] === 'GET');
    return {
      status: res.status,
      access: accessPaths()[0],
      perf: sink.rollups[0]?.labels?.route,
      span: server?.attributes['url.path'],
      text: logText() + JSON.stringify(sink.rollups) + JSON.stringify(spans.spans().map((s) => ({ name: s.name, attributes: s.attributes }))),
    };
  }

  before(async () => {
    app = await httpApp({ resolve: [Intl, Controllers] });
    await (await app.resolve(HttpServer)).start();
    // `http.access` is created on the first request: a request first, then the memory target on every logger.
    await req().get('static/style.css');
    for (const logger of Log.Loggers.values()) {
      logger.addTarget({ name: MEMORY, type: 'MemoryTarget', limit: 100000 } as never);
    }
    DI.register(RecordingSink).as(PerfSink);
    sink = DI.resolve(Array.ofType(PerfSink)).find((s) => s instanceof RecordingSink) as RecordingSink;
    Perf.refreshSinks();
    spans = useInMemorySpans();
  });

  after(async () => {
    await spans.detach();
    Perf.refreshSinks();
    for (const logger of Log.Loggers.values()) {
      await logger.removeTarget(MEMORY);
    }
    await app.dispose();
  });

  it('is the mount pattern, never the file name', async () => {
    const got = await labelsOf('public/index.html');

    expect(got.status).to.eq(200);
    expect(got).to.include({ access: '/public/*', perf: '/public/*', span: '/public/*' });
    expect(got.text).to.not.contain('index.html');
  });

  it('is one label per mount', async () => {
    const got = await labelsOf('static/style.css');

    expect(got.status).to.eq(200);
    expect(got).to.include({ access: '/static/*', perf: '/static/*', span: '/static/*' });
    expect(got.text).to.not.contain('style.css');
  });

  it('keeps the query values redacted', async () => {
    const got = await labelsOf('public/index.html?v=Zq7staticQueryNm4');

    expect(got.access).to.eq('/public/*?v=[redacted]');
    expect(got.text).to.not.contain('Zq7staticQueryNm4');
  });

  it('is <unmatched> for a file that is not under the mount, which falls through to a 404', async () => {
    const got = await labelsOf('public/Zq7staticMissingHx2.html');

    expect(got.status).to.eq(404);
    expect(got).to.include({ access: '<unmatched>', perf: '<unmatched>', span: '<unmatched>' });
    expect(got.text).to.not.contain('Zq7staticMissingHx2');
  });

  for (const [name, path] of [
    ['climbing segments', 'public/%2e%2e/%2e%2e/Zq7staticClimbRt5'],
    ['an encoded slash', 'public/Zq7staticSlashWb8%2Findex.html'],
  ]) {
    it(`never carries ${name} of the request`, async () => {
      const got = await labelsOf(path);

      // serve-static finds no file there, so the request falls through to routing, as it did before
      expect(got.status).to.eq(404);
      expect(got).to.include({ access: '<unmatched>', perf: '<unmatched>', span: '<unmatched>' });
      expect(got.text).to.not.match(/Zq7static|%2e|%2F/i);
    });
  }
});
