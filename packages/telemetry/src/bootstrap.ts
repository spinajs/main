import { Autoinject, Bootstrapper, Container, Injectable } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Perf, PerfSink } from '@spinajs/log';

import { Metrics } from './metrics.js';
import './schema.js';

/**
 * Wires the telemetry collection layer at startup:
 *
 *  - registers prom-client's default process metrics against the PRIVATE
 *    registry ( never the global default one ), when configured,
 *  - builds the perf sinks and makes the Perf facade read its sink list again.
 */
@Injectable(Bootstrapper)
export class TelemetryBootstrapper extends Bootstrapper {
  @Autoinject(Container)
  protected Container!: IContainer;

  public async bootstrap(): Promise<void> {
    // Not injected: that would load the configuration while the bootstrappers are being resolved, before any of them ran.
    const cfg = await this.Container.resolve(Configuration);

    if (cfg.get<boolean>('telemetry.collectDefaultMetrics')) {
      this.Container.resolve(Metrics).collectDefault();
    }

    // Perf reads the list synchronously, inside the measured call: a sink with an async dependency, or one that cannot
    // be built, has to be resolved here.
    await this.Container.resolve(Array.ofType(PerfSink));
    Perf.refreshSinks();
  }
}
