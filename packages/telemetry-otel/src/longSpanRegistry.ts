import { Injectable, Singleton, AsyncService, Autoinject } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { Log, Logger } from '@spinajs/log';
import { Span, SpanStatusCode, Attributes, trace, context, isSpanContextValid, ROOT_CONTEXT } from '@opentelemetry/api';
import { markSpanErrorType } from '@spinajs/tracing';
import { OtelTracing } from './tracing.js';

interface IOpenSpan {
  span: Span;
  openedAt: number;
}

/**
 * Keyed registry for long-lived spans (minutes) that cannot be scoped to one
 * async call — e.g. one root span per payment transaction, opened when the
 * transaction starts and closed by whichever handler sees the terminal state.
 *
 * Every method is a guarded no-op when tracing is disabled, the key is unknown
 * or the underlying OTel call throws: observability must never break the
 * business flow. An orphan sweep force-closes spans that outlive
 * `otel.longSpan.maxAgeMs` (crashed flows, lost terminal messages).
 */
@Singleton()
@Injectable()
export class LongSpanRegistry extends AsyncService {
  @Logger('otel')
  protected log!: Log;

  @Autoinject(OtelTracing)
  protected tracing!: OtelTracing;

  @Config('otel.longSpan.maxAgeMs')
  protected maxAgeMs!: number;

  @Config('otel.longSpan.sweepIntervalMs')
  protected sweepIntervalMs!: number;

  private readonly spans = new Map<string, IOpenSpan>();
  private timer?: NodeJS.Timeout;

  public async resolve(): Promise<void> {
    await super.resolve();
    // OtelTracing is disposed before this registry, so open spans must be ended before its provider shuts down.
    this.tracing.onBeforeShutdown(() => this.closeAll());
  }

  /** Open a span under `key`; a stale span on the same key is closed as replaced. */
  public open(key: string, name: string, attrs?: Attributes): void {
    try {
      const stale = this.spans.get(key);
      if (stale) {
        stale.span.setAttribute('replaced', true);
        stale.span.setStatus({ code: SpanStatusCode.ERROR, message: 'replaced by a new span on the same key' });
        stale.span.end();
        this.spans.delete(key);
      }
      const span = this.tracing.tracer('spinajs').startSpan(name, { attributes: attrs });
      this.spans.set(key, { span, openedAt: Date.now() });
      this.ensureSweepTimer();
    } catch (err) {
      this.log.warn({ error: err, spanKey: key }, 'long-span open(${spanKey}) failed');
    }
  }

  /** Add a span event; no-op when key is undefined/unknown. */
  public event(key: string | undefined, name: string, attrs?: Attributes): void {
    try {
      if (!key) return;
      this.spans.get(key)?.span.addEvent(name, attrs);
    } catch (err) {
      this.log.warn({ error: err, spanKey: key }, 'long-span event(${spanKey}) failed');
    }
  }

  public setAttributes(key: string, attrs: Attributes): void {
    try {
      this.spans.get(key)?.span.setAttributes(attrs);
    } catch (err) {
      this.log.warn({ error: err, spanKey: key }, 'long-span setAttributes(${spanKey}) failed');
    }
  }

  public has(key: string): boolean {
    return this.spans.has(key);
  }

  /** Close and export the span; no-op for unknown keys. */
  public close(key: string, status: 'ok' | 'error', attrs?: Attributes): void {
    try {
      const entry = this.spans.get(key);
      if (!entry) return;
      if (attrs) entry.span.setAttributes(attrs);
      entry.span.setStatus({ code: status === 'ok' ? SpanStatusCode.OK : SpanStatusCode.ERROR });
      entry.span.end();
      this.spans.delete(key);
      if (this.spans.size === 0) this.stopSweepTimer();
    } catch (err) {
      this.log.warn({ error: err, spanKey: key }, 'long-span close(${spanKey}) failed');
    }
  }

  /**
   * Run `fn` inside a short span, parented into the open long span for `key`
   * when there is one (giving kiosk round-trips a place in the transaction
   * waterfall), standalone otherwise. The span is active while `fn` runs, so its
   * queries and calls are children of the step. Errors are recorded by class, without their message, and re-thrown.
   */
  public async childSpan<T>(key: string | undefined, name: string, attrs: Attributes, fn: () => Promise<T>): Promise<T> {
    let span: Span | undefined;
    try {
      const parent = key ? this.spans.get(key)?.span : undefined;
      const ctx = parent ? trace.setSpan(ROOT_CONTEXT, parent) : context.active();
      span = this.tracing.tracer('spinajs').startSpan(name, { attributes: attrs }, ctx);
    } catch (err) {
      this.log.warn({ error: err, spanName: name }, 'long-span childSpan(${spanName}) failed to start');
    }
    try {
      // While the export is off the span is a no-op one; active, it would cut the spans inside `fn` off the caller's trace.
      const result = span && isSpanContextValid(span.spanContext()) ? await context.with(trace.setSpan(context.active(), span), fn) : await fn();
      span?.setStatus({ code: SpanStatusCode.OK });
      return result;
    } catch (err) {
      if (span) {
        markSpanErrorType(span, err);
      }
      throw err;
    } finally {
      span?.end();
    }
  }

  /** Force-close spans that outlived `maxAgeMs` (public for tests). */
  public sweep(): void {
    const cutoff = Date.now() - this.maxAgeMs;
    for (const [key, entry] of this.spans) {
      if (entry.openedAt > cutoff) continue;
      try {
        this.log.warn({ spanKey: key }, 'long-span ${spanKey} exceeded maxAgeMs; closing as orphaned');
        entry.span.setAttribute('orphaned', true);
        entry.span.setStatus({ code: SpanStatusCode.ERROR, message: 'span outlived otel.longSpan.maxAgeMs' });
        entry.span.end();
      } catch (err) {
        this.log.warn({ error: err, spanKey: key }, 'long-span sweep(${spanKey}) failed');
      }
      this.spans.delete(key);
    }
    if (this.spans.size === 0) this.stopSweepTimer();
  }

  private ensureSweepTimer(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.sweep(), this.sweepIntervalMs);
    this.timer.unref?.();
  }

  private stopSweepTimer(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private closeAll(): void {
    for (const key of [...this.spans.keys()]) {
      this.close(key, 'error', { shutdown: true });
    }
  }

  public async dispose(): Promise<void> {
    this.closeAll();
    this.stopSweepTimer();
    await super.dispose();
  }
}
