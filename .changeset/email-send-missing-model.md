---
"@spinajs/email": patch
---

`email-send` fails and sends nothing when the file given with `--model` does not exist. Before, it ignored the wrong path; where the command could send at all, because the application had already started the mail service, the mail went out with an empty model.
