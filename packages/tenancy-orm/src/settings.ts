import { Config } from '@spinajs/configuration';
import { DI, Injectable } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import {
  CLOSED_CONFIGURATION_ROOTS,
  OVERRIDABLE_PATH_PATTERN,
  TenantMismatch,
  TenantUnavailable,
  checkTenantSettings,
  currentTenant,
  isTenantId,
  loadTenantSettings,
  overridablePaths,
} from '@spinajs/tenancy';
import type { TenantRecord } from '@spinajs/tenancy';
import { KeyedMutex, isPlainObject, jsonValue, withOwnPath, withoutOwnPath } from '@spinajs/util';
import { DateTime } from 'luxon';

import { announce } from './lifecycle/announce.js';
import { TenantStateConflict } from './lifecycle/contracts.js';
import { TENANT_MODEL } from './models/TenantModel.js';
import type { TenantModel } from './models/TenantModel.js';

type Settings = Readonly<Record<string, unknown>>;

const SETTING_PATH = new RegExp(OVERRIDABLE_PATH_PATTERN);

// The check must judge what the JSON column will hold: a Date, a toJSON() or an undefined key is stored otherwise.
function jsonForm(value: unknown, argument: string): unknown {
  try {
    return jsonValue(value);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    const nonFinite = /^jsonValue: (?:the value, )?(NaN|-?Infinity)\b/.exec(error.message);
    if (nonFinite) throw new InvalidArgument(`a setting value holds ${nonFinite[1]}, which is not a JSON number`, argument, undefined, error);
    if (error.message.startsWith('jsonValue: the value has no JSON form')) {
      throw new InvalidArgument('a setting value is JSON (null, a boolean, a number, a string, an array or an object); remove a setting with unset()', argument, undefined, error);
    }
    throw new InvalidArgument('a setting value must be serializable as JSON', argument, undefined, error);
  }
}

// What MySQL's TEXT column holds; the settings column is TEXT there.
const MAX_SETTINGS_BYTES = 65_535;

function sized(id: string, settings: Record<string, unknown>, argument: string): Record<string, unknown> {
  const bytes = Buffer.byteLength(JSON.stringify(settings));
  if (bytes > MAX_SETTINGS_BYTES) {
    throw new InvalidArgument(`tenancy-orm: the settings of tenant "${id}" would take ${bytes} bytes of JSON; the limit is ${MAX_SETTINGS_BYTES}`, argument);
  }
  return settings;
}

/** `settings` as the settings column stores them. @throws InvalidArgument for a value without a JSON form or settings over 65,535 bytes of JSON */
export function storableSettings(id: string, settings: Settings): Record<string, unknown> {
  const json = jsonForm(settings, 'settings');
  if (!isPlainObject(json)) throw new InvalidArgument(`tenancy-orm: the settings of tenant "${id}" are an object`, 'settings');
  return sized(id, json, 'settings');
}

/**
 * Writes the overrides of a tenant at the paths `tenancy.config.overridable` lists, in the configuration's shape, after
 * `checkTenantSettings` accepted the whole resulting settings object. In one process the writes of one tenant take
 * turns; two processes that write the same tenant's settings at the same moment can lose one of the two changes.
 */
@Injectable()
export class TenantSettingsService {
  @Config('tenancy.config.overridable', { defaultValue: [] })
  protected Overridable!: unknown;

  private readonly writing = new KeyedMutex();

  /** @throws InvalidArgument for a path that is not listed, a non-finite number or settings over 65,535 bytes of JSON, TenantMismatch inside another tenant's scope, TenantStateConflict for a deleting or deleted tenant, InvalidConfiguration for a refused value */
  public async set(id: string, path: string, value: unknown): Promise<TenantRecord> {
    const segments = this.listedPath(path);
    const json = jsonForm(value, 'value');
    return this.write(id, (settings) => sized(id, withOwnPath(withoutOwnPath(settings, [path]), segments, json), 'value'));
  }

  public async unset(id: string, path: string): Promise<TenantRecord> {
    const segments = this.listedPath(path);
    return this.write(id, (settings) => withoutOwnPath(withoutOwnPath(settings, [path]), segments));
  }

  protected listedPath(path: string): string[] {
    if (typeof path !== 'string' || !SETTING_PATH.test(path)) throw new InvalidArgument(`a setting path is dotted segments of A-Z, a-z, 0-9, _, $ and -, got ${JSON.stringify(path)}`, 'path');
    const segments = path.split('.');
    if (CLOSED_CONFIGURATION_ROOTS.includes(segments[0])) throw new InvalidArgument(`${path}: a tenant cannot override ${segments[0]}.*`, 'path');
    if (!overridablePaths(this.Overridable).some((listed) => listed.join('.') === path)) {
      throw new InvalidArgument(`${path} is not listed in tenancy.config.overridable; a tenant's settings are written only at a listed path`, 'path');
    }
    return segments;
  }

  // Each write reads the whole object and writes it back: two writes of one tenant at once would keep only one change.
  protected write(id: string, change: (settings: Settings) => Record<string, unknown>): Promise<TenantRecord> {
    const scoped = currentTenant();
    if (scoped !== undefined && scoped.id !== id) {
      return Promise.reject(new TenantMismatch(`tenancy-orm: code in tenant "${scoped.id}" cannot write the settings of tenant "${id}"`));
    }
    return this.writing.runExclusive(id, () => this.writeNow(id, change));
  }

  protected async writeNow(id: string, change: (settings: Settings) => Record<string, unknown>): Promise<TenantRecord> {
    const row = await this.current(id);
    if (row.state === 'deleting' || row.state === 'deleted') throw new TenantStateConflict(`tenancy-orm: tenant "${id}" is ${row.state}; its settings are not changed any more`);
    const next = change(isPlainObject(row.settings) ? row.settings : {});
    await checkTenantSettings(next);
    row.settings = next;
    row.updated_at = DateTime.utc();
    await row.update();
    // The registry caches and the settings snapshots of every process would keep the old settings for tenancy.registryCacheMs.
    await announce(id, async () => {
      // The first load can join a refresh that read the row before this write; the second reads it again.
      await loadTenantSettings(id);
      await loadTenantSettings(id);
    });
    return (await this.current(id)).toRecord();
  }

  protected async current(id: string): Promise<TenantModel> {
    // MySQL and MSSQL would find `t1` for `t1 `, and the cache would then be invalidated for the wrong key.
    const row = isTenantId(id) ? await DI.resolve(TENANT_MODEL).where('id', id).first() : undefined;
    if (!row) throw new TenantUnavailable('unknown', `tenancy-orm: no tenant "${id}"`);
    return row;
  }
}
