import 'mocha';
import { expect } from 'chai';
import { DI, IContainer, NewInstance } from '@spinajs/di';
import { Configuration, ConfigurationSource } from '@spinajs/configuration-common';

import { InvalidConfiguration, OptionsSchema, resolveNamedServices } from '../src/index.js';
import { configurationOf, NoSource } from './fixtures.js';

interface ChannelOptions {
  name: string;
  service: string;
  host: string;
  port: number;
}

abstract class Channel {
  public abstract readonly name: string;
}

@NewInstance()
@OptionsSchema({ type: 'object', required: ['host'], properties: { host: { type: 'string' }, port: { type: 'integer', default: 25 } } })
class HostChannel extends Channel {
  public readonly name: string;

  constructor(public readonly Options: ChannelOptions) {
    super();
    this.name = Options.name;
  }
}

class ReplacedChannel extends HostChannel {}

class PlainChannel extends Channel {
  public readonly name = 'plain';
  public readonly Args: unknown[];

  constructor(...args: unknown[]) {
    super();
    this.Args = args;
  }
}

describe('config-listed services with options', () => {
  const containers: IContainer[] = [];

  const child = (parent: IContainer, channels: unknown[]) => {
    const c = parent.child();
    c.register(NoSource).as(ConfigurationSource);
    c.register(configurationOf({ app: { channels } })).as(Configuration);
    containers.push(c);
    return c;
  };

  const channelsIn = async (c: IContainer) => {
    await c.resolve(Configuration);
    return resolveNamedServices(c, 'app.channels', Channel, { lineage: true, keyBy: 'name' });
  };

  const optionsOf = (channel: Channel | undefined) => (channel as HostChannel).Options;

  afterEach(async () => {
    for (const c of containers.splice(0).reverse()) await c.dispose();
  });

  it('builds one class for each entry that names it, with a checked copy of that entry', async () => {
    const c = child(DI.RootContainer, [
      { name: 'sales', service: 'HostChannel', host: 'sales.example' },
      { name: 'help', service: 'HostChannel', host: 'help.example', port: '587' },
    ]);
    c.register(HostChannel).as(Channel);

    const channels = await channelsIn(c);

    expect([...channels.keys()]).to.deep.equal(['sales', 'help']);
    expect(optionsOf(channels.get('sales'))).to.deep.equal({ name: 'sales', service: 'HostChannel', host: 'sales.example', port: 25 });
    expect(optionsOf(channels.get('help'))).to.deep.equal({ name: 'help', service: 'HostChannel', host: 'help.example', port: 587 });
    expect((await c.resolve(Configuration)).get('app.channels.0')).to.deep.equal({ name: 'sales', service: 'HostChannel', host: 'sales.example' });
  });

  it('refuses an entry its class does not accept, with the path of the entry', async () => {
    const c = child(DI.RootContainer, [
      { name: 'sales', service: 'HostChannel', host: 'sales.example' },
      { name: 'help', service: 'HostChannel' },
    ]);
    c.register(HostChannel).as(Channel);

    const error = await channelsIn(c).then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(error).to.be.instanceOf(InvalidConfiguration);
    expect((error as Error).message).to.include('app.channels.1').and.include('host');
  });

  it('takes the class of a parent container and the class that replaces it', async () => {
    const root = child(DI.RootContainer, []);
    root.register(HostChannel).as(Channel);
    const c = child(root, [{ name: 'sales', service: 'HostChannel', host: 'sales.example' }]);
    c.register(PlainChannel).as(Channel);

    expect(optionsOf((await channelsIn(c)).get('sales')).port).to.equal(25);

    c.register(ReplacedChannel).as(HostChannel);
    const replaced = (await channelsIn(c)).get('sales');

    expect(replaced).to.be.instanceOf(ReplacedChannel);
    expect(optionsOf(replaced).port).to.equal(25);
  });

  it('gives nothing of the entry to a class without an options schema, which stays a singleton', async () => {
    const c = child(DI.RootContainer, [{ name: 'plain', service: 'PlainChannel', host: 'ignored.example' }]);
    c.register(PlainChannel).as(Channel);

    const plain = (await channelsIn(c)).get('plain');

    expect((plain as PlainChannel).Args).to.deep.equal([]);
    expect(plain).to.equal(await c.resolveNamed(Channel, 'PlainChannel'));
    expect(plain).to.equal((await channelsIn(c)).get('plain'));
  });
});
