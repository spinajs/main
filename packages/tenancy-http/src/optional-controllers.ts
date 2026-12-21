import { AsyncService, Autoinject, DI, Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { RouteIndex } from '@spinajs/http';
import type { IController } from '@spinajs/http';
import { Log, Logger } from '@spinajs/log';
import { TENANCY_DEFAULTS } from '@spinajs/tenancy';

/** `tenancy.http.optionalControllers`: which controllers it lists, and a warning at start for a name that lists none. */
@Injectable()
export class OptionalControllers extends AsyncService {
  @Logger('tenancy')
  protected Log: Log;

  @Config('tenancy.http.optionalControllers', { defaultValue: TENANCY_DEFAULTS.http.optionalControllers })
  protected Names: readonly string[];

  @Autoinject(RouteIndex)
  protected Routes: RouteIndex;

  public async resolve(): Promise<void> {
    await super.resolve();
    // The first route resolves this service, before the other controllers are mounted.
    DI.RootContainer.once('http.server.listening', this.warnUnknown);
  }

  public async dispose(): Promise<void> {
    DI.RootContainer.removeListener('http.server.listening', this.warnUnknown);
    await super.dispose();
  }

  public lists(controller: IController): boolean {
    return this.Names.includes(controller.constructor.name);
  }

  private readonly warnUnknown = (): void => {
    const mounted = new Set(this.Routes.all().map((m) => m.controller.constructor.name));
    for (const controller of new Set(this.Names)) {
      if (mounted.has(controller)) continue;
      this.Log.warn({ controller }, 'tenancy.http.optionalControllers lists ${controller}, but no mounted controller has that class name: its routes keep requiring a tenant');
    }
  };
}
