// Values equal the schema defaults (test/config-defaults.test.ts); actions lists every SCHEDULER_ACTIONS entry of
// @spinajs/scheduler. No runs.statuses: unset records every end status.
const auditScheduler = {
  audit: {
    scheduler: {
      trail: 'default',
      actions: ['run', 'cancel', 'retry', 'retry-failed', 'pause', 'resume', 'error-status', 'prune'],
      runs: {
        events: ['finished', 'paused'],
        schedules: ['*'],
        exclude: ['audit.*'],
      },
    },
  },
};

export default auditScheduler;
