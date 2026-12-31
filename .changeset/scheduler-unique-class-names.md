---
"@spinajs/scheduler": major
---

**Breaking:** two schedules with two different task classes of one class name are refused at start when the container would run one task for both. The container knows a class by its name, so until now the task that was built first ran for both schedules. The error is a `ScheduleValidationError` that names the class and both schedules; it stops the scheduler, `SchedulerService` and the `scheduler:*` commands. Not refused, because each schedule runs its own task: classes the container does not share (`@NewInstance()`), and schedules in emit mode, whose task is never called, unless that class is registered in the container.

A `scheduler.schedules[]` entry whose `task` is the name of two different `@Schedule` classes is refused as well. Until now it took the class declared first.

**This can stop an application that starts today.** What to do: rename one of the two classes, not the schedule. If an entry has the old class name in `task`, change it as well. Schedules, runs, history and error groups are stored under the name given to `@Schedule`, so they stay. The class name is stored only inside the definition of the schedule, which the scheduler writes again at the next start; the next run time and a pause do not change.

After the rename the second schedule runs its own task, perhaps for the first time. Its earlier runs may be runs of the other task: check what was not done, and start a new run instead of resuming an old one, because a resumed run takes over the step results of the old one.
