export default {
  authn: {
    strategies: [{ name: 'local', service: 'LocalPasswordStrategy' }],
    throttle: { service: 'DbAuthnThrottle' },
    session: {
      service: 'DbSessionStore',
      expiration: { service: 'SlidingCappedExpiration', ttl: 30, maxLifetime: 480 },
    },
  },
};
