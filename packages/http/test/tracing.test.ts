import 'mocha';
import { expect } from 'chai';
import http from 'node:http';
import { Intl } from '@spinajs/intl';
import type { TestApp } from '@spinajs/testing';
import { SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { activeTraceIds, tracingState } from '@spinajs/tracing';
import type { TraceIds } from '@spinajs/tracing';
import { ID_ONLY_TRACE_FLAGS, useInMemorySpans } from '@spinajs/tracing/testing';
import type { InMemorySpans } from '@spinajs/tracing/testing';
import { LogLevel, createLogMessageObject } from '@spinajs/log';

import { appPort, httpApp, req } from './common.js';
import { BaseController, BasePath, Controllers, Get, HttpServer, Middleware, Ok, Post, RouteMiddleware, SseResponse } from '../src/index.js';

type ReadableSpan = ReturnType<InMemorySpans['spans']>[number];

const INBOUND_TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const INBOUND_SPAN_ID = '00f067aa0ba902b7';
const INBOUND = `00-${INBOUND_TRACE_ID}-${INBOUND_SPAN_ID}-01`;
const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const ITEM_SPAN = 'GET /tracing-t2/x/:id';

interface ItemBody {
  active?: TraceIds;
  log: { traceId?: string; spanId?: string };
}

class Refuse extends RouteMiddleware {
  public isEnabled(): boolean {
    return true;
  }

  public onBefore(): void {
    throw new Error('middleware boom');
  }
}

@BasePath('tracing-t2')
class TracedController extends BaseController {
  @Get('x/:id')
  public item() {
    const entry = createLogMessageObject('', 'inside the action', LogLevel.Info, 'tracing-test', {});
    return new Ok({ active: activeTraceIds(), log: { traceId: entry.Variables.traceId, spanId: entry.Variables.spanId } });
  }

  @Get()
  public boom() {
    throw new Error('boom');
  }

  @Get()
  public async slow() {
    await new Promise((resolve) => setTimeout(resolve, 300));
    return new Ok({});
  }

  @Get('reset/:token')
  public reset() {
    return new Ok({});
  }

  @Post('reset/:token')
  public resetPost() {
    return new Ok({});
  }

  @Get()
  @Middleware(Refuse)
  public refused() {
    return new Ok({});
  }

  @Get()
  public stream() {
    return new SseResponse(async (stream) => {
      stream.send({ event: 'tick', data: {} });
      await new Promise<void>((resolve) => stream.onClose(resolve));
    });
  }
}

const traceparentOf = (res: { header: unknown }): string => (res.header as Record<string, string>).traceparent;

// Everything of a span an exporter sends that the request could have put there.
const exported = (spans: readonly ReadableSpan[]): string =>
  JSON.stringify(spans.map((s) => ({ name: s.name, attributes: s.attributes, events: s.events.map((e) => ({ name: e.name, attributes: e.attributes })), links: s.links.map((l) => l.attributes) })));

const ofTraceOf = (all: readonly ReadableSpan[], server: ReadableSpan) => all.filter((s) => s.spanContext().traceId === server.spanContext().traceId);

describe('HTTP server span', function () {
  this.timeout(15000);

  let app: TestApp;

  before(async () => {
    app = await httpApp({ register: (c) => c.register(TracedController).as(BaseController), resolve: [Intl, Controllers] });
    await (await app.resolve(HttpServer)).start();
  });

  after(() => app.dispose());

  it('is started by TracingBootstrapper when the app boots', () => {
    expect(tracingState().owner).to.eq('spinajs');
  });

  describe('recording', () => {
    let spans: InMemorySpans;

    beforeEach(() => {
      spans = useInMemorySpans();
    });

    afterEach(() => spans.detach());

    it('names the SERVER span after the route template and sets the HTTP attributes', async () => {
      const res = await req().get('tracing-t2/x/42');
      expect(res.status).to.eq(200);

      const server = await spans.waitFor(ITEM_SPAN);
      expect(server.kind).to.eq(SpanKind.SERVER);
      expect(server.attributes).to.include({ 'http.request.method': 'GET', 'http.route': '/tracing-t2/x/:id', 'url.path': '/tracing-t2/x/:id', 'http.response.status_code': 200 });
      expect(server.status.code).to.eq(SpanStatusCode.UNSET);
    });

    describe('a secret in a path segment', () => {
      it('is in no name, attribute or event of the spans of a request a route serves', async () => {
        const token = 'Zq7spanTokenHw3';
        const code = 'Zq7spanQueryKp8';
        // a processor or exporter that reads a span when it starts sees what the request put there before routing
        const started: string[] = [];
        const detach = tracingState().hub!.add({
          onStart: (span) => started.push(JSON.stringify({ name: span.name, attributes: span.attributes })),
          onEnd: () => undefined,
          forceFlush: () => Promise.resolve(),
          shutdown: () => Promise.resolve(),
        });
        try {
          expect((await req().get(`tracing-t2/reset/${token}?code=${code}`)).status).to.eq(200);
        } finally {
          await detach();
        }

        const server = await spans.waitFor('GET /tracing-t2/reset/:token');
        expect(server.attributes).to.include({ 'http.route': '/tracing-t2/reset/:token', 'url.path': '/tracing-t2/reset/:token' });
        const sent = exported(ofTraceOf(spans.spans(), server)) + started.join('');
        expect(started).to.not.be.empty;
        expect(sent).to.not.contain(token);
        expect(sent).to.not.contain(code);
      });

      it('is in no span of a request that failed before its route ran', async () => {
        const token = 'Zq7spanBodyTokenMv5';
        const res = await req().post(`tracing-t2/reset/${token}`).set('Content-Type', 'application/json').send('{"broken":');
        expect(res.status).to.eq(400);

        const server = await spans.waitFor('POST /tracing-t2/reset/:token');
        expect(server.attributes).to.include({ 'http.route': '/tracing-t2/reset/:token', 'url.path': '/tracing-t2/reset/:token', 'http.response.status_code': 400 });
        expect(exported(ofTraceOf(spans.spans(), server))).to.not.contain(token);
      });

      it('is in no span of a request whose path a route serves with another method', async () => {
        const token = 'Zq7spanMethodTokenQe4';
        expect((await req().put(`tracing-t2/reset/${token}`)).status).to.eq(405);

        const server = await spans.waitFor('PUT');
        expect(server.attributes).to.include({ 'url.path': '/tracing-t2/reset/:token', 'http.response.status_code': 405 });
        expect(server.attributes).to.not.have.property('http.route');
        expect(exported(ofTraceOf(spans.spans(), server))).to.not.contain(token);
      });

      it('is in no span of a request no route serves', async () => {
        const token = 'Zq7spanNowhereTokenTc6';
        expect((await req().get(`tracing-t2/nowhere/${token}`)).status).to.eq(404);

        const server = await spans.waitFor('GET');
        expect(server.attributes).to.include({ 'url.path': '<unmatched>' });
        expect(exported(ofTraceOf(spans.spans(), server))).to.not.contain(token);
      });
    });

    it('sets ERROR status on a 500', async () => {
      const res = await req().get('tracing-t2/boom');
      expect(res.status).to.eq(500);

      const server = await spans.waitFor('GET /tracing-t2/boom');
      expect(server.status.code).to.eq(SpanStatusCode.ERROR);
      expect(server.attributes).to.include({ 'http.response.status_code': 500, 'error.type': '500' });
      expect(server.events).to.deep.eq([]);
    });

    it('marks a 500 raised outside the action ERROR without its message', async () => {
      expect((await req().get('tracing-t2/refused')).status).to.eq(500);

      const server = await spans.waitFor('GET /tracing-t2/refused');
      expect(server.status.code).to.eq(SpanStatusCode.ERROR);
      expect(server.events).to.deep.eq([]);
    });

    it('records an uncommon method as _OTHER and names the span HTTP', async () => {
      await new Promise<void>((resolve, reject) => {
        const request = http.request({ host: 'localhost', port: appPort(), path: '/tracing-t2/nowhere', method: 'PURGE' }, (res) => {
          res.resume();
          res.on('end', resolve);
        });
        request.on('error', reject);
        request.end();
      });

      const server = await spans.waitFor('HTTP');
      expect(server.attributes).to.include({ 'http.request.method': '_OTHER', 'http.request.method_original': 'PURGE' });
    });

    it('keeps the method as the name of a request no route matched', async () => {
      expect((await req().get('tracing-t2/nowhere')).status).to.eq(404);

      const server = await spans.waitFor('GET');
      expect(server.attributes).to.include({ 'url.path': '<unmatched>', 'http.response.status_code': 404 });
      expect(server.attributes).to.not.have.property('http.route');
      expect(server.status.code).to.eq(SpanStatusCode.UNSET);
    });

    it('ends the span of a request the client left as aborted', async () => {
      const request = http.request({ host: 'localhost', port: appPort(), path: '/tracing-t2/slow', method: 'GET' });
      request.on('error', () => {});
      request.end();
      setTimeout(() => request.destroy(), 50);

      const server = await spans.waitFor('GET /tracing-t2/slow');
      expect(server.attributes).to.include({ 'error.type': 'aborted' });
      expect(server.attributes).to.not.have.property('http.response.status_code');
      expect(server.status.code).to.eq(SpanStatusCode.ERROR);
    });

    it('keeps the sent status of a streamed reply the client closed and marks it aborted, not ERROR', async () => {
      await new Promise<void>((resolve, reject) => {
        const request = http.request({ host: 'localhost', port: appPort(), path: '/tracing-t2/stream', method: 'GET' }, (res) => {
          res.once('data', () => {
            request.destroy();
            resolve();
          });
        });
        request.on('error', () => {});
        request.on('timeout', reject);
        request.end();
      });

      const server = await spans.waitFor('GET /tracing-t2/stream');
      expect(server.attributes).to.include({ 'http.response.status_code': 200, 'spina.http.aborted': true });
      expect(server.attributes).to.not.have.property('error.type');
      expect(server.status.code).to.eq(SpanStatusCode.UNSET);
    });

    it('continues an inbound traceparent and echoes the server span', async () => {
      const res = await req().get('tracing-t2/x/1').set('traceparent', INBOUND);

      const server = await spans.waitFor(ITEM_SPAN);
      expect(server.spanContext().traceId).to.eq(INBOUND_TRACE_ID);
      expect(server.parentSpanContext?.spanId).to.eq(INBOUND_SPAN_ID);
      expect(traceparentOf(res)).to.eq(`00-${INBOUND_TRACE_ID}-${server.spanContext().spanId}-01`);
    });

    it('puts the ids of the active span on log lines written in the action', async () => {
      const res = await req().get('tracing-t2/x/7');
      const body = res.body as ItemBody;

      const server = await spans.waitFor(ITEM_SPAN);
      expect(body.log.traceId).to.eq(server.spanContext().traceId);
      expect(body.log.spanId).to.eq(body.active?.spanId);
      const ofTrace = spans
        .spans()
        .filter((s) => s.spanContext().traceId === server.spanContext().traceId)
        .map((s) => s.spanContext().spanId);
      expect(ofTrace).to.include(body.active?.spanId);
    });
  });

  describe('id-only mode', () => {
    it('continues the trace, echoes traceparent and correlates log lines without recording', async () => {
      const res = await req().get('tracing-t2/x/9').set('traceparent', INBOUND);
      const body = res.body as ItemBody;

      const [, traceId, spanId, flags] = TRACEPARENT.exec(traceparentOf(res))!;
      expect(traceId).to.eq(INBOUND_TRACE_ID);
      expect(spanId).to.not.eq(INBOUND_SPAN_ID);
      expect(flags).to.eq(ID_ONLY_TRACE_FLAGS);
      expect(body.log.traceId).to.eq(INBOUND_TRACE_ID);
      expect(body.log.spanId).to.eq(body.active?.spanId);
    });
  });
});
