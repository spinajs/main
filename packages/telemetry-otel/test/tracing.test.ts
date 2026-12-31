import 'mocha';
import { expect } from 'chai';
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { trace } from '@opentelemetry/api';
import { DEFAULT_TRACING_OPTIONS, ensureTracing, withSpan } from '@spinajs/tracing';
import { resetTracing } from '@spinajs/tracing/testing';

import { makeTracing } from './support.js';

describe('OtelTracing', () => {
  beforeEach(() => {
    ensureTracing({ ...DEFAULT_TRACING_OPTIONS, serviceName: 'test-service', resourceAttributes: { 'highlight.project_id': 'test-project' } });
  });

  afterEach(() => resetTracing());

  it('exports the spans of withSpan() with their attributes and the shared resource when enabled', async () => {
    const { tracing, exporter } = makeTracing(true);
    const result = await withSpan('unit.op', { attributes: { foo: 'bar' } }, () => 42);
    expect(result).to.eq(42);
    await tracing.flush();
    const spans = exporter.getFinishedSpans();
    expect(spans).to.have.length(1);
    expect(spans[0].name).to.eq('unit.op');
    expect(spans[0].attributes.foo).to.eq('bar');
    expect(spans[0].resource.attributes['service.name']).to.eq('test-service');
    expect(spans[0].resource.attributes['highlight.project_id']).to.eq('test-project');
    await tracing.dispose();
  });

  it('is inert when disabled', async () => {
    const { tracing, exporter } = makeTracing(false);
    expect(tracing.active).to.eq(false);
    tracing.tracer('unit').startSpan('unit.noop').end();
    await withSpan('unit.op', {}, () => 'ok');
    expect(exporter.getFinishedSpans()).to.have.length(0);
    await tracing.dispose();
  });

  it('stays a no-op when disabled even if another library registered a global provider', async () => {
    await resetTracing();
    const globalExporter = new InMemorySpanExporter();
    const globalProvider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(globalExporter)] });
    trace.setGlobalTracerProvider(globalProvider);
    try {
      const { tracing } = makeTracing(false);
      tracing.tracer('unit').startSpan('unit.noop').end();
      expect(globalExporter.getFinishedSpans()).to.have.length(0);
    } finally {
      trace.disable();
    }
  });
});
