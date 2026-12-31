import { AuthzConfigError } from '@spinajs/authz';
import type { ChangeKind } from '@spinajs/authz';
import type { IContainer } from '@spinajs/di';

import type { KindLayout } from './layout.js';
import { RowAttributeContributors, RowContributors, RowSplicers } from './tokens.js';

export interface RowParts {
  readonly contributors: readonly RowContributors[];
  readonly splicers: readonly RowSplicers[];
  readonly attributes: RowAttributeContributors | undefined;
  readonly layouts: ReadonlyMap<ChangeKind, KindLayout>;
}

/** The row parts registered in `container`, read per replay. One part per kind: two would answer for the same rows. */
export async function rowParts(container: IContainer): Promise<RowParts> {
  // Typed as lists, yet DI answers a promise when a registered part has a dependency that resolves asynchronously.
  const [contributors, splicers, attributes] = await Promise.all([container.resolve(Array.ofType(RowContributors)), container.resolve(Array.ofType(RowSplicers)), container.resolve(Array.ofType(RowAttributeContributors))]);
  const layouts = new Map<ChangeKind, KindLayout>();
  for (const part of [...contributors, ...splicers, ...attributes]) {
    if (layouts.has(part.kind)) throw new AuthzConfigError(`authz-replay: two row parts are registered for the ${part.kind} kind`);
    layouts.set(part.kind, part.layout);
  }
  return { contributors, splicers, attributes: attributes.at(0), layouts };
}
