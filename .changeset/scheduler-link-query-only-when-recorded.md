---
"@spinajs/scheduler": patch
---

A retry, or a run that resumes another run, reads the trace of the attempt it continues only when its own span is recorded. An application without an exporter saves one query for each such run. The link is now added after the span has started, so a sampler no longer sees it when it decides.
