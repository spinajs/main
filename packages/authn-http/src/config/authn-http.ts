import { packageLibDir } from '@spinajs/util';

import { CSRF_REFUSAL_LOG_FILTERS } from '../middleware/csrf-log.js';

const authnHttp = {
  authn: {
    http: {
      registration: {
        // Tell the owner of a taken address that someone tried to register with it.
        notifyExisting: true,
      },
      hooks: {
        // authn.request runs on every request: off unless an app needs it.
        request: false,
      },
      admin: {
        basePath: 'authn/admin/users',
      },
      // No logout.clearSiteData here: config arrays concatenate, so an app could never shorten the list.
    },
  },
  http: {
    bot: {
      // reCAPTCHA v3 actions allow only letters, digits, / and _, hence the underscores.
      checks: {
        login: { enabled: false, verifier: 'recaptcha-v3', action: 'login', onUnavailable: 'refuse' },
        register: { enabled: false, verifier: 'recaptcha-v3', action: 'register', onUnavailable: 'refuse' },
        password_reset: { enabled: false, verifier: 'recaptcha-v3', action: 'password_reset', onUnavailable: 'refuse' },
        code_request: { enabled: false, verifier: 'recaptcha-v3', action: 'code_request', onUnavailable: 'refuse' },
        passkey_challenge: { enabled: false, verifier: 'recaptcha-v3', action: 'passkey_challenge', onUnavailable: 'refuse' },
      },
    },
  },
  system: {
    dirs: {
      // Controllers are found by a filesystem scan, not by import.
      controllers: [packageLibDir('authn-http', 'v3/controllers')],
      cli: [packageLibDir('authn-http', 'cli')],
    },
  },
  // Config arrays concatenate, so these join the app's own logger.filters.
  logger: {
    filters: CSRF_REFUSAL_LOG_FILTERS,
  },
};

export default authnHttp;
