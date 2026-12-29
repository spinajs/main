import { token } from '@spinajs/di';

/** Factory of the arguments the `spinajs` bin runs with, framework options stripped. */
export const CLI_ARGV_PROVIDER = token<string[] | null>('__cli_argv_provider__');
