export default {
  authn: {
    strategies: [{ name: 'local', service: 'LocalPasswordStrategy' }],
    throttle: { service: 'DbAuthnThrottle' },
    session: {
      service: 'DbSessionStore',
      expiration: { service: 'SlidingCappedExpiration', ttl: 30, maxLifetime: 480 },
    },
    // The app has no queue: send reset and invite mails from this process instead of the shipped black-hole queue.
    // They still need an email connection (email.defaultConnection); without one each send logs an error.
    local: { mail: { delivery: 'InlineAuthnMailDispatcher' } },
  },
};
