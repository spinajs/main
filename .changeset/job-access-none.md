---
"@spinajs/queue": minor
"@spinajs/compiler": minor
"@spinajs/eslint-plugin-authz": minor
"@spinajs/manifest": patch
"@spinajs/email": patch
"@spinajs/http-lazy-file-uploader": patch
"@spinajs/queue-templates-pdf": patch
---

A job can say that it needs no permission: `@Job({ runAs: 'initiator', access: 'none', reason: '...' })`. Nothing is checked before such a job; the decorator throws without a `reason`. `spinajs doctor` (AUTHZ004) and the lint rule `require-handler-access` accept it, except on a `runAs: 'system'` job, which still needs `@SystemTask(reason)`. The manifest records the reason as the access of the job. `EmailSend`, `LazyUploadJob` and `RenderPdfJob` declare it; what they may do does not change.
