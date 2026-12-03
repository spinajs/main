import { MessageChannel, Worker } from 'node:worker_threads';

import {
  EXECUTE_LIMITS,
  hostFailure,
  parseOutcome,
  type CodeRunner,
  type DocsCallTarget,
  type ExecuteLimits,
  type PreparedProgram,
  type SandboxOutcome,
} from '@docs-platform/core/codemode';

import { isWorkerMessage, type RunRequest, type WorkerSetup } from './protocol.ts';
import { serveDocsCalls } from './sync-bridge.ts';

export interface ExecuteHostOptions {
  limits: ExecuteLimits;
  maxConcurrent: number;
  maxQueued: number;
  maxMemoryBytes: number;
  /** Pages a run touched in the sandbox memory stay resident, so a worker idle this long is stopped. */
  idleWorkerMs: number;
  maxStackBytes: number;
}

const MiB = 1024 * 1024;

export const DEFAULT_EXECUTE_HOST_OPTIONS: Readonly<ExecuteHostOptions> = {
  limits: EXECUTE_LIMITS,
  maxConcurrent: 2,
  maxQueued: 8,
  maxMemoryBytes: 128 * MiB,
  idleWorkerMs: 60_000,
  maxStackBytes: 512 * 1024,
};

const WORKER_URL = new URL(import.meta.url.endsWith('.ts') ? './worker-entry.ts' : './worker-entry.js', import.meta.url);

type SlotResult = { kind: 'outcome'; outcome: unknown } | { kind: 'failed'; message: string };

class WorkerSlot {
  readonly worker: Worker;
  readonly ready: Promise<void>;
  docs: DocsCallTarget | undefined;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
  #nextId = 0;
  #pending: { id: number; settle: (result: SlotResult) => void } | undefined;
  #failure: string | undefined;

  constructor(options: ExecuteHostOptions) {
    const { port1, port2 } = new MessageChannel();
    const signal = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
    serveDocsCalls(port1, new Int32Array(signal), () => this.docs);
    port1.unref();
    const setup: WorkerSetup = {
      docsPort: port2,
      signal,
      maxMemoryBytes: options.maxMemoryBytes,
      maxStackBytes: options.maxStackBytes,
    };
    this.worker = new Worker(WORKER_URL, {
      workerData: setup,
      transferList: [port2],
      env: {},
      execArgv: [],
      // On stdio the parent's stdout is the MCP channel: worker output must never reach it.
      stdout: true,
      stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16 },
    });
    this.worker.stdout.resume();
    this.worker.stderr.on('data', (chunk: Buffer) => process.stderr.write(chunk));
    this.worker.unref();
    this.ready = new Promise<void>((resolve, reject) => {
      const fail = (message: string): void => {
        this.#failure ??= message;
        reject(new Error(message));
        const pending = this.#pending;
        this.#pending = undefined;
        pending?.settle({ kind: 'failed', message });
      };
      this.worker.on('message', (message: unknown) => {
        if (!isWorkerMessage(message)) return;
        if (message.kind === 'ready') {
          resolve();
          return;
        }
        const pending = this.#pending;
        if (pending?.id !== message.id) return;
        this.#pending = undefined;
        pending.settle({ kind: 'outcome', outcome: message.outcome });
      });
      this.worker.on('error', (error: Error) => {
        fail(`the execute worker failed: ${error.message}`);
      });
      this.worker.on('exit', (code: number) => {
        fail(`the execute worker exited with code ${code}`);
      });
    });
    // Callers await `ready` and see the failure; this only keeps an unawaited one from being unhandled.
    void this.ready.catch(() => undefined);
  }

  get alive(): boolean {
    return this.#failure === undefined;
  }

  run(program: PreparedProgram, limits: ExecuteLimits): Promise<SlotResult> {
    if (this.#failure !== undefined) return Promise.resolve({ kind: 'failed', message: this.#failure });
    this.#nextId += 1;
    const id = this.#nextId;
    return new Promise<SlotResult>((settle) => {
      this.#pending = { id, settle };
      const request: RunRequest = { kind: 'run', id, program, limits };
      this.worker.postMessage(request);
    });
  }

  async terminate(): Promise<void> {
    await this.worker.terminate().catch(() => undefined);
  }
}

export class ExecuteHost {
  readonly limits: ExecuteLimits;
  readonly #options: ExecuteHostOptions;
  readonly #idle: WorkerSlot[] = [];
  readonly #slots = new Set<WorkerSlot>();
  /** Called with true when a finishing run hands over its permit, with false on close. */
  readonly #waiting: ((granted: boolean) => void)[] = [];
  #running = 0;
  #closed = false;

  constructor(options: Partial<ExecuteHostOptions> = {}) {
    this.#options = { ...DEFAULT_EXECUTE_HOST_OPTIONS, ...options };
    this.limits = this.#options.limits;
  }

  /** Running and idle workers. */
  get workerCount(): number {
    return this.#slots.size;
  }

  runnerFor(docs: DocsCallTarget): CodeRunner {
    return { run: (program) => this.#run(program, docs) };
  }

  async close(): Promise<void> {
    this.#closed = true;
    for (const wake of this.#waiting.splice(0)) wake(false);
    await Promise.all([...this.#slots].map((slot) => this.#discard(slot)));
  }

  async #run(program: PreparedProgram, docs: DocsCallTarget): Promise<SandboxOutcome> {
    if (this.#closed) return closedFailure();
    if (this.#running < this.#options.maxConcurrent) {
      this.#running += 1;
    } else if (this.#waiting.length < this.#options.maxQueued) {
      const granted = await new Promise<boolean>((resolve) => this.#waiting.push(resolve));
      if (!granted) return closedFailure();
    } else {
      const { maxConcurrent, maxQueued } = this.#options;
      return hostFailure(
        'BusyError',
        `too many execute calls: ${maxConcurrent} run at once and ${maxQueued} may wait; retry when one has finished`,
      );
    }
    try {
      return await this.#runOnSlot(program, docs);
    } finally {
      this.#release();
    }
  }

  #release(): void {
    const next = this.#waiting.shift();
    if (next) next(true);
    else this.#running -= 1;
  }

  async #runOnSlot(program: PreparedProgram, docs: DocsCallTarget): Promise<SandboxOutcome> {
    const slot = this.#idle.pop() ?? this.#spawn();
    clearTimeout(slot.idleTimer);
    try {
      await slot.ready;
    } catch (error) {
      void this.#discard(slot);
      return hostFailure('SandboxError', error instanceof Error ? error.message : String(error));
    }
    slot.docs = docs;
    const { wallMs } = this.#options.limits;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => {
        resolve('timeout');
      }, wallMs);
    });
    const result = await Promise.race([slot.run(program, this.#options.limits), timeout]);
    clearTimeout(timer);
    slot.docs = undefined;
    if (result === 'timeout') {
      void this.#discard(slot);
      return hostFailure('TimeoutError', `execution did not finish within ${wallMs} ms`);
    }
    if (result.kind === 'failed') {
      void this.#discard(slot);
      return hostFailure('SandboxError', result.message);
    }
    if (slot.alive) this.#park(slot);
    else void this.#discard(slot);
    return parseOutcome(result.outcome);
  }

  #park(slot: WorkerSlot): void {
    slot.idleTimer = setTimeout(() => {
      void this.#discard(slot);
    }, this.#options.idleWorkerMs);
    slot.idleTimer.unref();
    this.#idle.push(slot);
  }

  #spawn(): WorkerSlot {
    const slot = new WorkerSlot(this.#options);
    this.#slots.add(slot);
    return slot;
  }

  async #discard(slot: WorkerSlot): Promise<void> {
    clearTimeout(slot.idleTimer);
    this.#slots.delete(slot);
    const index = this.#idle.indexOf(slot);
    if (index !== -1) this.#idle.splice(index, 1);
    await slot.terminate();
  }
}

function closedFailure(): SandboxOutcome {
  return hostFailure('SandboxError', 'execute is shutting down');
}
