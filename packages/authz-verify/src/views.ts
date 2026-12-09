import { boundTypes, relationOn } from '@spinajs/authz-ir';
import type { PermissionBinding, PolicyIR, TypeName } from '@spinajs/authz-ir';

/**
 * The analysis reads one binding per permission, so an IR whose permissions apply to several types is analysed once per
 * type, each permission bound only where it applies there. An IR without such permissions is its own single view.
 * Call the single-binding engines (`reachers`, `explore`, `bounded`, `RewriteAutomaton`) on a view, never on an IR
 * with `also`.
 */
export function bindingViews(ir: PolicyIR): PolicyIR[] {
  const bindings = Object.entries(ir.permissions);
  if (!bindings.some(([, b]) => b.also !== undefined)) return [ir];
  const types = [...new Set(bindings.flatMap(([, b]) => boundTypes(b)))].sort();
  return types.map((type) => ({ ...ir, permissions: Object.fromEntries(bindings.flatMap(([p, b]): Array<[string, PermissionBinding]> => viewOf(p, b, type))) }));
}

function viewOf(permission: string, b: PermissionBinding, type: TypeName): Array<[string, PermissionBinding]> {
  const relation = relationOn(b, type);
  if (relation === undefined) return [];
  return [[permission, { type, relation, list: b.list, source: b.source, ...(b.fields === undefined ? {} : { fields: b.fields }) }]];
}
