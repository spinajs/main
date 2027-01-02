import { noRawRequest } from '@spinajs/eslint-plugin-authz';

/** The shipped rule, for every package: an action names the values it works with, so each of them is checked. */
export const rule = noRawRequest;

// eslint.config.mjs turns the shipped rule on for these.
export const ignores = ['packages/{authn,authz}*/src/**'];

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/http-swagger/src/controllers/SwaggerController.ts': 1,
  'packages/queue-http-progress/src/controllers/JobsControllers.ts': 1,
  'packages/scheduler-http/src/controllers/SchedulesController.ts': 1,
  'packages/telemetry/src/controllers/Telemetry.ts': 2,
  // Applications override methods that get the request, so this signature changes only in a major release.
  'packages/upload/src/http/upload-controller.ts': 6,
  'packages/users-http/src/admin/controllers/Users/Security.ts': 3,
  'packages/users-http/src/admin/controllers/Users/Users.ts': 3,
  'packages/users-http/src/controllers/UserMetadataController.ts': 10,
};
