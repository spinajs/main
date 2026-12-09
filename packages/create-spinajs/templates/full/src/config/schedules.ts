import { join } from 'node:path';

export default {
  system: {
    dirs: {
      schedules: [join(process.cwd(), 'lib', 'schedules')],
    },
  },
};
