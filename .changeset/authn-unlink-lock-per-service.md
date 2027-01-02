---
"@spinajs/authn": patch
---

`AccountLinkService` holds the lock for parallel unlinks of one identity itself, no longer for the whole process. Two child containers over one link store now behave as two processes do: the store must guard the check and the delete of the last credential. Nothing changes for an application with one container.
