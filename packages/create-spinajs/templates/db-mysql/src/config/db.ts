// `spinajs migrate-up` loads the configuration files but not src/app.ts, so the driver is registered from here as well.
import '../db.js';
import '../env.js';

export default {
  db: {
    DefaultConnection: 'default',
    Connections: [
      {
        Name: 'default',
        Driver: 'orm-driver-mysql',
        Host: process.env.DB_HOST,
        Port: Number(process.env.DB_PORT ?? 3306),
        User: process.env.DB_USER,
        Password: process.env.DB_PASSWORD,
        Database: process.env.DB_NAME,
      },
    ],
  },
};
