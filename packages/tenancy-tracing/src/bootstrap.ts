import { Autoinject, Bootstrapper, Container, Injectable } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Tracing } from '@spinajs/tracing';
import type { SpanProcessorHub } from '@spinajs/tracing';

import { TenantSpanProcessor } from './processor.js';

let attachedTo: SpanProcessorHub | undefined;

@Injectable(Bootstrapper)
export class TenantTracingBootstrapper extends Bootstrapper {
  @Autoinject(Container)
  protected Container!: IContainer;

  public bootstrap(): void {
    // Bootstrappers run before Configuration resolves (cli.ts, createTestApp), and the hub needs the tracing options of
    // this container, not of a running app beside it.
    if (this.Container.isResolved(Configuration, false)) {
      this.attachToHub();
      return;
    }
    this.Container.once('di.resolved.Configuration', () => this.attachToHub());
  }

  private attachToHub(): void {
    const { hub } = this.Container.resolve(Tracing).ensure();
    if (!hub || hub === attachedTo) return;
    hub.add(new TenantSpanProcessor(), { enricher: true });
    attachedTo = hub;
  }
}
