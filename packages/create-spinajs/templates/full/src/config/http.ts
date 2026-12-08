import '../env.js';

export default {
  http: {
    port: Number(process.env.PORT ?? 3000),
    ...(process.env.COOKIE_SECRET ? { cookie: { secret: process.env.COOKIE_SECRET } } : {}),
  },
};
