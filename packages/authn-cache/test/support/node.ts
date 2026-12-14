import type { CredentialChange } from '@spinajs/authn/contracts';
import type { TagBus, TagBump } from '@spinajs/cache';
import { InProcessTagBus } from '@spinajs/cache';
import { TagBusCredentialChangeBus } from '../../src/index.js';
import type { TagTransport } from '../../src/index.js';

/** One process of a test: a bus over a tag bus the nodes share, with what it heard, applied and reported recorded. */
export class Node extends TagBusCredentialChangeBus {
  public readonly heard: CredentialChange[] = [];
  public readonly applied: string[] = [];
  public readonly reports: string[] = [];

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

  protected transport(): Promise<TagTransport> {
    if (this.failures > 0) {
      this.failures -= 1;
      return Promise.reject(new Error('the cache is not started'));
    }
    return Promise.resolve({
      bus: this.shared,
      apply: (bumps: readonly TagBump[]) => {
        this.applied.push(...bumps.map((bump) => bump.tag));
        return Promise.resolve();
      },
    });
  }

  protected report(error: unknown, message: string): void {
    this.reports.push(`${message}: ${error instanceof Error ? error.message : 'not an Error'}`);
  }
}

/** Two processes on one tag bus, both listening; what they heard while connecting is forgotten. */
export async function pair(shared: TagBus): Promise<readonly [Node, Node]> {
  const nodes = [new Node(shared), new Node(shared)] as const;
  await Promise.all(nodes.map((node) => node.ready()));
  for (const node of nodes) node.heard.splice(0);
  return nodes;
}

/** A tag bus that can lose deliveries: the test reports the gap. */
export class GapBus extends InProcessTagBus {
  public readonly gaps = new Set<() => void>();

  public onGap(fn: () => void): () => void {
    this.gaps.add(fn);
    return () => {
      this.gaps.delete(fn);
    };
  }

  public gap(): void {
    for (const fn of [...this.gaps]) fn();
  }
}
