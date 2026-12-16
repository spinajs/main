import { Schema } from '@spinajs/validation';

// Fresh objects per use: http-swagger rewrites the schema nodes it walks.
export const textSchema = () => ({ type: 'string', minLength: 1, pattern: '\\S' });
const texts = () => ({ type: 'array', items: { type: 'string' } });
const object = (title: string, required: readonly string[], properties: Record<string, unknown>) => ({ title, type: 'object', additionalProperties: false, required: [...required], properties });

@Schema(object('CreateTenantBody', ['id'], { id: textSchema(), slug: textSchema(), name: textSchema(), domains: texts(), settings: { type: 'object' } }))
export class CreateTenantBody {
  public id: string;
  public slug?: string;
  public name?: string;
  public domains?: string[];
  public settings?: Record<string, unknown>;

  constructor(data: Record<string, unknown>) {
    Object.assign(this, data);
  }
}

@Schema(object('SuspendTenantBody', ['reason'], { reason: textSchema() }))
export class SuspendTenantBody {
  public reason: string;

  constructor(data: Record<string, unknown>) {
    Object.assign(this, data);
  }
}

@Schema(object('ExportTenantBody', ['fs', 'path'], { fs: textSchema(), path: textSchema() }))
export class ExportTenantBody {
  public fs: string;
  public path: string;

  constructor(data: Record<string, unknown>) {
    Object.assign(this, data);
  }
}

@Schema(object('DeleteTenantBody', ['reason', 'confirm'], { reason: textSchema(), confirm: { ...textSchema(), description: 'the tenant id again' }, keepExport: { type: 'boolean' } }))
export class DeleteTenantBody {
  public reason: string;
  public confirm: string;
  public keepExport?: boolean;

  constructor(data: Record<string, unknown>) {
    Object.assign(this, data);
  }
}

@Schema(object('SetTenantDomainsBody', ['domains'], { domains: { ...texts(), description: 'every host name of the tenant; [] removes them all' } }))
export class SetTenantDomainsBody {
  public domains: string[];

  constructor(data: Record<string, unknown>) {
    Object.assign(this, data);
  }
}

@Schema(object('SetTenantSettingBody', ['path', 'value'], { path: textSchema(), value: { description: 'any JSON value' } }))
export class SetTenantSettingBody {
  public path: string;
  public value: unknown;

  constructor(data: Record<string, unknown>) {
    Object.assign(this, data);
  }
}

@Schema(object('AddTenantMemberBody', ['type', 'id'], { type: textSchema(), id: textSchema() }))
export class AddTenantMemberBody {
  public type: string;
  public id: string;

  constructor(data: Record<string, unknown>) {
    Object.assign(this, data);
  }
}
