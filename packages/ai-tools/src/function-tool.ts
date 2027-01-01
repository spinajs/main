import { recordToolTarget } from './descriptor.js';
import { assertToolName } from './names.js';
import type { AiFunctionTool, AiFunctionToolOptions } from './options.js';

/** Only the name is checked here: `access`, `effect` and `run` are required by the type. */
export function defineAiTool<A, R>(options: AiFunctionToolOptions<A, R>): AiFunctionTool<A, R> {
  assertToolName(options.name);
  const tool: AiFunctionTool<A, R> = Object.freeze({ name: options.name, options: Object.freeze({ ...options }) });
  recordToolTarget(tool.name, tool);
  return tool;
}
