import '@spinajs/orm-history';
import { DataSubjectResolver } from '@spinajs/audit';
import type { StoredAuditEvent } from '@spinajs/audit';
import { MemoryAuditStore } from '@spinajs/audit/testing';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';

import { AuditExportContributor, NoSubjectPrincipalMatcher, PersonalDataSubjectResolver, PrivacyAuditRecorder, SubjectPrincipalMatcher } from '../../src/audit/index.js';
import { PrivacyListener, SubjectExportContributor } from '../../src/index.js';
import type { BootOptions } from './db.js';

/** What importing the subpath registered in the root container, read before the lines below move it into each app. */
export const registeredOnImport = {
  listener: (DI.getRegisteredTypes(PrivacyListener) ?? []).includes(PrivacyAuditRecorder),
  resolver: (DI.getRegisteredTypes(DataSubjectResolver) ?? []).includes(PersonalDataSubjectResolver),
  contributor: (DI.getRegisteredTypes(SubjectExportContributor) ?? []).includes(AuditExportContributor),
  matcher: (DI.getRegisteredTypes(SubjectPrincipalMatcher) ?? []).includes(NoSubjectPrincipalMatcher),
};

// The import registered these in the root container for every test file of the run; an audit test's boot registers them
// inside its app instead, whose dispose drops them again.
DI.unregister(PrivacyListener, PrivacyAuditRecorder);
DI.unregister(DataSubjectResolver, PersonalDataSubjectResolver);
DI.unregister(SubjectExportContributor, AuditExportContributor);
DI.unregister(SubjectPrincipalMatcher, NoSubjectPrincipalMatcher);

/** The built-in trails `default` and `history` in memory; `security` stays on LogAuditStore. Every model keeps history. */
export function auditOptions(options: { readonly trails?: Readonly<Record<string, object>>; readonly keep?: readonly string[]; readonly reads?: boolean; readonly register?: (container: IContainer) => void } = {}): BootOptions {
  return {
    config: {
      audit: { trails: { default: { store: 'MemoryAuditStore' }, history: { store: 'MemoryAuditStore' }, ...options.trails }, data: { rules: [{ models: '*' }] } },
      privacy: { audit: { keep: options.keep ?? [], reads: options.reads ?? false } },
    },
    register: (container) => {
      MemoryAuditStore.clear();
      container.register(PersonalDataSubjectResolver).as(DataSubjectResolver);
      container.register(PrivacyAuditRecorder).as(PrivacyListener);
      container.register(AuditExportContributor).as(SubjectExportContributor);
      container.register(NoSubjectPrincipalMatcher).as(SubjectPrincipalMatcher);
      options.register?.(container);
    },
  };
}

/** The events of `trail` about the row `type`/`id`, erasure records left out. */
export const eventsOf = (trail: string, type: string, id: string): readonly StoredAuditEvent[] => MemoryAuditStore.events(trail).filter((e) => e.subject?.type === type && e.subject.id === id && e.action !== 'erasure');
