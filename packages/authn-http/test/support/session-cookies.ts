import { bindConfigurationContainer } from '@spinajs/configuration';
import { fakeContainer } from '@spinajs/testing';

import { SessionCookies } from '../../src/session-cookie.js';

/** The session cookie service over `values`, for a middleware or controller a test builds by hand. */
export const sessionCookies = (values: Record<string, unknown> = {}): SessionCookies => bindConfigurationContainer(new SessionCookies(), fakeContainer({ 'authn.session.cookie': { name: 'ssid' }, ...values }));
