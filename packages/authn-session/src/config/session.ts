// ttl, pendingTtlSeconds, touchThresholdSeconds and cookie come from the authn-session schema defaults, maxLifetime from the authn schema.
const sessionConfig = {
  authn: {
    session: {
      service: 'MemorySessionStore',
      allowMemoryStore: false,

      /** Strategy by service name: AbsoluteExpiration | SlidingExpiration | SlidingCappedExpiration. */
      expiration: {
        service: 'SlidingCappedExpiration',
      },
    },
  },
};

export default sessionConfig;
