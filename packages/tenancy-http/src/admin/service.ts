import { AuthzService, GLOBAL } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { DI, Injectable } from '@spinajs/di';
import { InvalidArgument, InvalidOperation, ResourceNotFound } from '@spinajs/exceptions';
import { tenantRegistry } from '@spinajs/tenancy';
import type { TenantRecord } from '@spinajs/tenancy';
import { TenantDomainService, TenantLifecycle, TenantModel, TenantSettingsService, toTenantRecord } from '@spinajs/tenancy-orm';
import type { ExportReport, MigrationReport } from '@spinajs/tenancy-orm';
import { TENANT_SETTINGS_MANAGE, TenantMembership, tenantResource } from '@spinajs/tenancy-orm/authz';

import { TENANT_READ } from './names.js';

const LIST_MAX = 100;

/** The tenant is not in the state the request needs; the routes answer it with 409. */
export class TenantStateConflict extends InvalidOperation {}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

const field = (body: unknown, key: string): unknown => (isRecord(body) && Object.hasOwn(body, key) ? Reflect.get(body, key) : undefined);

function text(body: unknown, key: string): string {
  const value = field(body, key);
  if (typeof value !== 'string' || value.trim() === '') throw new InvalidArgument(`tenancy-http: the body needs ${key}`, key);
  return value;
}

function optionalText(body: unknown, key: string): string | undefined {
  return field(body, key) === undefined ? undefined : text(body, key);
}

function texts(body: unknown, key: string): string[] {
  const value = field(body, key);
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((item): item is string => typeof item === 'string')) throw new InvalidArgument(`tenancy-http: ${key} is a list of texts`, key);
  return [...value];
}

/** What the admin routes do, apart from the HTTP: the controller only maps requests onto it. */
@Injectable()
export class TenantAdminService {
  public async list(after: string, limit: number): Promise<TenantRecord[]> {
    const take = Number.isInteger(limit) && limit > 0 ? Math.min(limit, LIST_MAX) : LIST_MAX;
    const rows = await TenantModel.where('id', '>', after).orderBy('id').take(take);
    return rows.map((row) => toTenantRecord(row));
  }

  public async get(id: string): Promise<TenantRecord> {
    const record = await (await tenantRegistry()).get(id);
    if (record === undefined) throw new ResourceNotFound(`tenancy-http: no tenant "${id}"`);
    return record;
  }

  /** The record as `caller` may read it: `settings` only to who manages them at the tenant or reads every tenant. */
  public async read(caller: Principal, id: string): Promise<TenantRecord | Omit<TenantRecord, 'settings'>> {
    const record = await this.get(id);
    const authz = await DI.resolve<AuthzService>(AuthzService);
    if ((await authz.can(caller, TENANT_SETTINGS_MANAGE, tenantResource(id))) || (await authz.can(caller, TENANT_READ, GLOBAL))) return record;
    const { settings: _settings, ...rest } = record;
    return rest;
  }

  public async create(body: unknown): Promise<TenantRecord> {
    const id = text(body, 'id');
    const settings = field(body, 'settings');
    if (settings !== undefined && !isRecord(settings)) throw new InvalidArgument('tenancy-http: settings is an object', 'settings');
    return (await this.lifecycle()).provision({ id, slug: optionalText(body, 'slug') ?? id, name: optionalText(body, 'name') ?? id, domains: texts(body, 'domains'), ...(settings === undefined ? {} : { settings }) });
  }

  public async suspend(id: string, body: unknown): Promise<TenantRecord> {
    await this.get(id);
    await (await this.lifecycle()).suspend(id, text(body, 'reason'));
    return this.get(id);
  }

  public async resume(id: string): Promise<TenantRecord> {
    await this.suspended(id);
    await (await this.lifecycle()).resume(id);
    return this.get(id);
  }

  public async migrate(id: string): Promise<MigrationReport> {
    await this.get(id);
    return (await this.lifecycle()).migrate(id);
  }

  public async export(id: string, body: unknown): Promise<ExportReport> {
    await this.get(id);
    return (await this.lifecycle()).export(id, { fs: text(body, 'fs'), path: text(body, 'path') });
  }

  public async delete(id: string, body: unknown): Promise<void> {
    const reason = text(body, 'reason');
    if (field(body, 'confirm') !== id) throw new InvalidArgument(`tenancy-http: confirm the deletion with "confirm": "${id}"`, 'confirm');
    await this.suspended(id);
    await (await this.lifecycle()).delete(id, { reason, keepExport: field(body, 'keepExport') === true });
  }

  public async setDomains(id: string, body: unknown): Promise<TenantRecord> {
    return (await DI.resolve(TenantDomainService)).set(id, texts(body, 'domains'));
  }

  public async setSetting(id: string, body: unknown): Promise<TenantRecord> {
    const value = field(body, 'value');
    if (value === undefined) throw new InvalidArgument('tenancy-http: the body needs value', 'value');
    return (await DI.resolve(TenantSettingsService)).set(id, text(body, 'path'), value);
  }

  public async unsetSetting(id: string, path: string): Promise<TenantRecord> {
    return (await DI.resolve(TenantSettingsService)).unset(id, text({ path }, 'path'));
  }

  public async addMember(actor: Principal, id: string, body: unknown): Promise<void> {
    await (await DI.resolve(TenantMembership)).add(actor, id, { type: text(body, 'type'), id: text(body, 'id') });
  }

  public async removeMember(actor: Principal, id: string, type: string, member: string): Promise<void> {
    await (await DI.resolve(TenantMembership)).remove(actor, id, { type, id: member });
  }

  protected async lifecycle(): Promise<TenantLifecycle> {
    return await DI.resolve(TenantLifecycle);
  }

  // The lifecycle refuses the other states too, but as a server error; a client asking too early gets 409.
  private async suspended(id: string): Promise<void> {
    const { state } = await this.get(id);
    if (state !== 'suspended') throw new TenantStateConflict(`tenancy-http: tenant "${id}" is ${state}, not suspended`);
  }
}
