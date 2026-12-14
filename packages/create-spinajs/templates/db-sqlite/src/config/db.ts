import { join } from 'node:path';

export default {
  db: {
    DefaultConnection: 'default',
    Connections: [{ Name: 'default', Driver: 'orm-driver-sqlite', Filename: join(process.cwd(), 'app.sqlite') }],
  },
};
