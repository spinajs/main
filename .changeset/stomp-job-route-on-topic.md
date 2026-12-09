---
"@spinajs/queue-stomp-transport": patch
---

A job class routed to a plain STOMP topic with `onEventFailure: 'retry'` on its route subscribes again. `subscribe()` refused it with "no consumer queue to retry into", although the option applies to events only and a failed job is republished to its topic. An event class on such a route is still refused.
