import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI, IContainer, PerInstanceCheck } from '@spinajs/di';
import { expect } from 'chai';

import { IQueueConnectionOptions, QueueClient } from '../src/index.js';

@PerInstanceCheck()
class NamedClient extends QueueClient {
  public async dispose(): Promise<void> {
    this.Disposing = true;
  }

  public async emit(): Promise<void> {}

  public async subscribe(): Promise<void> {}

  public unsubscribe(): void {}
}

class AppConf extends FrameworkConfiguration {
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): unknown {
    return { app: { name: 'billing' }, logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] } };
  }
}

describe('QueueClient in a container', function () {
  this.timeout(15000);

  let container: IContainer;

  const client = (options: Partial<IQueueConnectionOptions>): Promise<NamedClient> => Promise.resolve(container.resolve(NamedClient, [{ service: 'NamedClient', name: 'jobs', ...options }]));

  beforeEach(async () => {
    container = DI.child({ isolateSingletons: true });
    container.register(AppConf).as(Configuration);
    const configuration = await container.resolve(Configuration);
    configuration.set('process.env.APP_ENV', 'production');
  });

  afterEach(() => container.dispose());

  it('is one for each name, and a new one after it was disposed', async () => {
    const first = await client({});
    expect(await client({})).to.equal(first);

    await first.dispose();
    const second = await client({});

    expect(second).to.not.equal(first);
    expect(await client({})).to.equal(second);
  });

  it('has the ClientId <app.name>-<APP_ENV>-<name> of the configuration of its own container', async () => {
    expect((await client({})).ClientId).to.equal('billing-production-jobs');
  });

  it('has the clientId of the entry as ClientId when there is one', async () => {
    expect((await client({ clientId: 'replica-1' })).ClientId).to.equal('replica-1');
  });

  it('has a ClientId that can still be read after the container was disposed', async () => {
    const named = await client({});
    const before = named.ClientId;
    await container.dispose();

    expect(named.ClientId).to.equal(before);
  });
});
