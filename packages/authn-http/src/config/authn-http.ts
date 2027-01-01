import { packageLibDir } from '@spinajs/util';

import { CSRF_REFUSAL_LOG_FILTERS } from '../middleware/csrf-log.js';

const authnHttp = {
  http: {
    bot: {
      // A name is sent as the action, and reCAPTCHA v3 allows only letters, digits, / and _ there.
      checks: {
        login: { verifier: 'recaptcha-v3' },
        register: { verifier: 'recaptcha-v3' },
        password_reset: { verifier: 'recaptcha-v3' },
        code_request: { verifier: 'recaptcha-v3' },
        passkey_challenge: { verifier: 'recaptcha-v3' },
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
