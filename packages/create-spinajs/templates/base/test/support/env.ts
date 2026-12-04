// An unset APP_ENV boots as production; the suites boot as test.
process.env.APP_ENV ??= 'test';
process.env.SPINAJS_USAGE_DISABLED ??= '1';
