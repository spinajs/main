// The two services have no schema default; every other key has one.
const sessionConfig = {
  authn: {
    session: {
      service: 'MemorySessionStore',
      /** Strategy by service name: AbsoluteExpiration | SlidingExpiration | SlidingCappedExpiration. */
      expiration: {
        service: 'SlidingCappedExpiration',
      },
    },
  },
};

export default sessionConfig;
