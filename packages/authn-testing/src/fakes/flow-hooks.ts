import { Configuration } from '@spinajs/configuration';
import { CONFIGURATION_SCHEMA, ConfigurationSource } from '@spinajs/configuration-common';
import { Container } from '@spinajs/di';
import { ActionHook, DefaultHooks, HOOKS_CONFIGURATION_SCHEMA, Hooks } from '@spinajs/hooks';
import type { ActionName, AfterContext, BeforeContext } from '@spinajs/hooks';
import { RecordingActionHook, matches } from '@spinajs/hooks/testing';
import { configurationOf } from '@spinajs/testing';

/** Assigned onto the before input; a function gets a copy of it. Only the keys the action declares mutable reach it. */
export type FlowHookPatch = Readonly<Record<string, unknown>> | ((input: Readonly<Record<string, unknown>>) => Readonly<Record<string, unknown>>);

/** Writes into what a hook is handed, in place, as a careless hook might. */
export type FlowHookWrite = (value: Record<string, any>) => void;

type Script = { readonly pattern: string } & ({ readonly kind: 'refuse'; readonly code: string } | { readonly kind: 'fail' } | { readonly kind: 'mutate'; readonly patch: FlowHookPatch } | { readonly kind: 'tamper'; readonly phase: 'before' | 'after'; readonly write: FlowHookWrite });

/** What a scripted `fail` throws; the runner turns it into ActionHookFailed with reason 'error'. */
export class ScriptedHookFailure extends Error {}

/**
 * A recorder on every action that also refuses, fails or changes the input as the case scripts it. A pattern is what
 * ActionHook takes: an action, a prefix glob ('authn.token.*') or '*'.
 */
export class ScriptedActionHook extends RecordingActionHook {
  private readonly writes: string[] = [];
  private scripts: Script[] = [];

  refuse(pattern: string, code: string): void {
    this.scripts.push({ pattern, kind: 'refuse', code });
  }

  fail(pattern: string): void {
    this.scripts.push({ pattern, kind: 'fail' });
  }

  mutate(pattern: string, patch: FlowHookPatch): void {
    this.scripts.push({ pattern, kind: 'mutate', patch });
  }

  /**
   * Later before calls write into `ctx.input` (after calls: into `ctx.output`) with `write`, in place. A write to a
   * frozen copy throws a TypeError, which is swallowed; `landed` lists the actions where a write went through.
   */
  tamper(pattern: string, write: FlowHookWrite, phase: 'before' | 'after' = 'before'): void {
    this.scripts.push({ pattern, kind: 'tamper', phase, write });
  }

  landed(): readonly string[] {
    return [...this.writes];
  }

  reset(): void {
    this.calls.length = 0;
    this.writes.length = 0;
    this.scripts = [];
  }

  private tamperWith(action: string, phase: 'before' | 'after', value: unknown): void {
    for (const script of this.scripts) {
      if (script.kind !== 'tamper' || script.phase !== phase || !matches(script.pattern, action)) continue;
      try {
        script.write(value as Parameters<FlowHookWrite>[0]);
        this.writes.push(`${action}:${phase}`);
      } catch (e) {
        if (!(e instanceof TypeError)) throw e;
      }
    }
  }

  override before(ctx: BeforeContext<ActionName>): void {
    super.before(ctx);
    const input = ctx.input as unknown as Record<string, unknown>;
    this.tamperWith(ctx.action, 'before', input);
    for (const script of this.scripts.filter((s) => matches(s.pattern, ctx.action))) {
      if (script.kind === 'tamper') continue;
      if (script.kind === 'mutate') Object.assign(input, typeof script.patch === 'function' ? script.patch({ ...input }) : script.patch);
      else if (script.kind === 'refuse') ctx.refuse(script.code);
      else throw new ScriptedHookFailure(`scripted failure on ${String(ctx.action)}`);
    }
  }

  override after(ctx: AfterContext<ActionName>): void {
    super.after(ctx);
    this.tamperWith(ctx.action, 'after', ctx.output);
  }
}

/**
 * The Hooks of an application with no hook but `hooks`. The container has no parent: in a child of the root the hooks
 * of every package the process imports would run too. Nothing disposes it; it holds nothing open.
 */
export async function kitHooks(hooks: readonly ActionHook[]): Promise<Hooks> {
  const container = new Container();
  // Configuration resolves only where a source is registered; this one reads none.
  container.register(ConfigurationSource).asSelf();
  container.register(configurationOf({})).as(Configuration);
  container.register(HOOKS_CONFIGURATION_SCHEMA).asValue(CONFIGURATION_SCHEMA.key);
  container.register(DefaultHooks).as(Hooks);
  for (const hook of hooks) container.register(() => hook).as(ActionHook);
  await container.resolve(Configuration);
  return container.resolve(Hooks);
}
