import 'mocha';
import { expect } from 'chai';
import { trace } from '@opentelemetry/api';
import type { ProxyTracerProvider } from '@opentelemetry/api';
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { configurationViolations, createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { DEFAULT_TRACING_OPTIONS, TRACING_CONFIGURATION_SCHEMA, Tracing, ensureTracing, tracer, tracingState } from '../src/index.js';
import type { SpanProcessorHub } from '../src/index.js';
import { resetTracing, useInMemorySpans } from '../src/testing.js';

const delegate = () => (trace.getTracerProvider() as ProxyTracerProvider).getDelegate();

describe('TracingBootstrapper', function () {
  this.timeout(15000);

  describe('with tracing.* configured', () => {
    let app: TestApp;

    before(async () => {
      await resetTracing();
      app = await createTestApp({ config: { tracing: { serviceName: 'svc-a', resourceAttributes: { 'deployment.environment.name': 'test' } } } });
    });

    after(async () => {
      await app.dispose();
      await resetTracing();
    });

    it('registers the Spina provider once Configuration is resolved', () => {
      expect(tracingState().owner).to.eq('spinajs');
      expect(delegate()).to.be.instanceOf(BasicTracerProvider);
    });

    it('puts service.name and the resource attributes on every span', async () => {
      const spans = useInMemorySpans();
      tracer().startSpan('resource').end();
      const [span] = spans.byName('resource');
      expect(span.resource.attributes).to.include({ 'service.name': 'svc-a', 'deployment.environment.name': 'test' });
      await spans.detach();
    });

    it('exports through a processor attached to the hub, and nothing after detach', async () => {
      const hub = tracingState().hub as SpanProcessorHub;
      const exporter = new InMemorySpanExporter();
      const detach = hub.add(new SimpleSpanProcessor(exporter));
      // Unlike the exporter, which shutdown clears, this list outlives detach.
      const collected: string[] = [];
      const detachCollector = hub.add({
        onStart: () => undefined,
        onEnd: (span) => {
          collected.push(span.name);
        },
        forceFlush: () => Promise.resolve(),
        shutdown: () => Promise.resolve(),
      });
      tracer().startSpan('exported').end();
      expect(exporter.getFinishedSpans().map((s) => s.name)).to.deep.eq(['exported']);

      await detach();
      await detachCollector();
      expect(hub.size).to.eq(0);
      tracer().startSpan('dropped').end();
      expect(collected).to.deep.eq(['exported']);
    });

    it('is idempotent', () => {
      const first = tracingState();
      expect(ensureTracing({ ...DEFAULT_TRACING_OPTIONS, serviceName: 'other' })).to.eq(first);
    });
  });

  describe('with tracing.enabled false', () => {
    let app: TestApp;

    before(async () => {
      await resetTracing();
      app = await createTestApp({ config: { tracing: { enabled: false } } });
    });

    after(() => app.dispose());

    it('registers nothing, so spans are the API no-op', () => {
      expect(tracingState().owner).to.eq('none');
      expect(tracer().startSpan('off').spanContext().traceId).to.eq('00000000000000000000000000000000');
    });
  });

  // The Configuration resolves in the child, so the di.resolved.Configuration event is the child's; no test helper
  // calls ensureTracing here, the Bootstrapper must.
  describe('in a child container', () => {
    let app: TestApp;

    before(async () => {
      await resetTracing();
      app = await createTestApp({ scope: 'child', config: { tracing: { serviceName: 'svc-child' } } });
    });

    after(async () => {
      await app.dispose();
      await resetTracing();
    });

    it('starts tracing from the di.resolved.Configuration event of that container', () => {
      expect(tracingState().owner).to.eq('spinajs');
    });
  });

  describe('in a child container beside a running app', () => {
    let root: TestApp;
    let child: TestApp;

    before(async () => {
      await resetTracing();
      root = await createTestApp({ config: { tracing: { enabled: false } } });
      child = await createTestApp({ scope: 'child', config: { tracing: { serviceName: 'svc-child' } } });
    });

    after(async () => {
      await child.dispose();
      await root.dispose();
      await resetTracing();
    });

    it('starts tracing from the configuration of the child', async () => {
      expect(tracingState().owner).to.eq('spinajs');
      expect((await child.resolve(Tracing)).Resource.attributes).to.include({ 'service.name': 'svc-child' });
    });
  });

  describe('Tracing', () => {
    it('names the service after the package.json of the working directory when tracing.serviceName is not set', async () => {
      const app = await createTestApp({ scope: 'child', bootstrap: false, schemas: [TRACING_CONFIGURATION_SCHEMA], config: {} });
      try {
        expect((await app.resolve(Tracing)).Resource.attributes).to.deep.eq({ 'service.name': '@spinajs/tracing' });
      } finally {
        await app.dispose();
      }
    });

    it('does not read the removed 3.x keys otel.serviceName and otel.resourceAttributes', async () => {
      const app = await createTestApp({
        scope: 'child',
        bootstrap: false,
        schemas: [TRACING_CONFIGURATION_SCHEMA],
        config: { otel: { serviceName: 'legacy', resourceAttributes: { a: '1' } }, tracing: { resourceAttributes: { b: '2' } } },
      });
      try {
        expect((await app.resolve(Tracing)).Resource.attributes).to.deep.eq({ 'service.name': '@spinajs/tracing', b: '2' });
      } finally {
        await app.dispose();
      }
    });
  });

  describe('schema', () => {
    it('fills the defaults', async () => {
      const app = await createTestApp({ scope: 'child', bootstrap: false, schemas: [TRACING_CONFIGURATION_SCHEMA], config: {} });
      expect(app.config.get('tracing.enabled')).to.eq(true);
      expect(app.config.get('tracing.sampler')).to.deep.eq({ type: 'parent-ratio', ratio: 1 });
      await app.dispose();
    });

    it('fills the ratio of a sampler configured without one', async () => {
      const app = await createTestApp({ scope: 'child', bootstrap: false, schemas: [TRACING_CONFIGURATION_SCHEMA], config: { tracing: { sampler: { type: 'ratio' } } } });
      expect(app.config.get('tracing.sampler')).to.deep.eq({ type: 'ratio', ratio: 1 });
      await app.dispose();
    });

    it('fills the type of a sampler configured without one', async () => {
      const app = await createTestApp({ scope: 'child', bootstrap: false, schemas: [TRACING_CONFIGURATION_SCHEMA], config: { tracing: { sampler: { ratio: 0.1 } } } });
      expect(app.config.get('tracing.sampler')).to.deep.eq({ type: 'parent-ratio', ratio: 0.1 });
      await app.dispose();
    });

    it('refuses an unknown sampler type', async () => {
      const paths = await configurationViolations({ schemas: [TRACING_CONFIGURATION_SCHEMA], config: { tracing: { sampler: { type: 'sometimes' } } } });
      expect(paths.some((p) => p.startsWith('tracing.sampler'))).to.eq(true, JSON.stringify(paths));
    });
  });
});
