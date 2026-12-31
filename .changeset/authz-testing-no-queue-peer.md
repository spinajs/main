---
"@spinajs/authz-testing": major
---

The behaviour part `B27.queue` and the second node of the queue lane are removed: `QueuePeer`, `QueueHandle.peer()` and `laneSteps.eventually()`. Remove `'B27.queue'` from the list you give to `runBehaviour()` and `peer()` from your own `queue` handle; nothing replaces them. The parts `bus`, `domains`, `cache` and `store` of `B27` still check that a published change drops cached decisions.
