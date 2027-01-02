import authz from '@spinajs/eslint-plugin-authz';

/** The plugin only warns; a job that ships in a package says which permission it needs. */
export const rule = authz.rules['require-handler-access'];

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/email/src/jobs/EmailSend.ts': 1,
  'packages/http-lazy-file-uploader/src/job.ts': 1,
  'packages/queue-templates-pdf/src/RenderPdfJob.ts': 1,
};
