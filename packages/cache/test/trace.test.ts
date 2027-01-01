import { expect } from 'chai';
import 'mocha';
import sinon from 'sinon';
import { trace } from '@opentelemetry/api';
import { SpinaAttr } from '@spinajs/tracing';
import { resetTracing } from '@spinajs/tracing/testing';
import { createTestApp } from '@spinajs/testing';
import { cache } from '../src/index.js';
import { CACHE_SPAN_ATTRIBUTES } from '../src/trace.js';

describe('cache span attributes', () => {
  // createTestApp runs the TracingBootstrapper that importing @spinajs/tracing registers; its provider is global.
  afterEach(async () => {
    sinon.restore();
    await resetTracing();
  });

  it('uses the SpinaAttr keys of @spinajs/tracing', () => {
    expect(CACHE_SPAN_ATTRIBUTES).to.deep.eq({ hit: SpinaAttr.CacheHit, name: SpinaAttr.CacheName, tags: SpinaAttr.CacheTags });
  });

  it('marks the active span with the cache, the tags and whether the read hit', async () => {
    const span = trace.wrapSpanContext({ traceId: '0af7651916cd43dd8448eb211c80319c', spanId: 'b7ad6b7169203331', traceFlags: 1 });
    const marked = sinon.spy(span, 'setAttributes');
    sinon.stub(trace, 'getActiveSpan').returns(span);
    const app = await createTestApp({ config: { cache: { ttlJitter: 0, caches: { default: {} } } } });
    try {
      await cache().wrap('k', { ttl: '1m', tags: ['any:t'] }, async () => 1);
      await cache().wrap('k', { ttl: '1m', tags: ['any:t'] }, async () => 1);
      await cache().wrap('many', { ttl: '1m', tags: Array.from({ length: 40 }, (_, i) => `row:t:${i}`) }, async () => 1);
    } finally {
      await app.dispose();
    }
    expect(marked.args.map(([attributes]) => attributes)).to.deep.eq([
      { 'spina.cache.hit': false, 'spina.cache.name': 'default', 'spina.cache.tags': ['any:t'] },
      { 'spina.cache.hit': true, 'spina.cache.name': 'default', 'spina.cache.tags': ['any:t'] },
      { 'spina.cache.hit': false, 'spina.cache.name': 'default', 'spina.cache.tags': Array.from({ length: 32 }, (_, i) => `row:t:${i}`) },
    ]);
  });
});
