import { parentPort, workerData } from 'node:worker_threads';

import variant from '@jitl/quickjs-wasmfile-release-sync';
import { QuickJsRunner, cpuClockGuard, loadQuickJs } from '@docs-platform/core/codemode';

import { isRunRequest, isWorkerSetup, type WorkerMessage } from './protocol.ts';
import { createDocsClient } from './sync-bridge.ts';

if (parentPort === null || !isWorkerSetup(workerData)) throw new Error('the execute worker was started without its setup data');

const port = parentPort;
const setup = workerData;
const { quickjs, memory } = await loadQuickJs(variant, { maxMemoryBytes: setup.maxMemoryBytes });
const signal = new Int32Array(setup.signal);
// Thread CPU, so time spent blocked on docs calls does not count against the code.
const cpuGuard = cpuClockGuard(() => {
  const usage = process.threadCpuUsage();
  return (usage.user + usage.system) / 1000;
});

port.on('message', (message: unknown) => {
  if (!isRunRequest(message)) return;
  const runner = new QuickJsRunner({
    quickjs,
    // The main thread owns the wall-time limit; the extra second makes it fire first.
    docs: createDocsClient(setup.docsPort, signal, message.limits.wallMs + 1_000),
    cpuGuard,
    limits: message.limits,
    maxStackBytes: setup.maxStackBytes,
  });
  const reply: WorkerMessage = { kind: 'outcome', id: message.id, outcome: runner.runSync(message.program), memoryBytes: memory.buffer.byteLength };
  port.postMessage(reply);
});

const ready: WorkerMessage = { kind: 'ready' };
port.postMessage(ready);
