import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Runs a function outside every request, transaction and trace. A timer or an unawaited promise keeps the async context
 * of the code that started it, so a background loop wraps its callback in this. Taken at import, before any of them.
 */
export const inRootContext = AsyncLocalStorage.snapshot();
