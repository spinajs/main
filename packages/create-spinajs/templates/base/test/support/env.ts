// With APP_ENV and NODE_ENV unset the app boots as development; the suites boot as test.
process.env.APP_ENV ??= 'test';
process.env.SPINAJS_USAGE_DISABLED ??= '1';
