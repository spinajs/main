import type { Principal } from '@spinajs/authz';
import { DI, Injectable } from '@spinajs/di';
import { InvalidArgument, ResourceNotFound } from '@spinajs/exceptions';
import { tenantRegistry } from '@spinajs/tenancy';
import type { TenantRecord } from '@spinajs/tenancy';
import { TenantDomainService, TenantLifecycle, TenantModel, TenantSettingsService, toTenantRecord } from '@spinajs/tenancy-orm';
import type { ExportReport, MigrationReport } from '@spinajs/tenancy-orm';
import { TenantMembership } from '@spinajs/tenancy-orm/authz';

const LIST_MAX = 100;

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

function text(body: unknown, key: string): string {
  const value: unknown = isRecord(body) ? body[key] : undefined;
  if (typeof value !== 'string' || value.trim() === '') throw new InvalidArgument(`tenancy-http: the body needs ${key}`, key);
  return value;
}

function optionalText(body: unknown, key: string): string | undefined {
  const value: unknown = isRecord(body) ? body[key] : undefined;
  return value === undefined ? undefined : text(body, key);
}

function texts(body: unknown, key: string): string[] {
  const value: unknown = isRecord(body) ? body[key] : undefined;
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

  public async create(body: unknown): Promise<TenantRecord> {
    const id = text(body, 'id');
    const settings: unknown = isRecord(body) ? body.settings : undefined;
    if (settings !== undefined && !isRecord(settings)) throw new InvalidArgument('tenancy-http: settings is an object', 'settings');
    return (await this.lifecycle()).provision({ id, slug: optionalText(body, 'slug') ?? id, name: optionalText(body, 'name') ?? id, domains: texts(body, 'domains'), ...(settings === undefined ? {} : { settings }) });
  }

  public async suspend(id: string, body: unknown): Promise<TenantRecord> {
    await (await this.lifecycle()).suspend(id, text(body, 'reason'));
    return this.get(id);
  }

  public async resume(id: string): Promise<TenantRecord> {
    await (await this.lifecycle()).resume(id);
    return this.get(id);
  }

  public async migrate(id: string): Promise<MigrationReport> {
    return (await this.lifecycle()).migrate(id);
  }

  public async export(id: string, body: unknown): Promise<ExportReport> {
    return (await this.lifecycle()).export(id, { fs: text(body, 'fs'), path: text(body, 'path') });
  }

  public async delete(id: string, body: unknown): Promise<void> {
    const reason = text(body, 'reason');
    if ((isRecord(body) ? body.confirm : undefined) !== id) throw new InvalidArgument(`tenancy-http: confirm the deletion with "confirm": "${id}"`, 'confirm');
    await (await this.lifecycle()).delete(id, { reason, keepExport: isRecord(body) && body.keepExport === true });
  }

  public async setDomains(id: string, body: unknown): Promise<TenantRecord> {
    return (await DI.resolve(TenantDomainService)).set(id, texts(body, 'domains'));
  }

  public async setSetting(id: string, body: unknown): Promise<TenantRecord> {
    const value: unknown = isRecord(body) ? body.value : undefined;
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
}
