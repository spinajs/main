import { Autoinject, Bootstrapper, Container, Injectable } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Log, Logger } from '@spinajs/log';
import { loggableReason } from '@spinajs/util';

import { exportEndpoint } from './export-endpoint.js';
import { OtelTracing } from './tracing.js';

/** Starts the export of an application with `otel.enabled: true`; one that is off does not build the service. */
@Injectable(Bootstrapper)
export class OtelTracingBootstrapper extends Bootstrapper {
  @Logger('otel')
  protected log!: Log;

  @Autoinject(Container)
  protected Container!: IContainer;

  public async bootstrap(): Promise<void> {
    // Not resolved here: a later bootstrapper may still register a configuration source.
    const configuration = this.Container.isResolved(Configuration, false) ? this.Container.get(Configuration) : null;
    if (configuration) {
      await this.startExport(configuration);
      return;
    }
    this.Container.once('di.resolved.Configuration', (_container: unknown, resolved: Configuration) => {
      // A listener has no caller to reject. Not the error object: its message can repeat the endpoint.
      this.startExport(resolved).catch((err: unknown) =>
        this.log.error({ reason: loggableReason(err, exportEndpoint(resolved.get('otel.endpoint'), 'TRACES')) }, 'otel export not started: ${reason}'),
      );
    });
  }

  private async startExport(configuration: Configuration): Promise<void> {
    if (configuration.get<boolean>('otel.enabled')) {
      await this.Container.resolve(OtelTracing);
    }
  }
}
