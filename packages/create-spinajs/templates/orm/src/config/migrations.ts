import { join } from 'node:path';

export default {
  system: {
    dirs: {
      migrations: [join(process.cwd(), 'lib', 'migrations')],
    },
  },
};
