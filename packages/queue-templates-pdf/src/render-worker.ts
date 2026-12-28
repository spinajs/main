import { DI } from '@spinajs/di';
import { errorMessage } from '@spinajs/exceptions';
import { unlinkSync } from 'fs';
import { renderPdfToProvider, activeTempFiles } from './render.js';
import { IRenderRequest, WorkerMessage } from './protocol.js';

/**
 * Render worker entrypoint. Forked by {@link RenderPdfJob} with an IPC channel:
 * the parent sends an {@link IRenderRequest}, the worker streams `progress`
 * messages and finishes with `done` or `error`, then exits so its process (and
 * the pooled Chromium) is fully reclaimed.
 */
function send(message: WorkerMessage): void {
  process.send?.(message);
}

process.on('SIGTERM', () => {
  for (const f of activeTempFiles) {
    try {
      unlinkSync(f);
    } catch {
      /* already gone */
    }
  }
  process.exit(1);
});

process.on('message', async (req: IRenderRequest) => {
  try {
    const result = await renderPdfToProvider(req, (m) => send(m));
    send({ type: 'done', result });
    await DI.dispose();
    process.exit(0);
  } catch (err) {
    send({ type: 'error', message: errorMessage(err) });
    try {
      await DI.dispose();
    } catch {
      /* best-effort cleanup on the error path */
    }
    process.exit(1);
  }
});
