---
"create-spinajs": patch
---

A new app reads its `.env` file with Node's own `process.loadEnvFile()`. A variable that the process already has still wins over the file.
