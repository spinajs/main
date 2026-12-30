import 'mocha';
import { createServer } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import { inspect } from 'node:util';
import { expect } from 'chai';
import { DEFAULT_TRACING_OPTIONS, ensureTracing, tracingState } from '@spinajs/tracing';
import { resetTracing } from '@spinajs/tracing/testing';

import { OtelTracing } from '../src/tracing.js';
import { setEndpointVariables, setField } from './support.js';

const SECRET = 'planted-secret';
const TOKEN = 'planted-token';

const plantedEndpoint = (port: number): string => `http://user:${SECRET}@127.0.0.1:${port}/v1/traces?token=${TOKEN}`;

interface Collector {
  server: Server;
  port: number;
  /** The status of the next answers. */
  status: number;
  requests: Array<Pick<IncomingMessage, 'method' | 'url' | 'headers'>>;
}

/** `statusMessage` gets the collector's own port, so a status text can quote the endpoint it was sent to. */
async function collector(status: number, statusMessage?: (port: number) => string): Promise<Collector> {
  const server = createServer((req, res) => {
    target.requests.push({ method: req.method, url: req.url, headers: req.headers });
    req.resume();
    const headers = { 'content-type': 'application/json' };
    req.on('end', () => (statusMessage ? res.writeHead(target.status, statusMessage(target.port), headers) : res.writeHead(target.status, headers)).end('{}'));
  });
  const target: Collector = { server, port: 0, status, requests: [] };
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the collector is not listening on a TCP port');
  target.port = address.port;
  return target;
}

async function closedPort(): Promise<number> {
  const { server, port } = await collector(200);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function stop(target: Collector): Promise<void> {
  target.server.closeAllConnections();
  await new Promise<void>((resolve) => target.server.close(() => resolve()));
}

interface Started {
  tracing: OtelTracing;
  /** Every log call, every level, with its fields and message template. */
  calls: unknown[][];
  /** Everything a log sink could print: the calls with their error objects expanded (message, stack, cause, own fields). */
  text: () => string;
}

function startTracing(endpoint: string | undefined): Started {
  const tracing = new OtelTracing();
  const calls: unknown[][] = [];
  const record =
    (level: string) =>
    (...args: unknown[]): void =>
      void calls.push([level, ...args]);
  setField(tracing, 'enabled', true);
  setField(tracing, 'endpoint', endpoint);
  setField(tracing, 'log', { info: record('info'), warn: record('warn'), error: record('error') });
  setField(tracing, 'cfg', { get: (_path: string, fallback?: unknown) => fallback });
  setField(tracing, 'tracing', { ensure: tracingState });
  tracing.start();
  return { tracing, calls, text: () => inspect(calls, { depth: 20, showHidden: true, breakLength: Infinity }) };
}

/** The error a flush rejects with, as the application that awaits it would see it. */
async function flushError(tracing: OtelTracing): Promise<unknown> {
  try {
    await tracing.flush();
    return undefined;
  } catch (err) {
    return err;
  }
}

function expectNoCredential(text: string): void {
  expect(text).to.not.contain(SECRET);
  expect(text).to.not.contain(TOKEN);
}

describe('OtelTracing endpoint in logs', () => {
  beforeEach(() => {
    ensureTracing({ ...DEFAULT_TRACING_OPTIONS, serviceName: 'test-service' });
  });

  afterEach(() => resetTracing());

  it('logs the started line without userinfo and query, and exports to the configured collector', async () => {
    const target = await collector(200);
    const { tracing, calls, text } = startTracing(plantedEndpoint(target.port));
    try {
      expect(tracing.active).to.eq(true);
      await tracing.withSpan('unit.op', {}, async () => 'ok');
      expect(await flushError(tracing)).to.eq(undefined);
      expect(target.requests.map(({ method, url }) => [method, url])).to.deep.eq([['POST', '/v1/traces']]);
      expectNoCredential(text());
      expect(calls).to.deep.eq([['info', { endpoint: `http://127.0.0.1:${target.port}/v1/traces` }, 'otel export started (endpoint=${endpoint})']]);
    } finally {
      await tracing.dispose();
      await stop(target);
    }
  });

  it('keeps the credential out of the log and of the error when the collector answers 401', async () => {
    const target = await collector(401);
    const { tracing, text } = startTracing(plantedEndpoint(target.port));
    try {
      await tracing.withSpan('unit.op', {}, async () => 'ok');
      const flushed = await flushError(tracing);
      expect(flushed).to.be.instanceOf(Error);
      expectNoCredential(inspect(flushed, { depth: 20, showHidden: true }));
      // A span still queued at dispose fails its export there, and that error goes to the log.
      await tracing.withSpan('unit.last', {}, async () => 'ok');
      await tracing.dispose();
      expect(target.requests.map(({ url }) => url)).to.deep.eq(['/v1/traces', '/v1/traces']);
      expect(text()).to.contain('the spans still buffered at shutdown were not exported');
      expectNoCredential(text());
    } finally {
      await tracing.dispose();
      await stop(target);
    }
  });

  it('keeps the credential out of the log and of the error when the collector port is closed', async () => {
    const { tracing, text } = startTracing(plantedEndpoint(await closedPort()));
    try {
      await tracing.withSpan('unit.op', {}, async () => 'ok');
      const flushed = await flushError(tracing);
      expect(flushed).to.be.instanceOf(Error);
      expectNoCredential(inspect(flushed, { depth: 20, showHidden: true }));
      await tracing.withSpan('unit.last', {}, async () => 'ok');
      await tracing.dispose();
      expect(text()).to.contain('the spans still buffered at shutdown were not exported');
      expectNoCredential(text());
    } finally {
      await tracing.dispose();
    }
  });

  it('logs why the spans buffered at shutdown were not exported as loggableReason does: userinfo it quotes is masked', async () => {
    const cases: Array<[(port: number) => string, (port: number) => string]> = [
      [(port) => `refused ${plantedEndpoint(port)} via http://proxy-user:proxy-secret@127.0.0.1:9/`, (port) => `refused http://127.0.0.1:${port}/v1/traces via http://***@127.0.0.1:9/`],
      [() => 'refused by the collector at 127.0.0.1:9/v1/traces', () => 'refused by the collector at 127.0.0.1:9/v1/traces'],
    ];
    for (const [quoted, kept] of cases) {
      const target = await collector(400, quoted);
      const { tracing, calls, text } = startTracing(plantedEndpoint(target.port));
      try {
        await tracing.withSpan('unit.last', {}, async () => 'ok');
        await tracing.dispose();
        const atShutdown = calls.filter(([level, , template]) => level === 'warn' && String(template).includes('still buffered at shutdown'));
        expect(atShutdown).to.have.length(1);
        expect(atShutdown[0][1]).to.have.all.keys('reason');
        expect(atShutdown[0][1]).to.have.property('reason').that.is.a('string').and.contains(kept(target.port));
        expect(atShutdown[0][2]).to.eq('otel export: the spans still buffered at shutdown were not exported (${reason})');
        expectNoCredential(text());
        expect(text()).to.not.contain('proxy-secret');
      } finally {
        await tracing.dispose();
        await stop(target);
      }
    }
  });

  it('logs the first failed export of an outage once, and again after an export succeeded', async () => {
    const target = await collector(400, (port) => `refused ${plantedEndpoint(port)}`);
    const { tracing, calls, text } = startTracing(plantedEndpoint(target.port));
    const exportOne = async (status: number): Promise<number> => {
      target.status = status;
      await tracing.withSpan('unit.op', {}, async () => 'ok');
      await flushError(tracing);
      return calls.filter(([level]) => level === 'warn').length;
    };
    try {
      expect([await exportOne(400), await exportOne(400), await exportOne(200), await exportOne(400), await exportOne(400)]).to.deep.eq([1, 1, 1, 2, 2]);
      const endpoint = `http://127.0.0.1:${target.port}/v1/traces`;
      expect(calls[1]).to.deep.eq(['warn', { endpoint, reason: `OTLPExporterError: refused ${endpoint}` }, 'otel export to ${endpoint} failed (${reason}); further failures are not logged until an export succeeds']);
      expectNoCredential(text());
    } finally {
      await tracing.dispose();
      await stop(target);
    }
  });

  it('keeps the credential out of the error line when no exporter can be built for the endpoint', async () => {
    // Port 99999 does not parse, and the exporter's error message repeats the URL it refused.
    const { tracing, calls, text } = startTracing(plantedEndpoint(99999));
    expect(tracing.active).to.eq(false);
    expectNoCredential(text());
    expect(calls).to.deep.eq([['error', { endpoint: '<not a URL>', reason: "Error: Configuration: Could not parse user-provided export URL: '<not a URL>'" }, 'otel export not started: no OTLP exporter for ${endpoint} (${reason})']]);
    await tracing.dispose();
  });

  it('names the reason, without the endpoint, when the headers variable does not decode', async () => {
    const saved = process.env.OTEL_EXPORTER_OTLP_TRACES_HEADERS;
    process.env.OTEL_EXPORTER_OTLP_TRACES_HEADERS = `authorization=Bearer ${TOKEN}%ZZ`;
    try {
      const { tracing, calls, text } = startTracing(plantedEndpoint(4318));
      expect(tracing.active).to.eq(false);
      expectNoCredential(text());
      expect(calls).to.deep.eq([['error', { endpoint: 'http://127.0.0.1:4318/v1/traces', reason: 'URIError: URI malformed' }, 'otel export not started: no OTLP exporter for ${endpoint} (${reason})']]);
      await tracing.dispose();
    } finally {
      if (saved === undefined) delete process.env.OTEL_EXPORTER_OTLP_TRACES_HEADERS;
      else process.env.OTEL_EXPORTER_OTLP_TRACES_HEADERS = saved;
    }
  });
});

describe('OtelTracing without otel.endpoint', () => {
  let restore: () => void;

  beforeEach(() => {
    restore = setEndpointVariables({});
    ensureTracing({ ...DEFAULT_TRACING_OPTIONS, serviceName: 'test-service' });
  });

  afterEach(async () => {
    restore();
    await resetTracing();
  });

  it('exports to the collector of OTEL_EXPORTER_OTLP_ENDPOINT, and logs it without its credentials', async () => {
    const target = await collector(200);
    setEndpointVariables({ OTEL_EXPORTER_OTLP_ENDPOINT: `http://user:${SECRET}@127.0.0.1:${target.port}` });
    const { tracing, calls, text } = startTracing(undefined);
    try {
      await tracing.withSpan('unit.op', {}, async () => 'ok');
      expect(await flushError(tracing)).to.eq(undefined);
      expect(target.requests.map(({ method, url }) => [method, url])).to.deep.eq([['POST', '/v1/traces']]);
      expect(calls).to.deep.eq([['info', { endpoint: `http://127.0.0.1:${target.port}/` }, 'otel export started (endpoint=${endpoint})']]);
      expectNoCredential(text());
    } finally {
      await tracing.dispose();
      await stop(target);
    }
  });

  it('takes OTEL_EXPORTER_OTLP_TRACES_ENDPOINT before OTEL_EXPORTER_OTLP_ENDPOINT, and otel.endpoint before both', async () => {
    const target = await collector(200);
    const other = 'http://127.0.0.1:9';
    const url = `http://127.0.0.1:${target.port}/v1/traces`;
    try {
      for (const [traces, configured] of [
        [url, undefined],
        [other, url],
      ]) {
        setEndpointVariables({ OTEL_EXPORTER_OTLP_ENDPOINT: other, OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: traces ?? other });
        const { tracing, calls } = startTracing(configured);
        await tracing.withSpan('unit.op', {}, async () => 'ok');
        expect(await flushError(tracing)).to.eq(undefined);
        expect(calls[0][1]).to.deep.eq({ endpoint: url });
        await tracing.dispose();
      }
      expect(target.requests).to.have.length(2);
    } finally {
      await stop(target);
    }
  });

  it('keeps the credential of the variable out of the log when the collector quotes it', async () => {
    const target = await collector(400, () => `refused token ${TOKEN}`);
    setEndpointVariables({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: plantedEndpoint(target.port) });
    const { tracing, text } = startTracing(undefined);
    try {
      await tracing.withSpan('unit.last', {}, async () => 'ok');
      await tracing.dispose();
      expect(text()).to.contain('the spans still buffered at shutdown were not exported');
      expectNoCredential(text());
    } finally {
      await tracing.dispose();
      await stop(target);
    }
  });

  it('names localhost when no variable is set either', async () => {
    // No span is started, so nothing is sent.
    const { tracing, calls } = startTracing(undefined);
    expect(calls).to.deep.eq([['info', { endpoint: 'http://localhost:4318/' }, 'otel export started (endpoint=${endpoint})']]);
    await tracing.dispose();
  });
});
