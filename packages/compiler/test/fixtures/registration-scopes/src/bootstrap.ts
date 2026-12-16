import { DI, Injectable, Bootstrapper } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { AuditedItemsController, ItemsController } from './controllers.js';

export class BeforeReturn {}
export class AfterReturn {}
export class InCallback {}
export class AfterCallback {}

@Injectable(Bootstrapper)
export class EarlyReturnBootstrapper extends Bootstrapper {
  @Config('scopes.enabled') protected enabled: boolean;
  public bootstrap(): void {
    DI.register(BeforeReturn).asSelf();
    if (!this.enabled) return;
    DI.register(AfterReturn).asSelf();
  }
}

@Injectable(Bootstrapper)
export class CallbackBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    [1].forEach(() => {
      DI.register(InCallback).asSelf();
      return;
    });
    DI.register(AfterCallback).asSelf();
  }
}

export class InFactory {}

export function plugin(): void {
  @Injectable(Bootstrapper)
  class FactoryBootstrapper extends Bootstrapper {
    public bootstrap(): void {
      DI.register(InFactory).asSelf();
    }
  }
  void FactoryBootstrapper;
}

@Injectable(Bootstrapper)
export class OverrideBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    DI.register(AuditedItemsController).as(ItemsController);
  }
}
