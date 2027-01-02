import { createHash } from 'node:crypto';
import { AuthzConfigError, GLOBAL, resourceKey } from '@spinajs/authz';
import type { ResourceRef } from '@spinajs/authz';
import type { RuleDef } from '../contracts.js';
import { Config } from '@spinajs/configuration';
import { Injectable } from '@spinajs/di';
import { deepFreeze, isValidDate } from '@spinajs/util';

import { RuleStore } from '../contracts.js';

/** One `authz.rbac.rules` entry as configured; AUTHZ_RBAC_CONFIGURATION_SCHEMA checks it. */
type RuleEntry = Omit<RuleDef, 'scope' | 'source' | 'expiresAt'> & { readonly scope?: ResourceRef; readonly source?: string; readonly expiresAt?: Date | string | null };

/** A rule without a scope applies at GLOBAL. */
function rule(entry: RuleEntry, i: number): RuleDef {
  const { id, scope = GLOBAL, source = 'config', expiresAt } = entry;
  return { ...entry, scope, source, expiresAt: expiresAt == null ? expiresAt : expiry(expiresAt, id, i) };
}

// The schema takes an invalid Date, and a text such as 2016-12-31T23:59:60Z that Date does not read. Such a rule would
// count as expired, and a rule that narrows access must not vanish.
function expiry(value: Date | string, id: string, i: number): Date {
  const date = new Date(value);
  if (!isValidDate(date)) throw new AuthzConfigError(`authz.rbac.rules[${i}] (id '${id}'): expiresAt is not a date that can be read`);
  return date;
}

/**
 * Rules from `authz.rbac.rules`; AUTHZ_RBAC_CONFIGURATION_SCHEMA checks their shape at boot and on every
 * `Configuration.set`, the RBAC model checks ladders, roles, permissions and conditions when it compiles them.
 * Registered by its class name; `registerRbacStores` binds it to `RuleStore` when `authz.rbac.stores.rules` names it
 * (the default).
 */
@Injectable()
export class ConfigRuleStore extends RuleStore {
  readonly name = 'ConfigRuleStore';

  @Config('authz.rbac.rules')
  protected Rules: readonly RuleEntry[];

  private loaded?: { readonly raw: readonly RuleEntry[]; readonly rules: readonly RuleDef[]; hash?: string };

  /** Every rule, expired ones included; the model reads them without IO. Parsed again once the configured list is replaced. */
  all(): readonly RuleDef[] {
    const raw = this.Rules;
    if (this.loaded?.raw !== raw) this.loaded = { raw, rules: deepFreeze(raw.map(rule), { skipDates: true }) };
    return this.loaded.rules;
  }

  /** The rules live at `at` whose scope is one of `path`. */
  rulesOn(path: readonly ResourceRef[], at: Date): readonly RuleDef[] {
    const keys = new Set(path.map(resourceKey));
    return this.all().filter((r) => keys.has(resourceKey(r.scope)) && (r.expiresAt == null || r.expiresAt.getTime() > at.getTime()));
  }

  async forPath(path: readonly ResourceRef[], at: Date): Promise<readonly RuleDef[]> {
    return this.rulesOn(path, at);
  }

  async version(): Promise<string> {
    const rules = this.all();
    this.loaded!.hash ??= createHash('sha256').update(JSON.stringify(rules)).digest('hex');
    return this.loaded!.hash;
  }
}
