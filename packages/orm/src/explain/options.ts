import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration-common';
import type { ExplainOptions } from './types.js';

const CAPTURE_OFF: Readonly<ExplainOptions> = { Enabled: false, SlowQueryMs: 0, MaxPerMinute: 0, CaptureBindings: false };

/** `db.Explain`. Without a resolved Configuration (tooling, bare driver tests) the capture stays off. */
export function explainOptions(): ExplainOptions {
  return DI.get(Configuration)?.get<ExplainOptions>('db.Explain') ?? CAPTURE_OFF;
}
