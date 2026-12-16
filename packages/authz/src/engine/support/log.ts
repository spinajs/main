import type { Engine } from '../types.js';

export function logAt(engine: Engine, level: 'error' | 'warn' | 'debug', fields: Record<string, unknown>, template: string): void {
  try {
    engine.log[level]({ domain: engine.domain, ...fields }, template);
  } catch {
    // a broken logger must not change a decision
  }
}
