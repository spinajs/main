import 'mocha';
import { expect } from 'chai';
import { Bootstrapper, DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Configuration, ConfigurationSource, FrameworkConfiguration } from '@spinajs/configuration';
import { resetTracing } from '@spinajs/tracing/testing';

import { OtelTracing, OtelTracingBootstrapper } from '../src/index.js';

/** Boots an application whose own bootstrapper, which runs after those of the packages, adds the source of `otel`. */
async function booted(otel: Record<string, unknown>): Promise<IContainer> {
  class AppSource extends ConfigurationSource {
    public get Order(): number {
      return 10;
    }

    public async Load(): Promise<Record<string, unknown>> {
      return { otel };
    }
  }

  /** Leaves out the file sources, which would load the configuration of the whole repository. */
  class AppConfiguration extends FrameworkConfiguration {
    protected loadSources(): void {
      super.loadSources();
      this.Sources = this.Sources.filter((source) => source instanceof AppSource);
    }
  }

  const app = DI.RootContainer.child({ isolateSingletons: true });
  app.register(AppConfiguration).as(Configuration, { replace: true });
  for (const bootstrapper of await app.resolve(Array.ofType(Bootstrapper))) await bootstrapper.bootstrap();
  app.register(AppSource).as(ConfigurationSource);

  await app.resolve(Configuration);
  // Nobody awaits the start that follows the configuration.
  await new Promise((resolve) => setImmediate(resolve));
  return app;
}

describe('importing @spinajs/telemetry-otel', () => {
  let app: IContainer | undefined;

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
    await resetTracing();
  });

  // No span is started in these tests, so nothing is sent.

  it('starts the export after the configuration, with the source a later bootstrapper added', async () => {
    app = await booted({ enabled: true, endpoint: 'http://127.0.0.1:9/v1/traces' });
    expect(app.get(Configuration)?.get('otel.endpoint')).to.eq('http://127.0.0.1:9/v1/traces');
    expect(app.get(OtelTracing)?.active).to.eq(true);
  });

  it('starts the export at once when the configuration is already resolved', async () => {
    app = await booted({ endpoint: 'http://127.0.0.1:9/v1/traces' });
    app.get(Configuration)?.set('otel.enabled', true);
    await app.resolve(OtelTracingBootstrapper).bootstrap();
    expect(app.get(OtelTracing)?.active).to.eq(true);
  });

  it('does not build the service when otel.enabled is false', async () => {
    app = await booted({});
    expect(app.isResolved(OtelTracing)).to.eq(false);
  });

  it('finishes the boot when no exporter can be built for the endpoint', async () => {
    app = await booted({ enabled: true, endpoint: 'http://127.0.0.1:99999/v1/traces' });
    expect(app.get(OtelTracing)?.active).to.eq(false);
  });
});
