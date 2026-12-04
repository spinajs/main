import type { Diagnostic, Manifest, ModelColumn, ModelEntry, ModelTenant, TenancySection } from '@spinajs/manifest';
import type { DoctorContext } from '../../src/doctor/rule.js';
import { fixture, src } from './fixture.js';

export const APP = { name: 'app', version: '0.0.0', root: '/fixture', outDir: 'lib' };

export const ctx = (over: Partial<DoctorContext> = {}): DoctorContext => ({ cwd: '/fixture', fileExists: () => true, fragmentMtime: () => undefined, libMtime: () => undefined, ...over });

export const messages = (found: Diagnostic[]): string[] => found.map((d) => d.message);

export const column = (name: string, over: Partial<ModelColumn> = {}): ModelColumn => ({ name, type: { text: 'string' }, primary: false, nullable: false, ...over });

export const model = (className: string, over: Partial<ModelEntry> = {}, pkg = 'app'): ModelEntry => ({
  id: `${pkg}:${className}`,
  className,
  tableName: `${className.toLowerCase()}s`,
  columns: [],
  relations: [],
  source: src(`src/${className}.ts`, 5, pkg),
  ...over,
});

export const tenantModel = (className: string, tenant: ModelTenant, over: Partial<ModelEntry> = {}, pkg = 'app'): ModelEntry => model(className, { ...over, tenant }, pkg);

/** A manifest of the app `app` whose `tenancy.models` lists each model with a `tenant`, registered where the model is declared. */
export function manifest(models: ModelEntry[], tenancy: Partial<TenancySection> = {}, over: Partial<Manifest> = {}): Manifest {
  const rows = models.flatMap((m) => (m.tenant === undefined ? [] : [{ model: m.id, tenant: m.tenant, source: m.source }]));
  return fixture({ app: APP, models, tenancy: { models: rows, entryPoints: [], escapes: [], ignores: [], ...tenancy }, ...over });
}
