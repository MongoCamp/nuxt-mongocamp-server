# Request Logging & Metrics

The request logging and micrometer plugins of the Scala server are part of the core now. Both are **off by default** and need a restart after a change.

## Request logging

```bash
REQUESTLOGGING_ENABLED=true
```

Every request is written as a document into `<AUTH_PREFIX>request_logging` (`mc_request_logging`), in the same shape as the Scala plugin. A database where the plugin was active keeps logging, because the stored setting applies.

For your own log format, listen to `http:requestCompleted` instead (see [Events](/extensions/events)).

## Metrics

```bash
METRICS_ENABLED=true
```

| Route | Content |
| --- | --- |
| `GET /system/monitoring/jvm` | Node.js runtime metrics (`nodejs_*`). The name is kept from the JVM era |
| `GET /system/monitoring/system` | process and host metrics |
| `GET /system/monitoring/mongodb` | MongoDB metrics selected by `METRICS_MONGODB_*` |
| `GET /system/monitoring/events` | counters of the events |
| `GET /system/monitoring/prometheus` | everything in Prometheus text format |

All routes need an administrator. To let Prometheus scrape them, give it a user with an API key:

```yaml
scrape_configs:
  - job_name: mongocamp
    metrics_path: /system/monitoring/prometheus
    static_configs:
      - targets: ['mongocamp:8080']
    http_headers:
      X-AUTH-APIKEY:
        values: ['<api key of an admin user>']
```

### MongoDB metrics

Select the groups with `METRICS_MONGODB_DATABASE`, `_COLLECTIONS` (a list of names), `_CONNECTIONS`, `_NETWORK`, `_OPERATION`, `_SERVER`, `_COMMAND` and `_CONNECTIONPOOL`.

### Snapshots in the database

`LOGGING_METRICS_MONGODB_JVM`, `_SYSTEM`, `_MONGO` and `_EVENT` write a snapshot of their category into `monitoring_*` collections every `LOGGING_METRICS_MONGODB_STEP` (default 60 minutes).
