---
"@spinajs/queue-amqp-transport": patch
---

The redelivery of a delivery whose retry copy the broker refused publishes the refused decision again instead of running the handler. Before, every refused round ran the job again: `x-retry-count` stayed the same, but `QueueService` counted each run on the job row, so after `MaxAttempts` refused rounds the row was `dead` and the next delivery was acked without a dead letter. `RefusedRetries` now keeps the decision beside the refusal count; `executeRetry()` is a new protected member and `refusedRetryHold()` takes the decision.
