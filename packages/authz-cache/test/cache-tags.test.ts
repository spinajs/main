import 'mocha';
import { expect } from 'chai';
import { ChangeBus, InProcessChangeBus } from '@spinajs/authz';
import { StaticModel, testHost } from '@spinajs/authz-testing';
import { FakeTransport, FakeWire } from '@spinajs/message-bus/testing';

import { MessageBusCacheTags, changeBusTags } from '../src/index.js';
import { Node } from './support/node.js';

/** fs is a child of root; the changes travel on MessageBusChangeBus unless told otherwise. */
class Rendering extends MessageBusCacheTags {
  constructor(private readonly reaches = true) {
    super();
  }

  protected lineage(domain: string): readonly string[] {
    return domain === 'fs' ? ['root', 'fs'] : ['root'];
  }

  protected carried(): boolean {
    return this.reaches;
  }
}

const PLAN_TAGS = ['*', 'model:rbac', 'scope:*', 'subject:user:alice'];

describe('MessageBusCacheTags', () => {
  it('renders every tag under the domain, its ancestors and *', () => {
    expect(new Rendering().render('fs', ['*', 'subject:user:alice'])).to.have.members(['authz:fs:*', 'authz:root:*', 'authz:*:*', 'authz:fs:subject:user:alice', 'authz:root:subject:user:alice', 'authz:*:subject:user:alice']);
  });

  it('pairs with MessageBusChangeBus: a change that concerns the domain and the plan bumps a rendered tag, another does not', () => {
    const rendered = new Set(new Rendering().render('fs', PLAN_TAGS));
    const bumped = (change: { readonly domain?: string; readonly tags: readonly string[] }): string[] => changeBusTags(change).filter((tag) => rendered.has(tag));
    const reaching = [
      { domain: 'fs', tags: ['subject:user:alice'] },
      { domain: 'root', tags: ['role:editor'] },
      { tags: ['policy:p1'] },
      { domain: 'fs', tags: ['scope:project:7'] },
      { domain: 'fs', tags: ['model:rbac'] },
      { domain: 'fs', tags: ['rebac', 'rebac:doc'] },
    ];
    const missing = [
      { domain: 'fs', tags: ['subject:user:bob'] },
      { domain: 'other', tags: ['*'] },
      { domain: 'fs', tags: ['model:abac'] },
    ];

    for (const change of reaching) expect(bumped(change), JSON.stringify(change)).to.not.be.empty;
    for (const change of missing) expect(bumped(change), JSON.stringify(change)).to.be.empty;
  });

  it('renders nothing while the changes do not travel on MessageBusChangeBus', () => {
    expect(new Rendering(false).render('fs', PLAN_TAGS)).to.equal(undefined);
  });
});

describe('MessageBusCacheTags in an authz host', () => {
  const DOMAIN = 'cz';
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

  /** Boots root with `rootBus` and its child `cz` with `bus`, as test/domain.test.ts boots a domain. */
  async function boot(rootBus: ChangeBus, bus: ChangeBus): Promise<void> {
    testHost.registerInRoot(ChangeBus, testHost.instance(rootBus));
    testHost.config().set(['authz', 'domains', DOMAIN], { permissions: { 'file:read': {} }, combine: { default: { algorithm: 'deny-overrides', models: ['m1'] } }, cache: { maxEntries: 0 } });
    const domains = await testHost.domains();
    const container = domains.create(DOMAIN, 'root');
    testHost.activate(container, DOMAIN, new StaticModel({ name: 'm1' }));
    container.register(testHost.instance(bus)).as(ChangeBus);
    await domains.service(DOMAIN);
  }

  const node = (): Node => {
    const made = new Node(new FakeTransport(new FakeWire()));
    nodes.push(made);
    return made;
  };

  it('renders for a domain when it and every ancestor booted with MessageBusChangeBus', async () => {
    const shared = node();
    await boot(shared, shared);

    expect(new MessageBusCacheTags().render(DOMAIN, ['*'])).to.have.members(['authz:root:*', 'authz:cz:*', 'authz:*:*']);
  });

  it('renders nothing, without throwing, for a domain whose service has not booted yet', async () => {
    testHost.registerInRoot(ChangeBus, testHost.instance(node()));
    const domains = await testHost.domains();
    await domains.service('root');
    domains.create(DOMAIN, 'root');

    expect(new MessageBusCacheTags().render(DOMAIN, ['*'])).to.equal(undefined);
  });

  it('renders nothing when the domain or an ancestor rides another bus', async () => {
    await boot(new InProcessChangeBus(), node());

    expect(new MessageBusCacheTags().render(DOMAIN, ['*'])).to.equal(undefined);
    expect(new MessageBusCacheTags().render('root', ['*'])).to.equal(undefined);
  });
});
