import '../env.js';

const loopback = ['127.0.0.1', '::1', 'localhost'].includes(process.env.DB_HOST ?? '');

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
        // Without TLS anyone on the network path could answer with a key of their own and read the password, so only a
        // server on this machine is asked for its key. For any other host add `ssl` here.
        Options: { allowPublicKeyRetrieval: loopback },
      },
    ],
  },
};
