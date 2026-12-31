import { AsyncLocalStorage } from 'node:async_hooks';
import type { EventEmitter } from 'node:events';

import { Configuration } from '@spinajs/configuration';
import { DI, isConstructor } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { Log } from '@spinajs/log-common';

import type { fs } from './interfaces.js';
import { normalizeFsPath } from './paths.js';

export type FsAccess = 'read' | 'stat' | 'list' | 'write' | 'delete' | 'share';
export type FsPathKind = 'file' | 'dir';

export interface FsTarget {
  readonly fs: fs;
  /** Normalised by normalizeFsPath against `fs.BasePath`; '' is the fs root. */
  readonly path: string;
  readonly kind: FsPathKind;
  readonly access: readonly FsAccess[];
  readonly role: 'source' | 'destination';
}

export interface FsTargetSpec {
  /** Default: the fs the action runs on. */
  readonly fs?: fs;
  readonly path: string;
  readonly kind: FsPathKind;
  readonly access: readonly FsAccess[];
  readonly role?: 'source' | 'destination';
}

export interface FsActionContext {
  readonly action: string;
  readonly fs: fs;
  readonly targets: readonly FsTarget[];
  /** Non-path arguments; a middleware may replace entries (signedUrl options). */
  args: unknown[];
  readonly state: Map<symbol, unknown>;
  /** Memoised per target; runs inside the action frame, so no middleware sees it. */
  exists(target: FsTarget): Promise<boolean>;
  /** Like `exists`: whether the target path is a directory now (an S3 key never is). */
  isDir(target: FsTarget): Promise<boolean>;
  /** Like `isDir`: `target.fs.hasEntries`; a failing probe rejects, so it never passes for a free path. */
  hasEntries(target: FsTarget): Promise<boolean>;
}

/** What the `when` of an `FsMiddleware` registration is asked about: `@Injectable(FsMiddleware, { when: (t: FsActionTarget) => ... })`. */
export interface FsActionTarget {
  /** Every distinct filesystem the action touches: the provider called, then the filesystem of each target. */
  readonly filesystems: readonly fs[];
  readonly action: string;
}

/** Where a file action failed: a `before` hook refused it (no IO ran), the IO threw, or the IO was done and an `after` hook threw. */
export type FsFailurePhase = 'before' | 'action' | 'after';

/**
 * Runs around every public file action of every fs provider that its registration's `when` accepts (all when unset, see
 * `FsActionTarget`). Lower `order` runs first; ties keep registration order.
 * `before` hooks run before any IO and abort the action by throwing; `after` hooks run in the same order once the IO
 * succeeded and may replace the result (not for stream actions, whose hooks run when the stream emits 'close');
 * `failed` hooks run in the same order when a `before` hook, the IO or an `after` hook threw.
 */
export abstract class FsMiddleware {
  public order = 0;
  /** Asked for every distinct fs the action touches; the middleware runs when any answers true. Default: always. */
  isEnabled?(fs: fs): boolean;
  abstract before(ctx: FsActionContext): Promise<void>;
  after?(ctx: FsActionContext, result: unknown): Promise<unknown>;
  /**
   * Runs when the action is refused or fails; `phase` tells where ('after': the IO was done). Called for every enabled
   * middleware in order, also one whose `before` did not run. It cannot change the error; what it throws is dropped for the
   * caller and logged at `warn` through the `fs` logger. Not called for a stream that fails after the action returned it.
   */
  failed?(ctx: FsActionContext, error: unknown, phase: FsFailurePhase): Promise<void>;
}

interface Frame {
  active: boolean;
}

const frame = new AsyncLocalStorage<Frame>();

export function inFsAction(): boolean {
  return frame.getStore()?.active === true;
}

// Closed when the action settles: stream callbacks the action set up run later in its async context and must be checked again.
async function inFrame<R>(fn: () => Promise<R>): Promise<R> {
  const f: Frame = { active: true };
  try {
    return await frame.run(f, fn);
  } finally {
    f.active = false;
  }
}

export function fsTarget(owner: fs, spec: FsTargetSpec): FsTarget {
  const target = spec.fs ?? owner;
  return Object.freeze({
    fs: target,
    path: normalizeFsPath(spec.path, target.BasePath),
    kind: spec.kind,
    access: Object.freeze([...spec.access]),
    role: spec.role ?? 'source',
  });
}

export interface FsActionRun<R> {
  readonly action: string;
  readonly owner: fs;
  readonly targets: readonly FsTarget[];
  readonly args: unknown[];
  readonly impl: (targets: readonly FsTarget[], args: unknown[]) => Promise<R>;
  readonly stream?: boolean;
}

const registration = (entry: unknown): string =>
  typeof entry === 'function' ? (entry.name ? `factory ${entry.name}` : 'an anonymous factory') : `an instance of ${(entry as object)?.constructor?.name ?? typeof entry}`;

async function middlewares(target: FsActionTarget): Promise<FsMiddleware[]> {
  // Checked over every registration, whatever its `when`: a list cannot resolve an instance, and only a registered class
  // has a lifetime that decides how often the middleware is built.
  const unrunnable = (DI.getRegisteredTypes(Array.ofType(FsMiddleware)) ?? []).filter((entry) => !isConstructor(entry));
  if (unrunnable.length > 0) {
    throw new InvalidOperation(`FsMiddleware registered as ${unrunnable.map(registration).join(', ')} cannot run: register the middleware class (@Injectable(FsMiddleware))`);
  }
  const resolved = ((await DI.resolve(Array.ofType(FsMiddleware).for(target))) ?? []) as FsMiddleware[];
  return resolved.sort((a, b) => a.order - b.order);
}

function timeoutMs(): number {
  const configuration = DI.get(Configuration) as Configuration | undefined;
  if (!configuration) {
    throw new InvalidOperation('Cannot read configuration path fs.middlewareTimeoutMs: the Configuration is not resolved');
  }
  return configuration.get<number>('fs.middlewareTimeoutMs');
}

export async function executeFsAction<R>(run: FsActionRun<R>): Promise<R> {
  if (inFsAction()) return run.impl(run.targets, run.args);

  const filesystems = [...new Set([run.owner, ...run.targets.map((t) => t.fs)])];
  const chain = (await middlewares({ filesystems, action: run.action })).filter((m) => !m.isEnabled || filesystems.some((f) => m.isEnabled!(f)));
  if (chain.length === 0) return inFrame(() => run.impl(run.targets, run.args));

  const ctx = context(run);
  let phase: FsFailurePhase = 'before';
  let result: R;
  try {
    for (const m of chain) await m.before(ctx);
    phase = 'action';
    result = await inFrame(() => run.impl(ctx.targets, ctx.args));
  } catch (err) {
    await failedAll(chain, ctx, err, phase);
    throw err;
  }

  const after = chain.filter((m) => typeof m.after === 'function');
  if (after.length === 0) return result;
  if (run.stream && isWritable(result)) {
    holdClose(result, () => afterAll(after, ctx, result).then(() => undefined), timeoutMs());
    return result;
  }
  try {
    return (await afterAll(after, ctx, result)) as R;
  } catch (err) {
    await failedAll(chain, ctx, err, 'after');
    throw err;
  }
}

async function afterAll(chain: readonly FsMiddleware[], ctx: FsActionContext, result: unknown): Promise<unknown> {
  let out = result;
  for (const m of chain) out = await m.after!(ctx, out);
  return out;
}

async function failedAll(chain: readonly FsMiddleware[], ctx: FsActionContext, error: unknown, phase: FsFailurePhase): Promise<void> {
  for (const m of chain) {
    if (typeof m.failed !== 'function') continue;
    try {
      await m.failed(ctx, error, phase);
    } catch (hookError) {
      // The caller gets the action's own error.
      logDroppedFailure(m, ctx, phase, hookError);
    }
  }
}

function logDroppedFailure(m: FsMiddleware, ctx: FsActionContext, phase: FsFailurePhase, hookError: unknown): void {
  try {
    if (!DI.check(Log)) return;
    const log = DI.resolve(Log, ['fs']);
    const message = `FsMiddleware ${m.constructor.name}.failed threw on ${ctx.action} (phase ${phase}); the error is dropped`;
    if (hookError instanceof Error) log.warn(hookError, message);
    else log.warn({ error: hookError }, message);
  } catch {
    // A failing logger must not replace the action's error either.
  }
}

function context<R>(run: FsActionRun<R>): FsActionContext {
  const probes = new Map<string, Promise<boolean>>();
  const probe = (key: string, fn: () => Promise<boolean>): Promise<boolean> => {
    let p = probes.get(key);
    if (!p) {
      p = inFrame(fn);
      probes.set(key, p);
    }
    return p;
  };
  return {
    action: run.action,
    fs: run.owner,
    targets: run.targets,
    args: run.args,
    state: new Map(),
    exists(target: FsTarget): Promise<boolean> {
      return probe(`exists\0${target.fs.Name}\0${target.kind}\0${target.path}`, () =>
        target.kind === 'dir' ? target.fs.dirExists(target.path) : target.fs.exists(target.path),
      );
    },
    isDir(target: FsTarget): Promise<boolean> {
      return probe(`isDir\0${target.fs.Name}\0${target.path}`, () => target.fs.isDir(target.path));
    },
    hasEntries(target: FsTarget): Promise<boolean> {
      return probe(`hasEntries\0${target.fs.Name}\0${target.path}`, () => target.fs.hasEntries(target.path));
    },
  };
}

type WritableLike = EventEmitter & { readonly writableFinished?: boolean; end(...args: unknown[]): unknown };

const isWritable = (value: unknown): value is WritableLike =>
  value !== null && typeof value === 'object' && typeof (value as WritableLike).emit === 'function' && typeof (value as WritableLike).end === 'function';

/**
 * Holds back the stream's 'close' until `task` settles (at most `timeoutMs`), so a caller that waits for 'close'
 * sees what the after hooks did. A stream that errored or was destroyed before it finished runs no task. A task
 * failure goes to the stream's 'error' listeners (without any it is dropped: an unhandled 'error' would end the
 * process), then 'close' follows.
 */
function holdClose(stream: WritableLike, task: () => Promise<void>, timeoutMs: number): void {
  const own = Object.hasOwn(stream, 'emit');
  const emit = stream.emit;
  let errored = false;
  stream.emit = function (this: unknown, event: string | symbol, ...args: unknown[]): boolean {
    if (event === 'error') errored = true;
    if (event !== 'close') return Reflect.apply(emit, this, [event, ...args]) as boolean;
    if (own) stream.emit = emit;
    else delete (stream as { emit?: unknown }).emit;
    if (errored || stream.writableFinished === false) return Reflect.apply(emit, this, [event, ...args]) as boolean;
    const listened = stream.listenerCount('close') > 0;
    let settled = false;
    const settle = (e?: unknown): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (e !== undefined && stream.listenerCount('error') > 0) Reflect.apply(emit, this, ['error', e]);
      Reflect.apply(emit, this, [event, ...args]);
    };
    const timer = setTimeout(() => settle(new Error(`fs middlewares did not finish within ${timeoutMs} ms`)), timeoutMs);
    timer.unref();
    task().then(
      () => settle(),
      (e: unknown) => settle(e ?? new Error('an fs middleware failed after the stream finished')),
    );
    return listened;
  };
}
