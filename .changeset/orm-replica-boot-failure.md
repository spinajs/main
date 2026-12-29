---
"@spinajs/orm": patch
---

A boot that fails while it creates a read replica closes the replicas opened before it; they stayed connected and their health checks kept running before.
