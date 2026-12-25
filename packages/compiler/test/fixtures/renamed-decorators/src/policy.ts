import { BasePolicy } from '@spinajs/http';

export class OwnerPolicy extends BasePolicy {
  public isEnabled(): boolean { return true; }
  public async execute(): Promise<void> {}
}
