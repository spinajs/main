---
"@spinajs/telemetry": patch
---

From the 3.x merge-up (#900): Breaking: /telemetry/ready reports a thrown check as 'the check threw' (the error goes to the log) and omits `data.error` without `probeDetail`.
