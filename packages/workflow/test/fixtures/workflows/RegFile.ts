import { Workflow, WorkflowDefinition } from '../../../src/index.js';

/** Loaded only from its directory, by `registry.test.ts`. */
@Workflow('reg-file', { version: 2 })
export class RegFile extends WorkflowDefinition {
  public run(): Promise<void> {
    return Promise.resolve();
  }
}
