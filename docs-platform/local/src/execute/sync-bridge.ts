import { receiveMessageOnPort, type MessagePort } from 'node:worker_threads';

import type { DocsCallTarget } from '@docs-platform/core/codemode';

import { isDocsReply, isDocsRequest, type DocsReply, type DocsRequest } from './protocol.ts';

// QuickJS host functions must return synchronously, so the worker blocks on a shared counter
// until the main thread has posted the reply, then takes the reply off the port directly.
export function createDocsClient(port: MessagePort, signal: Int32Array, waitMs: number): DocsCallTarget {
  let seq = 0;
  return {
    call(method, args) {
      seq += 1;
      const request: DocsRequest = { seq, method, args: [...args] };
      port.postMessage(request);
      const deadline = Date.now() + waitMs;
      for (;;) {
        // Read the counter before the queue: a reply posted in between changes it and wakes the wait at once.
        const observed = Atomics.load(signal, 0);
        const received = receiveMessageOnPort(port);
        if (received !== undefined) {
          const reply: unknown = received.message;
          if (!isDocsReply(reply) || reply.seq !== seq) continue;
          if (reply.ok) return reply.value;
          throw new Error(reply.message);
        }
        const left = deadline - Date.now();
        if (left <= 0) throw new Error(`docs.${method}: no answer from the docs server within ${waitMs} ms`);
        Atomics.wait(signal, 0, observed, left);
      }
    },
  };
}

export function serveDocsCalls(port: MessagePort, signal: Int32Array, target: () => DocsCallTarget | undefined): void {
  port.on('message', (request: unknown) => {
    if (!isDocsRequest(request)) return;
    let reply: DocsReply;
    try {
      const docs = target();
      if (docs === undefined) throw new Error('no execution is running');
      reply = { seq: request.seq, ok: true, value: docs.call(request.method, request.args) };
    } catch (error) {
      reply = { seq: request.seq, ok: false, message: error instanceof Error ? error.message : String(error) };
    }
    port.postMessage(reply);
    Atomics.add(signal, 0, 1);
    Atomics.notify(signal, 0);
  });
}
