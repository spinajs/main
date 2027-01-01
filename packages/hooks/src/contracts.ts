import { AsyncService } from '@spinajs/di';

import type { RunRefusal } from './errors.js';

/** Each package adds its actions with `declare module '@spinajs/hooks' { interface HookActions { ... } }`, in its src/hooks.ts. */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface HookActions {}

// eslint-disable-next-line @typescript-eslint/no-redundant-type-constituents -- `& string` keeps out a number or symbol key some package might declare
export type ActionName = keyof HookActions & string;
export type InputOf<A extends ActionName> = HookActions[A] extends { input: infer I } ? I : never;
export type OutputOf<A extends ActionName> = HookActions[A] extends { output: infer O } ? O : never;
/** An exact name, a prefix glob ('authn.*', 'authn.password.*') or '*'. */
export type ActionPattern = ActionName | `${string}.*` | '*';

export interface BeforeContext<A extends ActionName> {
  readonly action: A;
  /** Only the keys the action declares in RunOptions.mutable reach the action. */
  input: InputOf<A>;
  /** Shared by the before, after and failed calls of one run. */
  readonly bag: Map<string, unknown>;
  /** 1 for a top-level run; a hook that runs another action raises it. */
  readonly depth: number;
  /** `code` matches `/^[a-z0-9][a-z0-9_.-]{0,58}$/`, so the audit reason `hook:<code>` fits the 64-character reason columns. */
  refuse(code: string, message?: string): never;
}

export interface AfterContext<A extends ActionName> {
  readonly action: A;
  readonly input: Readonly<InputOf<A>>;
  readonly output: OutputOf<A>;
  readonly bag: Map<string, unknown>;
  readonly depth: number;
}

export interface FailedContext<A extends ActionName> {
  readonly action: A;
  readonly input: Readonly<InputOf<A>>;
  readonly error: unknown;
  readonly bag: Map<string, unknown>;
  readonly depth: number;
}

export abstract class ActionHook<A extends ActionName = ActionName> {
  abstract readonly actions: readonly ActionPattern[];
  /** Lower runs first in before, last in after and failed. Ties keep registration order. */
  readonly order: number = 0;

  before?(ctx: BeforeContext<A>): void | Promise<void>;
  after?(ctx: AfterContext<A>): void | Promise<void>;
  failed?(ctx: FailedContext<A>): void | Promise<void>;
}

/** `R` is what `impl` returns; it differs from the action's output only together with `output`. */
export interface RunOptions<A extends ActionName, R = OutputOf<A>> {
  readonly mutable: readonly (keyof InputOf<A>)[];
  /** Default true. false: a refusal or an error in before is logged and the action runs anyway. */
  readonly refusable?: boolean;
  /**
   * What the after hooks see of a result that holds more than they may see, such as a secret. Runs once per after hook and
   * not at all without one, so it must have no side effects. Annotate the parameter: it gives `R`.
   */
  readonly output?: (result: R) => OutputOf<A>;
  /** Answers a run that this action's own before hooks stopped, in place of the error; it may throw. An error of `impl`, a nested refusal included, never gets here. */
  readonly onRefused?: (refusal: RunRefusal) => NoInfer<R> | Promise<NoInfer<R>>;
}

export abstract class Hooks extends AsyncService {
  /** True when at least one registered hook matches the action. */
  abstract has(action: ActionName): boolean;
  abstract run<A extends ActionName, R = OutputOf<A>>(action: A, input: InputOf<A>, impl: (input: InputOf<A>) => Promise<NoInfer<R>>, opts: RunOptions<A, R>): Promise<NoInfer<R>>;
}
