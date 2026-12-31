import type { ConfigOrigin } from '@spinajs/configuration-common';

import { isRecord, rawOf, type Unwrap } from './dropped-keys.js';

interface OriginNode {
  /** Unset on a node that only leads to a deeper write. */
  origin?: ConfigOrigin;
  keys: Map<string, OriginNode>;
}

/**
 * Which layer set each key of the configuration tree. Kept beside the tree, not looked up in the layers, because
 * a later set() replaces a whole section. Package and schema defaults are not recorded: a value of the tree without an
 * origin is one.
 */
export class ConfigOrigins {
  private readonly Root: OriginNode = { keys: new Map() };

  constructor(private readonly unwrap: Unwrap) {}

  /** Follows a deep merge of `value` at `path`. The keys above `path` keep their origin. */
  public merge(path: readonly string[], value: unknown, origin: ConfigOrigin): void {
    if (value === null || value === undefined) return;
    this.mark(this.nodeAt(path), value, origin, []);
  }

  /** Follows a write of `value` at `path`, which drops what was below it. */
  public set(path: readonly string[], value: unknown, origin: ConfigOrigin): void {
    const node = this.nodeAt(path);
    node.keys.clear();
    this.mark(node, value, origin, []);
  }

  /** The origin of the value `tree` holds at `path`; undefined when it holds none. Loads no lazy value. */
  public of(tree: unknown, path: readonly string[]): ConfigOrigin | undefined {
    let value = tree;
    let node: OriginNode | undefined = this.Root;
    for (const key of path) {
      const held = rawOf(value, this.unwrap);
      // Anything but a plain object is one value: a path into it answers for the whole.
      if (!isRecord(held)) break;
      value = held[key];
      node = node?.keys.get(key);
    }
    return value === undefined ? undefined : (node?.origin ?? 'default');
  }

  private nodeAt(path: readonly string[]): OriginNode {
    return path.reduce((node, key) => this.childOf(node, key), this.Root);
  }

  private childOf(node: OriginNode, key: string): OriginNode {
    const child: OriginNode = node.keys.get(key) ?? { keys: new Map<string, OriginNode>() };
    node.keys.set(key, child);
    return child;
  }

  private mark(node: OriginNode, value: unknown, origin: ConfigOrigin, above: readonly unknown[]): void {
    node.origin = origin;
    const held = rawOf(value, this.unwrap);
    // A value may hold itself.
    if (!isRecord(held) || above.includes(held)) {
      node.keys.clear();
      return;
    }
    for (const [key, below] of Object.entries(held)) {
      if (below !== undefined) this.mark(this.childOf(node, key), below, origin, [...above, held]);
    }
  }
}
