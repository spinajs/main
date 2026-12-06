import '../env.js';

export default {
  http: {
    port: Number(process.env.PORT ?? 3000),
  },
};
