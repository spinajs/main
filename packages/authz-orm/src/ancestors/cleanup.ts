import { AuthzAdminBackend, SYSTEM, forgetScopesInTx, pickNamed } from '@spinajs/authz';
import type { ResourceRef } from '@spinajs/authz';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { OrmDriver } from '@spinajs/orm';

import { changeBusOf, domainContainer, ormDomain, recordAudit } from '../host.js';
import { afterCommit } from './commit.js';

export const SYSTEM_REF = Object.freeze({ type: SYSTEM.type, id: SYSTEM.id });
export const RESOURCE_DELETED = 'resource-deleted';
const DELETED = Object.freeze({ actor: SYSTEM, reason: RESOURCE_DELETED });

/** The name `authz.admin.backend` gives; the default is the admin's (packages/authz/src/admin/config.ts:17). */
export function adminBackendName(): string {
  const v = DI.get(Configuration)?.get<unknown>(['authz', 'admin', 'backend']);
  return typeof v === 'string' && v !== '' ? v : 'MemoryAuthzAdminBackend';
}

/** Whether a delete's observer forgets the deleted rows' grants inside the delete's own transaction, not after its commit. */
export function forgetsInDeleteTransaction(): boolean {
  return adminBackendName() === 'DbAuthzAdminBackend';
}

function publishAndAudit(domain: string, deleted: readonly ResourceRef[], tags: readonly string[]): Promise<void> {
  return (async () => {
    const bus = await changeBusOf(domain);
    await bus?.publish(Object.freeze({ domain, tags: Object.freeze([...tags]), actor: SYSTEM_REF, at: new Date() }));
    for (const resource of deleted) recordAudit(domain, { kind: 'system', principal: SYSTEM_REF, resource, reason: RESOURCE_DELETED });
  })();
}

/**
 * Design §6.4 steps 3–4, placed by overview decision 20. With DbAuthzAdminBackend the stores write in the
 * statement's transaction (H22's one framework-owned exception) and bump authz_version themselves; any other
 * backend cannot join an ORM transaction, so its forget runs after the commit in its own, best effort.
 */
export async function cleanupDeleted(driver: OrmDriver, deleted: readonly ResourceRef[]): Promise<void> {
  if (deleted.length === 0) return;
  const domain = ormDomain();
  const container = domainContainer(domain);
  if (forgetsInDeleteTransaction()) {
    const { tags } = await forgetScopesInTx(container, deleted, { driver }, DELETED);
    await afterCommit(driver, 'publishing the change', () => publishAndAudit(domain, deleted, tags));
    return;
  }
  const backendName = adminBackendName();
  await afterCommit(driver, `forgetting the deleted scopes through ${backendName}`, async () => {
    const backend = await pickNamed(container, AuthzAdminBackend, backendName, 'authz.admin.backend', 'authz-orm');
    const { tags } = await backend.transaction(domain, async (tx) => {
      const out = await forgetScopesInTx(container, deleted, tx, DELETED);
      await backend.bumpVersion(domain, tx);
      return out;
    });
    await publishAndAudit(domain, deleted, tags);
  });
}
