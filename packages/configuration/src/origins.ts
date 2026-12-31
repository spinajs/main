import type { ConfigOrigin } from '@spinajs/configuration-common';
import _ from 'lodash';

import type { Unwrap } from './dropped-keys.js';

interface OriginNode {
  origin: ConfigOrigin;
  keys: Map<string, OriginNode>;
}

const isRecord = (value: unknown): value is Record<string, unknown> => _.isPlainObject(value);

/**
 * Which layer set each key of the configuration tree. Kept beside the tree, not looked up in the layers: a later set()
 * replaces a whole section, and merge() writes into the objects it was given. Package and schema defaults are not
 * recorded: a value of the tree without an origin is one.
 */
export class ConfigOrigins {
  private readonly Root: OriginNode = { origin: 'default', keys: new Map() };

  constructor(private readonly unwrap: Unwrap) {}

  /** Follows a deep merge of `value` at `path`. The keys above `path` keep their origin. */
  public merge(path: readonly string[], value: unknown, origin: ConfigOrigin): void {
    if (value === null || value === undefined) return;
    this.mark(this.nodeAt(path, origin), value, origin, []);
  }

  /** Follows a write of `value` at `path`, which drops what was below it. */
  public set(path: readonly string[], value: unknown, origin: ConfigOrigin): void {
    const node = this.nodeAt(path, origin);
    node.keys.clear();
    this.mark(node, value, origin, []);
  }

  /** The origin of the value `tree` holds at `path`; undefined when it holds none. Loads no lazy value. */
  public of(tree: unknown, path: readonly string[]): ConfigOrigin | undefined {
    let value = tree;
    let node: OriginNode | undefined = this.Root;
    for (const key of path) {
      const held = this.rawOf(value);
      if (!isRecord(held)) {
        if (typeof held !== 'object' || held === null) return undefined;
        // An array, a lazy value or another instance is one value: a path into it answers for the whole.
        break;
      }
      value = held[key];
      node = node?.keys.get(key);
    }
    return value === undefined ? undefined : (node?.origin ?? 'default');
  }

  private rawOf(value: unknown): unknown {
    return typeof value === 'object' && value !== null ? this.unwrap(value) : value;
  }

  private nodeAt(path: readonly string[], origin: ConfigOrigin): OriginNode {
    return path.reduce((node, key) => this.childOf(node, key, origin), this.Root);
  }

  private childOf(node: OriginNode, key: string, origin: ConfigOrigin): OriginNode {
    const child = node.keys.get(key) ?? { origin, keys: new Map<string, OriginNode>() };
    node.keys.set(key, child);
    return child;
  }

  private mark(node: OriginNode, value: unknown, origin: ConfigOrigin, above: readonly unknown[]): void {
    node.origin = origin;
    const held = this.rawOf(value);
    // A value may hold itself.
    if (!isRecord(held) || above.includes(held)) {
      node.keys.clear();
      return;
    }
    for (const [key, below] of Object.entries(held)) {
      if (below !== undefined) this.mark(this.childOf(node, key, origin), below, origin, [...above, held]);
    }
  }
}
