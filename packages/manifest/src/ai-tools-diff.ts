import { compareStrings } from '@spinajs/util';
import { movedFacets, statedFacets } from './model-rows.js';
import { compareSchemaRefs } from './schema-compare.js';
import type { Facets } from './model-rows.js';
import type { Direction, Finding } from './schema-compare.js';
import type { AiToolEntry, AiToolResource, Manifest } from './types.js';

interface AiToolChange { kind: 'added' | 'removed' | 'changed'; id: string; breaking: boolean; widening?: true; detail: string }

function targetText({ target }: AiToolEntry): string {
  if (target.kind === 'route') return `route ${target.route}`;
  if (target.kind === 'service') return `service ${target.className}.${target.member}`;
  return target.export === undefined ? 'function' : `function ${target.export}`;
}

const resourceText = ({ type, arg, id }: AiToolResource): string => ` on ${type}${arg === undefined ? '' : ` (argument ${arg})`}${id === undefined ? '' : ` ${id}`}`;

/** `public` without its reason: a reworded reason does not change the guard. */
function accessText({ access }: AiToolEntry): string {
  if (access === undefined) return 'not stated';
  if ('public' in access) return 'public';
  const permissions = [...access.permissions].sort(compareStrings).join(' OR ');
  return `${permissions}${access.resource === undefined ? '' : resourceText(access.resource)}${access.domain === undefined ? '' : ` in ${access.domain}`}`;
}

const FACETS: Facets<AiToolEntry> = [
  ['runs', targetText],
  ['effect', (tool) => tool.effect],
  ['access', accessText],
  ['origin', (tool) => tool.origin],
];

/** Any change of `access` counts: permissions are names, and the diff cannot tell which of two sets lets more callers in. */
const loosens = (before: AiToolEntry, after: AiToolEntry): boolean =>
  (before.effect === 'write' && after.effect === 'read') || (before.origin === 'untrusted' && after.origin === 'trusted') || accessText(before) !== accessText(after);

function schemaFindings(label: string, direction: Direction, before: string | undefined, after: string | undefined, base: Manifest, head: Manifest): Finding[] {
  if (before === undefined && after === undefined) return [];
  if (before === undefined) return [{ breaking: false, detail: `${label} schema added` }];
  if (after === undefined) return [{ breaking: false, detail: `${label} schema removed` }];
  return compareSchemaRefs(before, after, direction, base.schemas, head.schemas, label);
}

function toolChange(before: AiToolEntry, after: AiToolEntry, base: Manifest, head: Manifest): AiToolChange | undefined {
  const moved = movedFacets(FACETS, before, after);
  const schema = [...schemaFindings('input', 'request', before.inputSchema, after.inputSchema, base, head), ...schemaFindings('output', 'response', before.outputSchema, after.outputSchema, base, head)];
  if (moved === '' && schema.length === 0) return undefined;
  const detail = [...(moved === '' ? [] : [moved]), ...schema.map((f) => f.detail)].join('; ');
  return { kind: 'changed', id: after.name, breaking: schema.some((f) => f.breaking), ...(loosens(before, after) ? { widening: true as const } : {}), detail };
}

/** The `aiTools` rows of a manifest diff, keyed by tool name. A removed tool breaks whoever calls it by name; a tool guarded less than before widens. */
export function aiToolChanges(base: Manifest, head: Manifest): AiToolChange[] {
  const before = new Map((base.aiTools ?? []).map((tool) => [tool.name, tool]));
  const after = new Map((head.aiTools ?? []).map((tool) => [tool.name, tool]));
  const removed = [...before.keys()].filter((name) => !after.has(name)).map((name): AiToolChange => ({ kind: 'removed', id: name, breaking: true, detail: 'no longer a tool' }));
  const present = [...after].flatMap(([name, tool]): AiToolChange[] => {
    const old = before.get(name);
    if (old === undefined) return [{ kind: 'added', id: name, breaking: false, detail: `new tool (${statedFacets(FACETS, tool)})` }];
    const change = toolChange(old, tool, base, head);
    return change === undefined ? [] : [change];
  });
  return [...removed, ...present];
}
