import { chooseEnvironment, isDevOrTestEnv } from '@spinajs/configuration';
import { packageLibDirs } from '@spinajs/util';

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
         * range check (fails open after `hibp.timeoutMs`). An app that names no env counts as development.
         */
        blocklist: (isDevOrTestEnv(chooseEnvironment().name) ? null : 'HibpPasswordBlocklist') as string | null,
      },
    },
  },
  queue: {
    routing: {
      AuthnMailJob: { connection: 'authn-mail' },
    },

    // Drops every job until an app configures its own `authn-mail` connection; outside development and test
    // `@spinajs/users` refuses to boot with it.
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
