// `spinajs migrate-up` loads the configuration files but not src/app.ts, so the driver is registered from here as well.
import '../db.js';
import '../env.js';

export default {
  db: {
    DefaultConnection: 'default',
    Connections: [
      {
        Name: 'default',
        Driver: 'orm-driver-postgres',
        Host: process.env.DB_HOST ?? '127.0.0.1',
        Port: Number(process.env.DB_PORT ?? 5432),
        User: process.env.DB_USER ?? 'app',
        Password: process.env.DB_PASSWORD ?? 'app',
        Database: process.env.DB_NAME ?? 'app',
      },
    ],
  },
};
