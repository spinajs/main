# log-source-graphana-loki recipes

Task-first guides to the Grafana Loki log target: shipping logs with cheap labels, Grafana Cloud credentials, and keeping entries through Loki outages.

| Recipe | Use it when |
| --- | --- |
| [Ship logs to Grafana Loki with labels that stay cheap](01-ship-logs-to-loki.md) | A service should log to self-hosted Loki or Grafana Cloud, searchable by app, environment, logger and level |
| [Keep logs when Loki is down](02-keep-logs-when-loki-is-down.md) | Entries must survive Loki outages and bad credentials, with bounded memory |

For logging in general (rules, layouts, request context, other sinks) see the [log recipes](../../log/recipes/README.md).
