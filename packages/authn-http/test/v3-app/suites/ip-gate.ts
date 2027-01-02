import { FakeBackoffThrottle } from '@spinajs/authn-testing';

const MINUTE = { free: 3, baseDelayMs: 60_000, maxDelayMs: 60_000 };

/** The free attempts per ip of every flow under `ipThrottle()`. */
export const FREE = MINUTE.free;

/** For `fakes.throttle` of an app: every flow lets 3 attempts per ip through, then holds the ip for a minute. */
export const ipThrottle = () => new FakeBackoffThrottle({ login: { ip: MINUTE }, mfa: {}, reset: { ip: MINUTE }, reauth: {}, register: { ip: MINUTE }, resetAfterSeconds: 3600 });
