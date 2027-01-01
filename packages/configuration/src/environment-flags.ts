import { normalizeEnvironment } from '@spinajs/configuration-common';

/**
 * The `configuration.is*` flags for the `APP_ENV` that selects the config files, normalized as it is for them, so that a
 * guard on a flag and the loaded config cannot disagree. An empty `APP_ENV` means production in both.
 */
export function environmentFlags(appEnv: string) {
  const environment = normalizeEnvironment(appEnv);

  return {
    isDevelopment: environment === 'dev',
    isProduction: environment === 'prod',
    isLocal: environment === 'local',
  };
}
