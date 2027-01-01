import { AsyncLocalStorage } from 'node:async_hooks';

import { AuthzConfigError, SYSTEM, authz, coversNothing, currentPrincipal, requestScope, resolveDelegation } from '@spinajs/authz';
import type { AuthorizationModel, Delegation, Principal } from '@spinajs/authz';
import { Configuration } from '@spinajs/configuration';
import { DI, Injectable } from '@spinajs/di';
import { ConnectionSessionSettings } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { isDefined } from '@spinajs/util';

import { domainConfig, ormDomain } from '../host.js';
import { RlsSubjectKeys } from '../plan/index.js';
import { RLS_SETTINGS } from './sql.js';

const SESSION_MEMO = 'authz-orm:rls-session';

/** `authz.orm.rls.session: true` turns the session on; generated policies show no row without it. */
export const rlsSessionEnabled = (): boolean | undefined => DI.get(Configuration)?.get<boolean>(['authz', 'orm', 'rls', 'session']);

const isSystem = (p: Principal): boolean => p.type === SYSTEM.type && p.id === SYSTEM.id;

function subjectKeySources(): ReadonlyMap<string, RlsSubjectKeys> {
  const list = ((DI.resolve(Array.ofType(RlsSubjectKeys)) as unknown as RlsSubjectKeys[] | undefined) ?? []).filter((s) => s instanceof RlsSubjectKeys);
  return new Map(list.map((s) => [s.model, s]));
}

type Party = Pick<Delegation, 'principal' | 'actor'>;

/**
 * Whose rights the policies apply: first the party whose permits and denies count (under `inherit` the delegate, with
 * the agent as its actor), then every `intersect` delegate, whose denies count. None where the engine refuses the
 * delegation or a ceiling covers nothing; a chain too deep is not thrown, since that would fail every statement on the
 * connection.
 */
function partiesOf(principal: Principal): readonly Party[] {
  if (!isDefined(principal.onBehalfOf) && !isDefined(principal.ceiling)) return [{ principal }];
  const parties: Party[] = [];
  let hops = domainConfig(ormDomain()).engine.maxDelegation;
  try {
    for (let next: Principal | undefined = principal; next !== undefined; ) {
      const d = resolveDelegation(next, undefined, hops);
      if (d.denial !== undefined || d.ceilings.some((c) => coversNothing(c, new Date()))) return [];
      parties.push(d);
      hops -= d.hopsUsed;
      next = d.intersect;
    }
  } catch (e) {
    if (e instanceof AuthzConfigError) return [];
    throw e;
  }
  return parties;
}

const denyKeysOf = async (source: RlsSubjectKeys, model: AuthorizationModel, { principal, actor }: Party): Promise<readonly string[]> => (await source.denyKeys?.(model, principal, actor)) ?? source.keys(model, principal, actor);

/**
 * The settings the generated row level security reads, per transaction: the principal's subject keys over
 * the domain's models, those whose denies reach it when they differ, its role ceiling if it has one, the principal
 * and its companions, and `spina.bypass = 'on'` under SYSTEM (which only the bypass role's policy honours). For an agent
 * acting for a user they are those of `partiesOf`, and empty lists where `partiesOf` gives none. Computed
 * once per request; the queries that compute them run without. A connection whose driver does not report
 * `sessionSettings` gets none.
 */
@Injectable(ConnectionSessionSettings)
export class AuthzRlsSessionSettings extends ConnectionSessionSettings {
  private readonly computing = new AsyncLocalStorage<true>();

  async settings(driver: OrmDriver): Promise<Readonly<Record<string, string>> | undefined> {
    if (this.computing.getStore() === true || !rlsSessionEnabled() || driver.supportedFeatures().sessionSettings !== true) return undefined;
    const principal = currentPrincipal();
    if (isSystem(principal)) return { [RLS_SETTINGS.subjectKeys]: '[]', [RLS_SETTINGS.principal]: '[]', [RLS_SETTINGS.bypass]: 'on' };
    const cache = requestScope().cache ?? new Map<string, unknown>();
    const key = `${SESSION_MEMO}:${principal.type}:${principal.id}`;
    let memo = cache.get(key) as Promise<Readonly<Record<string, string>>> | undefined;
    if (memo === undefined) {
      memo = this.computing.run(true, () => this.compute(principal));
      cache.set(key, memo);
      memo.catch(() => cache.delete(key));
    }
    return memo;
  }

  private async compute(principal: Principal): Promise<Readonly<Record<string, string>>> {
    const [holder, ...delegates] = partiesOf(principal);
    return holder === undefined ? { [RLS_SETTINGS.subjectKeys]: '[]', [RLS_SETTINGS.principal]: '[]', [RLS_SETTINGS.bypass]: 'off' } : this.settingsOf(holder, delegates);
  }

  private async settingsOf(holder: Party, delegates: readonly Party[]): Promise<Readonly<Record<string, string>>> {
    const sources = subjectKeySources();
    const keys = new Set<string>();
    const denyKeys = new Set<string>();
    let differ = delegates.length > 0;
    let roles: readonly string[] | undefined;
    for (const model of authz(ormDomain()).models()) {
      const source = sources.get(model.name);
      if (source === undefined) continue;
      const own = await source.keys(model, holder.principal, holder.actor);
      for (const k of own) keys.add(k);
      const denied = await source.denyKeys?.(model, holder.principal, holder.actor);
      differ ||= denied !== undefined;
      for (const k of denied ?? own) denyKeys.add(k);
      for (const d of delegates) for (const k of await denyKeysOf(source, model, d)) denyKeys.add(k);
      roles ??= await source.roles?.(model, holder.principal, holder.actor);
    }
    const principals = [holder.principal, ...(holder.principal.companions ?? [])].map((p) => ({ type: p.type, id: p.id }));
    return { [RLS_SETTINGS.subjectKeys]: JSON.stringify([...keys]), ...(differ ? { [RLS_SETTINGS.denySubjectKeys]: JSON.stringify([...denyKeys]) } : {}), ...(roles === undefined ? {} : { [RLS_SETTINGS.roleCeiling]: JSON.stringify(roles) }), [RLS_SETTINGS.principal]: JSON.stringify(principals), [RLS_SETTINGS.bypass]: 'off' };
  }
}
