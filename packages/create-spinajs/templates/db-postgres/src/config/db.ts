import '../env.js';

export default {
  db: {
    DefaultConnection: 'default',
    Connections: [
      {
        Name: 'default',
        Driver: 'orm-driver-postgres',
        Host: process.env.DB_HOST,
        Port: Number(process.env.DB_PORT ?? 5432),
        User: process.env.DB_USER,
        Password: process.env.DB_PASSWORD,
        Database: process.env.DB_NAME,
      },
    ],
  },
};
