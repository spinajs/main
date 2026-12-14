import type { AuthzChange } from '@spinajs/authz';
import type { TagBus } from '@spinajs/cache';
import { TagBusChangeBus } from '../../src/index.js';
import type { TagTransport } from '../../src/index.js';

/** One process of a test: a TagBusChangeBus over a tag bus the nodes share, with what it applied to its cache recorded. */
export class Node extends TagBusChangeBus {
  public readonly heard: AuthzChange[] = [];
  public readonly applied: string[] = [];

  constructor(
    private readonly shared: TagBus,
    private failures = 0,
  ) {
    super();
    this.retryMs = 5;
    this.subscribe((change) => this.heard.push(change));
  }

  public ready(): Promise<unknown> {
    return this.connect();
  }

  protected async transport(): Promise<TagTransport> {
    if (this.failures > 0) {
      this.failures -= 1;
      throw new Error('the cache is not started');
    }
    return {
      bus: this.shared,
      apply: async (bumps) => {
        this.applied.push(...bumps.map((bump) => bump.tag));
      },
    };
  }
}

/** Two processes on one tag bus, both listening. */
export async function pair(shared: TagBus): Promise<readonly [Node, Node]> {
  const nodes = [new Node(shared), new Node(shared)] as const;
  await Promise.all(nodes.map((node) => node.ready()));
  // Every start delivers one local '*' (its own test pins it); the other tests start after it.
  for (const node of nodes) node.heard.splice(0);
  return nodes;
}
