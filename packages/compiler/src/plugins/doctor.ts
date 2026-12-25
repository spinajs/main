import type { Diagnostic } from '@spinajs/manifest';
import type { DoctorRule } from '@spinajs/compiler-api';
import { errorMessage } from '@spinajs/exceptions';
import { DEFAULT_RULES } from '../doctor/rules/index.js';
import { loadCompilerPlugins } from './load.js';
import { errorDiagnostic } from './order.js';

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
    return { rules: [...DEFAULT_RULES], diagnostics: [errorDiagnostic('PLG006', `compiler plugins of ${appRoot} could not be listed: ${errorMessage(err)}; only the built-in rules ran`)] };
  }
}
