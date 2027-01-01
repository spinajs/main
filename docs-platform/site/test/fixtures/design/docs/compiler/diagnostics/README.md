# Diagnostic codes

Every code `spinajs doctor` and `spinajs build` can report.

Codes marked **doctor** come from `spinajs doctor`.

## DI · Dependency injection

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [DI001](DI001.md) | error | `spinajs doctor` | An injected token nothing registers. |
| [DI002](DI002.md) | error / warning | `spinajs build`, `spinajs doctor` | A dependency cycle, or an `optional` edge in it. |

## TYP · Runtime types

| Code | Severity | Reported by | What it finds |
| --- | --- | --- | --- |
| [TYP001](TYP001.md) | info | `spinajs build` | A class that is not exported. |

## Related

- [Tooling](../../tooling.md)
