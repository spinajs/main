import type { SandboxOutcome } from './outcome.ts';
import type { PreparedProgram } from './validate-code.ts';

export interface CodeRunner {
  run(program: PreparedProgram): Promise<SandboxOutcome>;
}
