import type { Diagnostic } from '@spinajs/manifest';
import { isArraySectionName, isSectionRef, refsOverlap, sectionOf, type SectionRef } from '@spinajs/compiler-api';

/** What ordering needs of a plugin or an engine step. */
export interface Orderable {
  readonly name: string;
  readonly writes?: readonly SectionRef[];
  readonly reads?: readonly SectionRef[];
  readonly amend?: object;
  readonly publish?: object;
}

export interface PluginOrder<P extends Orderable> {
  /** The plugins that run, in run order. */
  readonly order: P[];
  readonly diagnostics: Diagnostic[];
}

export const errorDiagnostic = (code: string, message: string): Diagnostic => ({ code, severity: 'error', message });
const hooked = (hooks: object | undefined): string[] => Object.keys(hooks ?? {});

function declarationProblems(plugin: Orderable): string[] {
  const writes: readonly string[] = plugin.writes ?? [];
  const reads: readonly string[] = plugin.reads ?? [];
  const unknown = [...writes, ...reads].filter((ref) => !isSectionRef(ref)).map((ref) => `'${ref}' is not a manifest section or a key of one`);
  if (unknown.length > 0) return unknown;
  return [
    ...reads.filter((ref) => writes.includes(ref)).map((ref) => `it reads '${ref}', which it writes itself`),
    ...hooked(plugin.amend).filter((name) => writes.includes(name)).map((name) => `it amends '${name}', which it writes itself`),
    ...[...hooked(plugin.amend), ...hooked(plugin.publish)].filter((name) => !isArraySectionName(name)).map((name) => `'${name}' is not a list section, so it has no entries to amend or publish`),
  ];
}

/** A key of an object section, or a whole object section, that both plugins write. */
function sharedKey(a: Orderable, b: Orderable): SectionRef | undefined {
  return (a.writes ?? []).find((ref) => !isArraySectionName(sectionOf(ref)) && (b.writes ?? []).some((other) => refsOverlap(ref, other)));
}

/** The plugins `plugin` runs after, each with the path that makes it wait. */
function waitsFor<P extends Orderable>(plugin: P, all: readonly P[]): Map<P, string> {
  const waits = new Map<P, string>();
  const reads = plugin.reads ?? [];
  const amends = hooked(plugin.amend);
  for (const other of all) {
    if (other === plugin) continue;
    const written = other.writes ?? [];
    const read = reads.find((ref) => written.some((w) => refsOverlap(w, ref)));
    // A reader of a list sees it amended, unless it amends the list itself: then it sees what the writers left.
    const amended = reads.find((ref) => !amends.includes(ref) && hooked(other.amend).includes(ref));
    const toAmend = amends.find((name) => written.some((w) => w === name));
    const path = read ?? amended ?? toAmend;
    if (path !== undefined) waits.set(other, path);
  }
  return waits;
}

function cycleText<P extends Orderable>(stuck: readonly P[], waits: ReadonlyMap<P, Map<P, string>>): string {
  const blockers = (plugin: P): string[] => [...(waits.get(plugin) ?? [])].filter(([other]) => stuck.includes(other)).map(([other, path]) => `${other.name} ('${path}')`);
  return stuck.map((plugin) => `${plugin.name} waits for ${blockers(plugin).join(', ')}`).join('; ');
}

/**
 * Run order: a plugin runs after the writers of what it reads, after the amenders of a list it reads without amending it,
 * and an amender after the writers of the list. Among plugins that are ready, the first of `plugins` runs. A plugin with
 * an invalid declaration, a key another plugin also writes, or a place in a cycle does not run and is reported.
 */
export function orderPlugins<P extends Orderable>(plugins: readonly P[]): PluginOrder<P> {
  const diagnostics: Diagnostic[] = [];
  const valid = plugins.filter((plugin) => {
    const problems = declarationProblems(plugin);
    if (problems.length > 0) diagnostics.push(errorDiagnostic('PLG006', `compiler plugin ${plugin.name} is not run: ${problems.join('; ')}`));
    return problems.length === 0;
  });

  const colliding = new Set<P>();
  valid.forEach((a, index) => {
    for (const b of valid.slice(index + 1)) {
      const key = sharedKey(a, b);
      if (key === undefined) continue;
      diagnostics.push(errorDiagnostic('PLG008', `compiler plugins ${a.name} and ${b.name} both write '${key}'; neither is run`));
      colliding.add(a).add(b);
    }
  });

  const pending = valid.filter((plugin) => !colliding.has(plugin));
  const waits = new Map(pending.map((plugin) => [plugin, waitsFor(plugin, pending)]));
  const order: P[] = [];
  for (;;) {
    const next = pending.findIndex((plugin) => [...(waits.get(plugin)?.keys() ?? [])].every((other) => order.includes(other)));
    if (next < 0) break;
    order.push(...pending.splice(next, 1));
  }
  if (pending.length > 0) diagnostics.push(errorDiagnostic('PLG005', `compiler plugins wait for each other and are not run: ${cycleText(pending, waits)}`));
  return { order, diagnostics };
}
