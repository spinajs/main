import type { Diagnostic } from '@spinajs/manifest';
import type { DoctorRule } from '@spinajs/compiler-api';
import { DEFAULT_RULES } from '../doctor/rules/index.js';
import { loadCompilerPlugins } from './load.js';

export interface DoctorRules {
  rules: DoctorRule[];
  /** Why a plugin of the app could not be loaded: its rules did not run. */
  diagnostics: Diagnostic[];
}

/** The engine's rules, then the rules of the compiler plugins the app at `appRoot` runs, by plugin name. */
export async function doctorRulesFor(appRoot: string): Promise<DoctorRules> {
  try {
    const loaded = await loadCompilerPlugins(appRoot);
    return {
      rules: [...DEFAULT_RULES, ...loaded.plugins.flatMap((plugin) => plugin.doctorRules ?? [])],
      diagnostics: loaded.diagnostics.filter((d) => d.severity === 'error'),
    };
  } catch (err) {
    // A manifest built elsewhere can point at a folder without package.json; the built-in rules still apply to it.
    const reason = err instanceof Error ? err.message : String(err);
    return { rules: [...DEFAULT_RULES], diagnostics: [{ code: 'PLG006', severity: 'error', message: `compiler plugins of ${appRoot} could not be listed: ${reason}; only the built-in rules ran` }] };
  }
}
