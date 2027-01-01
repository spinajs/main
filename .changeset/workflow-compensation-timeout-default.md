---
"@spinajs/workflow": minor
---

`workflow.compensationTimeout` has a default of its own, 180000 ms (3 minutes), and no longer follows `workflow.leaseTtl`: a compensation runs under the heartbeat, so its limit has nothing to do with the lease. This concerns an application that sets `leaseTtl` and not `compensationTimeout`. With `leaseTtl: 300000` the limit was 15 minutes and is now 3; set `compensationTimeout: 900000` to keep it. With a `leaseTtl` below 60000 the limit gets longer.
