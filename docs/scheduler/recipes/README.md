# scheduler recipes

Task-first guides to `@spinajs/scheduler`: recurring jobs that run once across replicas, retries that resume, on-demand and inline runs, operating runs, handing work to the queue, alerting and testing with a fake clock.

| Recipe | Use it when |
| --- | --- |
| [Run a recurring job once across replicas](01-run-a-recurring-job.md) | A job runs on a cron or an interval and the app has more than one replica |
| [Retry a failed job and resume where it stopped](02-retry-and-resume.md) | A job calls systems that fail now and then, and finished phases must not repeat |
| [Start a run on demand with parameters](03-run-on-demand.md) | An admin action, an endpoint or an operator starts a job with input |
| [Track work you run yourself as a run](04-track-inline-work.md) | App code does the work now, but it must be recorded and kept apart from scheduled runs |
| [Inspect, cancel, retry and pause runs](05-operate-runs.md) | You build an admin page or an ops script, or a schedule broke after a deploy |
| [Hand each occurrence to a queue worker](06-emit-to-the-queue.md) | Heavy work belongs on queue workers, started on a timetable |
| [Get alerted when a schedule keeps failing](07-alert-on-failures.md) | Failures must reach people, and a broken job should stop by itself |
| [Test a schedule with a fake clock](08-test-with-a-fake-clock.md) | A test must prove when a job fires and what its runs stored |
