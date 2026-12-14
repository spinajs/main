import 'mocha';
import { expect } from 'chai';
import { ChangeBus, InProcessChangeBus, pickNamed } from '@spinajs/authz';
import { StaticModel, testHost } from '@spinajs/authz-testing';
import { InProcessTagBus } from '@spinajs/cache';
import { DI } from '@spinajs/di';
import { TagBusChangeBus } from '../src/index.js';
import type { TagTransport } from '../src/index.js';
import { Node, pair } from './support/node.js';

const DOMAIN = 'cz';

describe('TagBusChangeBus in an authz domain', () => {
  const nodes: Node[] = [];

  before(async () => {
    await testHost.installHost();
  });

  after(async () => {
    await testHost.uninstallHost();
  });

  afterEach(async () => {
    for (const node of nodes.splice(0)) await node.dispose();
    await testHost.resetHost();
  });

  async function processes(): Promise<readonly [Node, Node]> {
    const both = await pair(new InProcessTagBus());
    nodes.push(...both);
    return both;
  }

  /** Boots domain `cz` under root with one model, hearing changes through `bus`; root keeps a bus of its own. */
  async function bootDomain(bus: ChangeBus): Promise<StaticModel> {
    testHost.registerInRoot(ChangeBus, testHost.instance(new InProcessChangeBus()));
    testHost.config().set(['authz', 'domains', DOMAIN], {
      permissions: { 'file:read': {} },
      combine: { default: { algorithm: 'deny-overrides', models: ['m1'] } },
      cache: { maxEntries: 0 },
    });
    const domains = await testHost.domains();
    const container = domains.create(DOMAIN, 'root');
    const model = new StaticModel({ name: 'm1' });
    testHost.activate(container, DOMAIN, model);
    container.register(testHost.instance(bus)).as(ChangeBus);
    await domains.service(DOMAIN);
    return model;
  }

  const invalidations = (model: StaticModel): unknown[] => model.calls.filter((call) => call.method === 'invalidate').map((call) => call.args[0]);

  it('is the ChangeBus that authz.bus.service: TagBusChangeBus names', async () => {
    expect(await pickNamed(DI.RootContainer, ChangeBus, 'TagBusChangeBus', 'authz.bus.service', 'test')).to.be.instanceOf(TagBusChangeBus);
  });

  it("hands a change published by another process to the domain's models with its tags as made", async () => {
    const [publisher, receiver] = await processes();
    const model = await bootDomain(receiver);

    await publisher.publish({ domain: DOMAIN, tags: ['role:editor', 'subject:user:alice'], at: new Date() });

    expect(invalidations(model).at(-1)).to.deep.eq(['role:editor', 'subject:user:alice']);
  });

  it('reaches the domain for a change of the domain, of root and of no domain, not for another domain', async () => {
    const [publisher, receiver] = await processes();
    const model = await bootDomain(receiver);
    const before = invalidations(model).length;

    for (const domain of ['other', DOMAIN, 'root', undefined]) {
      await publisher.publish({ domain, tags: [`model:${domain ?? 'none'}`], at: new Date() });
    }

    expect(invalidations(model).slice(before)).to.deep.eq([['model:cz'], ['model:root'], ['model:none']]);
  });

  it('a domain that booted while the tag bus was not listening yet invalidates everything once it listens', async () => {
    let open: () => void = () => undefined;
    const late = new Promise<void>((resolve) => {
      open = resolve;
    });
    class LateNode extends Node {
      protected async transport(): Promise<TagTransport> {
        await late;
        return super.transport();
      }
    }
    const receiver = new LateNode(new InProcessTagBus());
    nodes.push(receiver);
    const model = await bootDomain(receiver);
    const before = invalidations(model).length;

    open();
    await receiver.ready();

    expect(invalidations(model).slice(before)).to.deep.eq([['*']]);
  });
});
