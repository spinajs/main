const queue = {
  queue: {
    // by default, all messages are sent to black hole
    // becouse some modules use queues to pass events eg. user login
    // but not always in project we want to use queue or have queue server
    default: 'black-hole',
    connections: [
      {
        name: 'black-hole',
        service: 'BlackHoleQueueClient',
      },
    ],

    // Skip re-executing a job whose tracking row ( queue_jobs ) is already terminal
    // ( success / error / dead ). Messaging is at-least-once, so duplicates happen on
    // consumer crash and broker failover - dedup keeps jobs idempotent. Defaults to true.
    deduplicate: true,

    // Per-subscription deduplication of events through @spinajs/idempotency, and how long a handled MessageId is kept.
    deduplicateEvents: false,
    deduplicateTtl: '7d',

    // Periodic cleanup of tracked jobs ( queue_jobs rows ). The `service` selects the
    // JobRetentionService implementation; swap it to plug in a custom purge strategy.
    // Disabled by default - set `enabled: true` and a `maxAge` ( ms ) to opt in.
    retention: {
      service: 'DefaultJobRetentionService',
      enabled: false,
      interval: 60 * 60 * 1000, // how often ( ms ) to run the purge
      // maxAge: 7 * 24 * 60 * 60 * 1000, // delete terminal jobs older than this ( ms )
      // statuses: ['success', 'error', 'dead'], // which statuses to purge
    },

    // Throttle job progress persistence so a chatty job doesn't write to the DB on every
    // callback. A non-final, meta-less progress update is skipped unless it moved at least
    // `minDelta` % or `minInterval` ms have passed since the last persisted write.
    progress: {
      minDelta: 5, // minimum progress delta ( % ) between throttled writes
      minInterval: 1000, // minimum time ( ms ) between throttled writes
    },

    // Transactional outbox, off by default ( docs/queue/10-outbox.md ). `connections` is not listed: config arrays
    // concatenate, so a shipped list would add itself to the app's; the schema default is ['default'].
    outbox: {
      enabled: false,
      relay: true,
      mode: 'when-in-transaction',
      tick: 1000,
      batchSize: 100,
      claimTtl: 30_000,
      maxPublishMs: 10_000,
      maxAge: '24h',
      backoff: { backoff: 'exponential', delay: '1s', maxDelay: '5m' },
      retention: '7d',
    },
  },
};

export default queue;
