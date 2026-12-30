import 'mocha';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect } from 'chai';
import { DI, NewInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import config from '../src/config/otel.js';
import { OtelTracing } from '../src/tracing.js';
import { setField } from './tracing.test.js';

const DEFAULT_ENDPOINT = 'https://otel.highlight.io:4318/v1/traces';
const VARIABLES = ['OTEL_EXPORTER_OTLP_ENDPOINT', 'OTEL_EXPORTER_OTLP_TRACES_ENDPOINT', 'OTEL_EXPORTER_OTLP_HEADERS', 'OTEL_EXPORTER_OTLP_TRACES_HEADERS'];

@NewInstance()
class Tracing extends OtelTracing {
  public readonly warnings: unknown[][] = [];
  public readonly infos: unknown[][] = [];

  /** The endpoint a subclass passes to its own exporter. */
  public get used(): string {
    return this.endpoint;
  }
}

const containers: IContainer[] = [];

/** The service of an application with the shipped configuration, switched on once the log is replaced. */
async function makeTracing(configured?: string): Promise<Tracing> {
  class AppConfiguration extends FrameworkConfiguration {
    protected loadSources(): void {
      this.Sources = [];
    }

    protected onLoad(): unknown {
      return { otel: { ...config.otel, ...(configured && { endpoint: configured }) } };
    }
  }
  const container = DI.RootContainer.child();
  containers.push(container);
  container.register(AppConfiguration).as(Configuration);
  await container.resolve(Configuration);
  const tracing = await container.resolve(Tracing);
  setField(tracing, 'log', {
    info: (...args: unknown[]) => void tracing.infos.push(args),
    warn: (...args: unknown[]) => void tracing.warnings.push(args),
  });
  setField(tracing, 'enabled', true);
  return tracing;
}

describe('OtelTracing endpoint', () => {
  const saved = new Map<string, string | undefined>();

  beforeEach(() => {
    for (const name of VARIABLES) {
      saved.set(name, process.env[name]);
      Reflect.deleteProperty(process.env, name);
    }
  });

  afterEach(async () => {
    for (const container of containers.splice(0)) await container.dispose();
    for (const [name, value] of saved) {
      if (value === undefined) Reflect.deleteProperty(process.env, name);
      else process.env[name] = value;
    }
  });

  it('exports to the collector of OTEL_EXPORTER_OTLP_ENDPOINT when otel.endpoint is not set', async () => {
    const paths: Array<string | undefined> = [];
    const server = createServer((req, res) => {
      paths.push(req.url);
      req.resume();
      req.on('end', () => res.writeHead(200, { 'content-type': 'application/json' }).end('{}'));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = `http://user:planted-secret@127.0.0.1:${port}`;
    const tracing = await makeTracing();
    try {
      expect(tracing.used).to.eq(undefined);
      tracing.start();
      await tracing.withSpan('unit.op', {}, async () => 1);
      await tracing.flush();
      expect(paths).to.deep.eq(['/v1/traces']);
      expect(tracing.warnings).to.deep.eq([]);
      expect(tracing.infos).to.have.length(1);
      expect(JSON.stringify(tracing.infos)).to.not.contain('planted-secret');
    } finally {
      await tracing.dispose();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('leaves the endpoint to the variables, also to one set after the import, and otel.endpoint wins over them', async () => {
    const tracing = await makeTracing();
    expect(tracing.used).to.eq(DEFAULT_ENDPOINT);
    process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT = 'http://127.0.0.1:9/v1/traces';
    expect(tracing.used).to.eq(undefined);
    expect((await makeTracing(DEFAULT_ENDPOINT)).used).to.eq(DEFAULT_ENDPOINT);
    expect((await makeTracing('http://127.0.0.1:7/v1/traces')).used).to.eq('http://127.0.0.1:7/v1/traces');
  });

  it('keeps the default endpoint when only a headers variable is set', async () => {
    process.env.OTEL_EXPORTER_OTLP_HEADERS = 'x-project=1';
    process.env.OTEL_EXPORTER_OTLP_TRACES_HEADERS = 'x-project=1';
    expect((await makeTracing()).used).to.eq(DEFAULT_ENDPOINT);
  });

  // No span is started below, so nothing is sent.

  it('warns with the default endpoint when nothing names one, once for each start', async () => {
    const tracing = await makeTracing();
    tracing.start();
    tracing.start();
    expect(tracing.warnings).to.have.length(1);
    expect(tracing.warnings[0][0]).to.deep.eq({ endpoint: DEFAULT_ENDPOINT });
    await tracing.dispose();
  });

  it('does not warn when otel.endpoint is set, also to the default, or when a processor is passed', async () => {
    const configured = await makeTracing(DEFAULT_ENDPOINT);
    configured.start();
    const overridden = await makeTracing();
    overridden.start(new SimpleSpanProcessor(new InMemorySpanExporter()));
    expect([...configured.warnings, ...overridden.warnings]).to.deep.eq([]);
    await configured.dispose();
    await overridden.dispose();
  });

  it('does not warn for a subclass with an endpoint of its own', async () => {
    const tracing = await makeTracing();
    setField(tracing, 'endpoint', 'http://127.0.0.1:9/v1/traces');
    tracing.start();
    expect(tracing.warnings).to.deep.eq([]);
    await tracing.dispose();
  });

  it('ships no endpoint in the default configuration, so that an unset key can be told from a set one', () => {
    expect(config.otel).to.not.have.property('endpoint');
  });
});
