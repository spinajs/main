---
"@spinajs/scheduler": minor
---

`SchedulerActionHook`: a port that wraps every operator action of `SchedulerService` (`runNow`, `cancel`, `retry`, `retryFailed`, `pause`, `resume`, `setErrorStatus`, `prune`), its checks included. A hook sees who asked for what (`SchedulerActionInfo`) and what the action did (`SchedulerActionDetails`), can refuse the action by throwing before `next()`, and sees its error. Hooks are resolved on every action and ordered by `order`. None is registered by default: nothing changes for an application that registers none.
