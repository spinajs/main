import { isDevOrTestEnv } from '@spinajs/configuration';
import { packageLibDirs } from '@spinajs/util';

// D3: the env as the configuration resolves it, so an app that names no env counts as development, as for `*.dev.js` files.
// Evaluated once, when the configuration first loads this file.
function appEnv(): string {
  const flag = process.argv.indexOf('--env');
  return (flag >= 0 ? process.argv[flag + 1] : undefined) ?? process.env.APP_ENV ?? process.env.NODE_ENV ?? 'development';
}

const authnLocal = {
  system: {
    dirs: {
      // Commands are found by a filesystem scan (`@ListFromFiles`).
      cli: packageLibDirs('authn-local', 'cli'),
      jobs: packageLibDirs('authn-local', 'queue'),
    },
  },
  authn: {
    local: {
      policy: {
        /**
         * Name of a registered `PasswordBlocklist` service; null: none. Outside development and test the Have I Been Pwned
         * range check (fails open after `hibp.timeoutMs`).
         */
        blocklist: (isDevOrTestEnv(appEnv()) ? null : 'HibpPasswordBlocklist') as string | null,
      },
    },
  },
  queue: {
    routing: {
      AuthnMailJob: { connection: 'authn-mail' },
    },

    // Drops every job until an app configures its own `authn-mail` connection; outside development and test
    // `QueueAuthnMailDispatcher` refuses to start with it.
    connections: [
      {
        name: 'authn-mail',
        service: 'BlackHoleQueueClient',
        defaultQueueChannel: 'authn-mail-jobs',
        defaultQueueDeadLetterChannel: 'authn-mail-jobs-dlq',
      },
    ],
  },
};

export default authnLocal;
