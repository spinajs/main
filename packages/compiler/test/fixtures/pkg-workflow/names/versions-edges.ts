import { Workflow } from '@spinajs/workflow';

@Workflow('')
export class Empty {
  public async run(): Promise<void> {}
}

@Workflow('bell\u0007')
export class Bell {
  public async run(): Promise<void> {}
}

@Workflow('lone\uD800')
export class Lone {
  public async run(): Promise<void> {}
}

@Workflow(' both', { version: 0 })
export class Both {
  public async run(): Promise<void> {}
}

@Workflow('mmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmm')
export class AtLimit {
  public async run(): Promise<void> {}
}
