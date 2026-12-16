import { AsyncService } from '@spinajs/di';

export const order: string[] = [];

export class DependencyProbe extends AsyncService {
  public override async resolve(): Promise<void> {
    order.push('dependency');
    await super.resolve();
  }
}

export class FailingProbe extends AsyncService {
  public override resolve(): Promise<void> {
    return Promise.reject(new Error('dependency failed'));
  }
}
