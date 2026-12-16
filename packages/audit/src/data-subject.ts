import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';

import type { AuditInput } from './contracts.js';
import { AUDIT_WIDTHS } from './contracts.js';

/** Names the person an event is about (`<subject type>:<id>`, at most AUDIT_WIDTHS.data_subject); `@spinajs/privacy/audit` registers one. */
export abstract class DataSubjectResolver {
  /** Undefined: the event is about no known person. Called with the unmasked input; must not throw for an unknown subject type. */
  abstract of(input: AuditInput): string | undefined;
}

/** The resolvers registered in the lineage of `container`, in registration order. */
export function dataSubjectResolvers(container: IContainer): readonly DataSubjectResolver[] {
  return container.hasRegistered(DataSubjectResolver) ? container.resolve(Array.ofType(DataSubjectResolver)) : [];
}

/** The first answer of `resolvers` that is not undefined or empty, cut to the column width. */
export function firstDataSubject(resolvers: readonly DataSubjectResolver[], input: AuditInput): string | undefined {
  for (const resolver of resolvers) {
    const found = resolver.of(input);
    if (found !== undefined && found !== '') return found.slice(0, AUDIT_WIDTHS.data_subject);
  }
  return undefined;
}

/** Every registered resolver in the lineage of `container`, in registration order; the first answer wins. */
export function dataSubjectOf(input: AuditInput, container: IContainer = DI.RootContainer): string | undefined {
  return firstDataSubject(dataSubjectResolvers(container), input);
}
