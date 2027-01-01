import { diagnostic, type DoctorRule } from '@spinajs/compiler-api';
import type { AiToolEntry, Diagnostic, Manifest } from '@spinajs/manifest';

// The type of the ref `@Access` leaves in `authz.entryPoints` (`AuthzSection` of @spinajs/manifest).
const ACCESS_POLICY = 'AccessPolicy';

const finding = (code: string, severity: Diagnostic['severity'], tool: AiToolEntry, message: string): Diagnostic => diagnostic(code, severity, `AI tool ${tool.name} ${message}`, tool.source);

/** Service and function tools: only their mark says what they are for and what they return. */
const offRoute = (manifest: Manifest): AiToolEntry[] => (manifest.aiTools ?? []).filter((tool) => tool.target.kind !== 'route');

const toolWithoutAccess: DoctorRule = {
  code: 'AIT001',
  describe: 'Every AI tool states who may call it: access on its mark, or @Access on the route of a route tool',
  run(manifest) {
    const routes = (manifest.authz?.entryPoints ?? []).filter((entry) => entry.kind === 'route');
    const guarded = new Set(routes.filter((entry) => entry.access.flat().some((ref) => ref.type === ACCESS_POLICY)).map((entry) => entry.id));
    return (manifest.aiTools ?? []).flatMap((tool) => {
      const { target } = tool;
      if (tool.access !== undefined) return [];
      if (target.kind !== 'route') return [finding('AIT001', 'error', tool, `has no access: a ${target.kind} tool names a permission or says why it is public, with access on its mark`)];
      if (guarded.has(target.route)) return [];
      return [finding('AIT001', 'error', tool, `has no access, and its route ${target.route} has no @Access: add @Access to the route, or access to the mark`)];
    });
  },
};

const duplicateToolName: DoctorRule = {
  code: 'AIT002',
  describe: 'No two AI tools have the same name',
  run(manifest) {
    const first = new Map<string, AiToolEntry>();
    const out: Diagnostic[] = [];
    for (const tool of manifest.aiTools ?? []) {
      const taken = first.get(tool.name);
      if (taken === undefined) first.set(tool.name, tool);
      else out.push(finding('AIT002', 'error', tool, `has the name of another tool, declared at ${taken.source.package}/${taken.source.file}:${taken.source.line}`));
    }
    return out;
  },
};

const toolWithoutDescription: DoctorRule = {
  code: 'AIT006',
  describe: 'Every service and function AI tool has a description',
  run: (manifest) =>
    offRoute(manifest)
      .filter((tool) => !tool.description)
      .map((tool) => finding('AIT006', 'warning', tool, 'has no description: an agent chooses a tool by it. Add description to its mark')),
};

const toolWithoutOutput: DoctorRule = {
  code: 'AIT007',
  describe: 'Every service and function AI tool has an output schema',
  run: (manifest) =>
    offRoute(manifest)
      .filter((tool) => tool.outputSchema === undefined)
      .map((tool) => finding('AIT007', 'error', tool, `has no output schema: a ${tool.target.kind} tool states what it returns with output on its mark`)),
};

/** The rules `spinajs doctor` gets from the plugin, in code order. */
export const AI_TOOL_RULES: readonly DoctorRule[] = [toolWithoutAccess, duplicateToolName, toolWithoutDescription, toolWithoutOutput];
