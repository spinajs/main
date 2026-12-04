import type { QuickJSHandle, QuickJSWASMModule } from 'quickjs-emscripten-core';

import type { CpuGuardFactory } from './cpu-guard.ts';
import type { DocsCallTarget } from './docs-facade.ts';
import { EXECUTE_LIMITS, type ExecuteLimits } from './limits.ts';
import { hostFailure, parseOutcome, type SandboxOutcome } from './outcome.ts';
import type { CodeRunner } from './runner.ts';
import { HARNESS_CORE_SOURCE, sandboxParams, type SandboxParams } from './sandbox-source.ts';
import type { PreparedProgram } from './validate-code.ts';

export interface QuickJsRunnerOptions {
  quickjs: QuickJSWASMModule;
  docs: DocsCallTarget;
  cpuGuard: CpuGuardFactory;
  limits?: ExecuteLimits;
  maxStackBytes?: number;
}

export const DEFAULT_MAX_STACK_BYTES = 512 * 1024;

export class QuickJsRunner implements CodeRunner {
  readonly #quickjs: QuickJSWASMModule;
  readonly #docs: DocsCallTarget;
  readonly #cpuGuard: CpuGuardFactory;
  readonly #limits: ExecuteLimits;
  readonly #maxStackBytes: number;

  constructor(options: QuickJsRunnerOptions) {
    this.#quickjs = options.quickjs;
    this.#docs = options.docs;
    this.#cpuGuard = options.cpuGuard;
    this.#limits = options.limits ?? EXECUTE_LIMITS;
    this.#maxStackBytes = options.maxStackBytes ?? DEFAULT_MAX_STACK_BYTES;
  }

  run(program: PreparedProgram): Promise<SandboxOutcome> {
    return Promise.resolve(this.runSync(program));
  }

  // Host calls are synchronous, so every promise the code creates settles inside
  // executePendingJobs; one still pending afterwards can never settle.
  runSync(program: PreparedProgram): SandboxOutcome {
    const limits = this.#limits;
    const runtime = this.#quickjs.newRuntime();
    runtime.setMaxStackSize(this.#maxStackBytes);
    const guard = this.#cpuGuard(limits.cpuMs);
    runtime.setInterruptHandler(() => guard.shouldInterrupt());
    const vm = runtime.newContext();
    const handles: QuickJSHandle[] = [];
    const keep = (handle: QuickJSHandle): QuickJSHandle => {
      handles.push(handle);
      return handle;
    };
    const overCpu = (): SandboxOutcome => hostFailure('LimitError', `execution used more than ${limits.cpuMs} ms of CPU`);
    let calls = 0;
    try {
      const docsCall = keep(
        vm.newFunction('__docsCall', (nameHandle, argsHandle) => {
          calls += 1;
          return vm.newString(this.#hostCall(vm.getString(nameHandle), vm.getString(argsHandle), calls));
        }),
      );
      vm.setProp(vm.global, '__docsCall', docsCall);
      const drive = keep(vm.unwrapResult(vm.evalCode(harnessScript(sandboxParams(limits)), 'harness.js')));
      // The directive shares line 1 with the function header, so lineOffset stays valid.
      const run = keep(vm.unwrapResult(vm.evalCode(`"use strict"; (${program.functionSource})`, 'user.js')));
      const promise = keep(vm.unwrapResult(vm.callFunction(drive, vm.undefined, run)));
      runtime.executePendingJobs(-1).dispose();
      const state = vm.getPromiseState(promise);
      if (state.type === 'pending') {
        return guard.exceeded ? overCpu() : hostFailure('TimeoutError', 'execution did not finish: it waits on something that never settles');
      }
      if (state.type === 'rejected') {
        keep(state.error);
        return guard.exceeded ? overCpu() : hostFailure('SandboxError', `the harness failed: ${describeValue(vm.dump(state.error))}`);
      }
      keep(state.value);
      const raw: unknown = vm.dump(state.value);
      return guard.exceeded ? overCpu() : parseOutcome(raw);
    } catch (error) {
      return guard.exceeded ? overCpu() : hostFailure('SandboxError', error instanceof Error ? error.message : String(error));
    } finally {
      for (const handle of handles) if (handle.alive) handle.dispose();
      vm.dispose();
      runtime.dispose();
    }
  }

  #hostCall(method: string, argsJson: string, calls: number): string {
    try {
      // The harness counts as well, but agent code shares its global scope; this count holds.
      if (calls > this.#limits.maxDocsCalls) {
        throw new Error(`docs call budget exceeded: at most ${this.#limits.maxDocsCalls} docs calls per execution`);
      }
      const args: unknown = JSON.parse(argsJson);
      const value = this.#docs.call(method, Array.isArray(args) ? args : []);
      return JSON.stringify({ ok: true, value: value ?? null });
    } catch (error) {
      return JSON.stringify({ ok: false, message: error instanceof Error ? error.message : String(error) });
    }
  }
}

// The IIFE takes the host function off the global and returns the driver, so the global
// the agent sees holds no harness names.
function harnessScript(params: SandboxParams): string {
  return [
    '(() => {',
    'const __host = globalThis.__docsCall;',
    'delete globalThis.__docsCall;',
    HARNESS_CORE_SOURCE,
    'const rpc = new Proxy({}, { get: (_t, name) => (...args) => {',
    '  const reply = JSON.parse(__host(String(name), JSON.stringify(args)));',
    '  if (!reply.ok) throw new Error(reply.message);',
    '  return reply.value === null ? undefined : reply.value;',
    '} });',
    `return (run) => __evaluate(run, rpc, ${JSON.stringify(params)});`,
    '})()',
  ].join('\n');
}

function describeValue(value: unknown): string {
  if (typeof value === 'object' && value !== null && 'message' in value && typeof value.message === 'string') return value.message;
  return String(value);
}
