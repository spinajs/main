import { AsyncLocalStorage } from 'node:async_hooks';

/** The step or compensation whose body runs here: a durable call inside it is refused. */
export const stepScope = new AsyncLocalStorage<string>();
