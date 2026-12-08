import { join } from 'node:path';

const built = (dir: string) => join(process.cwd(), 'lib', dir);

export default {
  system: {
    dirs: {
      controllers: [built('controllers')],
      migrations: [built('migrations')],
    },
    manifest: { mode: 'prefer' },
  },
};
