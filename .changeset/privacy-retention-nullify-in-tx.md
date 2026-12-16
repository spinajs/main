---
"@spinajs/privacy": patch
---

Retention nullifies the keys into an expired row inside the delete's transaction, and only for the rows still expired when it reads them there. A row refreshed since the run's first read keeps its references, and a refreshed row without references no longer fails its model.
