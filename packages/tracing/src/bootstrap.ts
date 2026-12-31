import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT_CONTEXT, TraceFlags, context, isSpanContextValid, propagation, trace } from '@opentelemetry/api';
import type { ProxyTracerProvider, SpanContext, TracerProvider } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { resourceFromAttributes } from '@opentelemetry/resources';
import type { Resource } from '@opentelemetry/resources';
import { AlwaysOffSampler, AlwaysOnSampler, BasicTracerProvider, ParentBasedSampler, TraceIdRatioBasedSampler } from '@opentelemetry/sdk-trace-base';
import type { Sampler } from '@opentelemetry/sdk-trace-base';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { Autoinject, Bootstrapper, Container, Injectable, PerChildInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Config, Configuration } from '@spinajs/configuration';

import { TRACER_NAME } from './api.js';
import { HubSampler, SpanProcessorHub } from './hub.js';
import { FALLBACK_SERVICE_NAME } from './options.js';
import type { TracingOptions } from './options.js';
import { W3C_PROPAGATOR } from './propagator.js';
import './schemas/tracing.configuration.js';

export interface TracingState {
  owner: 'spinajs' | 'external' | 'none';
  hub?: SpanProcessorHub;
}

const NONE: TracingState = Object.freeze({ owner: 'none' });
const EXTERNAL: TracingState = Object.freeze({ owner: 'external' });

let state: TracingState = NONE;
let provider: BasicTracerProvider | undefined;
// Only globals this package registered are disabled on reset; a refused registration leaves the other owner's.
let ownsContextManager = false;
let ownsPropagator = false;

const PROBE_PARENT: SpanContext = Object.freeze({
  traceId: '5f0c2a1e9d8b7c6a5f4e3d2c1b0a9f8e',
  spanId: '1a2b3c4d5e6f7a8b',
  traceFlags: TraceFlags.NONE,
  isRemote: true,
});

// Checked by shape, not identity: a second copy of @opentelemetry/api registers its own proxy, whose no-op
// constant is another object. A no-op tracer hands back the parent's span id, an SDK mints a new one; under an
// unsampled remote parent a parent-based sampler drops the probe, so the app's exporter never sees it.
function isNoopProvider(candidate: TracerProvider): boolean {
  if (candidate.constructor.name === 'NoopTracerProvider') return true;
  const probe = candidate.getTracer(`${TRACER_NAME}/probe`).startSpan('probe', {}, trace.setSpanContext(ROOT_CONTEXT, PROBE_PARENT));
  probe.end();
  const sc = probe.spanContext();
  return !isSpanContextValid(sc) || sc.spanId === PROBE_PARENT.spanId;
}

function hasExternalProvider(): boolean {
  const global = trace.getTracerProvider() as TracerProvider & Partial<Pick<ProxyTracerProvider, 'getDelegate'>>;
  const delegate = typeof global.getDelegate === 'function' ? global.getDelegate() : global;
  return !isNoopProvider(delegate);
}

function delegateSampler(sampler: TracingOptions['sampler']): Sampler {
  const { ratio } = sampler;
  switch (sampler.type) {
    case 'always':
      return new AlwaysOnSampler();
    case 'never':
      return new AlwaysOffSampler();
    case 'ratio':
      return new TraceIdRatioBasedSampler(ratio);
    default:
      return new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(ratio) });
  }
}

function resourceOf(options: Pick<TracingOptions, 'serviceName' | 'resourceAttributes'>): Resource {
  return resourceFromAttributes({ [ATTR_SERVICE_NAME]: options.serviceName, ...options.resourceAttributes });
}

export function tracingState(): TracingState {
  return state;
}

export function ensureTracing(options: TracingOptions): TracingState {
  if (state.owner !== 'none' || !options.enabled) return state;

  if (hasExternalProvider()) {
    state = EXTERNAL;
    return state;
  }

  const hub = new SpanProcessorHub();
  const created = new BasicTracerProvider({
    resource: resourceOf(options),
    sampler: new HubSampler(hub, delegateSampler(options.sampler)),
    spanProcessors: [hub],
  });
  // Registered first: when the slot refuses it (taken through another API copy, a version mismatch), nothing of
  // ours is registered yet, so there is nothing to roll back.
  if (!trace.setGlobalTracerProvider(created)) {
    void created.shutdown();
    state = EXTERNAL;
    return state;
  }
  provider = created;

  const contextManager = new AsyncLocalStorageContextManager().enable();
  ownsContextManager = context.setGlobalContextManager(contextManager);
  if (!ownsContextManager) contextManager.disable();
  ownsPropagator = propagation.setGlobalPropagator(W3C_PROPAGATOR);

  state = Object.freeze({ owner: 'spinajs', hub });
  return state;
}

/** Tests only (exported as `resetTracing` from `@spinajs/tracing/testing`): globals of another owner stay. */
export async function resetTracingState(): Promise<void> {
  const owned = provider;
  if (owned) trace.disable();
  if (ownsContextManager) context.disable();
  if (ownsPropagator) propagation.disable();
  state = NONE;
  provider = undefined;
  ownsContextManager = false;
  ownsPropagator = false;
  await owned?.shutdown();
}

/**
 * Tracing as `tracing.*` configures it. One per container, as a child container can have its own Configuration; the
 * provider it starts is one per process.
 */
@PerChildInstance()
@Injectable()
export class Tracing {
  @Config('tracing.enabled')
  protected Enabled!: boolean;

  @Config('tracing.serviceName')
  protected ServiceName?: string;

  @Config('tracing.resourceAttributes')
  protected ResourceAttributes!: TracingOptions['resourceAttributes'];

  @Config('tracing.sampler')
  protected Sampler!: TracingOptions['sampler'];

  /** The resource of the spans, for the other signals of this service. */
  public get Resource(): Resource {
    return resourceOf(this.Options);
  }

  /** Starts tracing unless it is off, running or owned by another SDK, and returns its state. Needs a resolved Configuration. */
  public ensure(): TracingState {
    return ensureTracing(this.Options);
  }

  protected get Options(): TracingOptions {
    return {
      enabled: this.Enabled,
      serviceName: this.ServiceName ?? this.appPackageName() ?? FALLBACK_SERVICE_NAME,
      resourceAttributes: this.ResourceAttributes,
      sampler: this.Sampler,
    };
  }

  private appPackageName(): string | undefined {
    try {
      const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { name?: unknown };
      return typeof pkg.name === 'string' && pkg.name !== '' ? pkg.name : undefined;
    } catch {
      return undefined;
    }
  }
}

@Injectable(Bootstrapper)
export class TracingBootstrapper extends Bootstrapper {
  @Autoinject(Container)
  protected Container!: IContainer;

  public bootstrap(): void {
    // Bootstrappers run before Configuration resolves (cli.ts, createTestApp), so the provider waits for it, in the
    // container of this bootstrapper only: a child-scope app resolves its own Configuration, also beside a running app.
    if (this.Container.isResolved(Configuration, false)) {
      this.Container.resolve(Tracing).ensure();
      return;
    }
    this.Container.once('di.resolved.Configuration', () => this.Container.resolve(Tracing).ensure());
  }
}
