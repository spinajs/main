---
"@spinajs/email": patch
---

`spinajs email-send` sends the mail. Before, it ended with `this.EmailSrv.send is not a function`, because it used the mail service before that had started.
