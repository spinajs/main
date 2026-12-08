// `spinajs migrate-up` loads the configuration files but not src/app.ts, so the driver is registered from here as well.
import '../db.js';
import { join } from 'node:path';

export default {
  db: {
    DefaultConnection: 'default',
    Connections: [{ Name: 'default', Driver: 'orm-driver-sqlite', Filename: join(process.cwd(), 'app.sqlite') }],
  },
};
