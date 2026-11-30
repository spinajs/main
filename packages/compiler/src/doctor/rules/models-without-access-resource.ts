import type { Diagnostic, ModelEntry, ParamEntry, RouteEntry } from '@spinajs/manifest';
import { diagnostic, type DoctorRule } from '../rule.js';

const modelName = (text: string) => text.replace(/\[\]$/, '').replace(/^Array<(.*)>$/, '$1');

/**
 * The model a `FromDbModel` argument loads: the one of the package its runtime type names, else the one of the route's
 * own package, else the only model of that name. Two candidates and no way to choose give none: no finding is a guess.
 */
function modelOf(param: ParamEntry, route: RouteEntry, models: readonly ModelEntry[], byId: ReadonlyMap<string, ModelEntry>): ModelEntry | undefined {
  const name = modelName(param.runtimeType.text);
  const ref = param.runtimeType.ref;
  const named = models.filter((m) => m.className === name);
  const declared = ref && ref.package !== 'global' ? byId.get(`${ref.package}:${name}`) : undefined;
  return declared ?? byId.get(`${route.source.package}:${name}`) ?? (named.length === 1 ? named[0] : undefined);
}

export const modelsWithoutAccessResource: DoctorRule = {
  code: 'ORM001',
  describe: 'Models loaded from the database by @FromModel (FromDbModel) are access resources',
  run(manifest) {
    const byId = new Map(manifest.models.map((m) => [m.id, m]));
    const out: Diagnostic[] = [];
    for (const c of manifest.controllers) {
      for (const r of c.routes) {
        for (const p of r.params) {
          if (p.kind !== 'FromDbModel') continue;
          const model = modelOf(p, r, manifest.models, byId);
          if (!model || model.accessResource) continue;
          out.push(diagnostic('ORM001', 'warning', `${model.className} is loaded by ${c.className}.${r.handler} (FromDbModel) but is not an @AccessResource`, r.source));
        }
      }
    }
    return out;
  },
};
