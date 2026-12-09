import { Workflow } from '@spinajs/workflow';

@Workflow('zero', { version: 0 })
export class Zero {
  public async run(): Promise<void> {}
}

@Workflow('half', { version: 1.5 })
export class Half {
  public async run(): Promise<void> {}
}

@Workflow('padded ')
export class Padded {
  public async run(): Promise<void> {}
}

@Workflow('nnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnn')
export class TooLong {
  public async run(): Promise<void> {}
}

@Workflow('fine', { version: 2 })
export class Fine {
  public async run(): Promise<void> {}
}
