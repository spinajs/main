# orm-history recipes

Task-sized walkthroughs of `@spinajs/orm-history`: tracking a model's changes, a row's timeline, the state of rows at a past date, who changed what, and erasure on request.

| Recipe | Use it when |
| --- | --- |
| [Keep a history of every change to a model](01-keep-a-history-of-a-model.md) | You need to know what a row looked like before and who changed it, without change-log code in your services |
| [Show the change timeline of a row](02-show-the-change-timeline-of-a-row.md) | A screen or support tool lists a record's changes with their authors, or a job follows a model's changes |
| [Read a row as it was at a past date](03-read-a-row-as-it-was.md) | A dispute or a report needs the values rows held at an instant, without guessing where history has gaps |
| [Find who changed a row and what else they changed](04-find-who-changed-what.md) | You review an incident, or report the changes of one user or one request |
| [Erase a customer's history on request](05-erase-a-row-history-on-request.md) | A person asks to be forgotten and their data sits in a tracked model's history |
