import { Workflow } from '../src/api.js';

// The fixture's own decorator, not @spinajs/workflow's: the workflow registry never sees these names.
@Workflow('zero', { version: 0 })
export class OwnZero {
  public async run(): Promise<void> {}
}

@Workflow('padded ')
export class OwnPadded {
  public async run(): Promise<void> {}
}
