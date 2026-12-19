---
"@spinajs/scheduler": patch
---

From the 3.x merge-up (#928): a schedule that keeps failing warns once per cause until it succeeds again, later failures with a known cause and attempts that will be retried log at `debug`, and the first success after failures logs one `info` line with the failure count.
