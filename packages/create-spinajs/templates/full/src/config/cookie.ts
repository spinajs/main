import '../env.js';

export default {
  http: {
    ...(process.env.COOKIE_SECRET ? { cookie: { secret: process.env.COOKIE_SECRET } } : {}),
  },
};
