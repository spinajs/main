# HTTP and network helpers

Small readers for HTTP answers and addresses: the delay a `Retry-After` header asks for, which failures are worth repeating, a retry policy for background pushes, a failed call as a log line may show it, a capped response body, and CIDR ranges.

## How it works

| Function | Behaviour |
| --- | --- |
| `retryAfterMs(header, now = Date.now())` | The delay in milliseconds a `Retry-After` header value asks for, as delta seconds (a number or a numeric string) or as an HTTP date; a list takes its first element. `undefined` for no usable value, never negative |
| `isRetryableHttpStatus(status, statuses = [429, 502, 503, 504])` | `true` when there is no response (`status` is `undefined`: network, timeout or DNS failure) or the status is in `statuses` |
| `httpPushRetry()` | A `ResiliencePipeline<void>` for a background push such as a batch of logs: 5 retries, exponential from 1 s to 5 s with jitter, or as long as `Retry-After` asks, at most 5 s. Only failures `isRetryableHttpStatus` accepts are retried |
| `loggableHttpError(error, endpoint)` | `{ name, message, code?, status? }` of a failed call, the message redacted as by [`loggableReason`](16-endpoints-in-logs.md) |
| `readCappedText(response, maxBytes, onOverflow)` | The body of a `fetch` response as UTF-8 text. Past `maxBytes` the stream is cancelled and the error `onOverflow()` returns is thrown; a response without a body gives `''` |
| `parseCidr(value)` | An `ICidr`, `{ network, prefix, type: 'ipv4' \| 'ipv6' }`, for `10.0.0.0/8`, `2001:db8::/32` or a single address; `null` when it is malformed, carries a zone id (`%eth0`) or has host bits set (`10.0.0.1/8`), so a typo cannot widen a range |
| `cidrMatcher(cidrs)` | A test `(ip) => boolean` for "the address lies in one of `cidrs`", or `null` when any entry is malformed. An address that is no IP, or carries a zone id, matches nothing. IPv4 and IPv4-mapped IPv6 forms match each other |
| `throttleIp(ip, v6Prefix)` | The throttle key of a client address: IPv6 masked to `<network>/<prefix>`; see [below](#a-throttle-key-for-a-client-address) |
| `backoffDelayMs(params, n)` | The wait in milliseconds after counted attempt `n` (from 1): `0` while `n < free`, then `min(baseDelayMs × 2^(n − free), maxDelayMs)` |

### Push in the background and log a failure

```ts
import { httpPushRetry, isRetryableHttpStatus, loggableHttpError } from '@spinajs/util';

const retry = httpPushRetry();

try {
  await retry.execute(() => axios.post(endpoint, batch).then(() => undefined));
} catch (err) {
  const error = loggableHttpError(err, endpoint);
  log.error({ error }, 'Push failed');
  if (isRetryableHttpStatus(error.status)) requeue(batch);
}
```

### A throttle key for a client address

One IPv6 client usually owns a whole /64, so a limit per full address gives it a fresh count per address. `throttleIp(ip, v6Prefix)` turns a client address into its key:

| Input | Result |
| --- | --- |
| IPv6, `2001:db8:abcd:12:1:2:3:4` with prefix `64` | The masked network in RFC 5952 form plus the prefix: `2001:db8:abcd:12::/64` |
| IPv6 with a zone id (`fe80::1%eth0`) | The zone id is dropped before masking |
| IPv4-mapped IPv6 (`::ffff:203.0.113.9`) | Unchanged: it is an IPv4 client on a dual-stack socket |
| IPv4, or a string that is not an address | Unchanged |

`v6Prefix` must be an integer from 16 to 128, otherwise it throws `InvalidArgument`. `DEFAULT_IPV6_PREFIX` is `64`. It only masks: pass the address your proxy setup trusts, not a client-set header. `@spinajs/authn` keys every `ip` throttle key this way with `authn.throttle.ipv6Prefix` (see [Throttling](../authn/05-throttling.md#keys-the-service-builds)), and `@spinajs/http` its limits with `http.throttle.ipv6Prefix` (see [Throttling](../http/18-throttling.md#how-it-works)).

## Important behaviour

- `httpPushRetry` and `loggableHttpError` read `error.response.status`, and the first also `error.response.headers['retry-after']`, as an axios error has them. A `fetch` answer does not reject: throw an error with that `response`. An error without a `response` counts as a network failure and is retried.
- Never log the error of an HTTP client itself: it holds the request with its URL and headers.
- `retryAfterMs` takes the header value, not an HTTP client error; read the value from the response headers of your client first.
- `readCappedText` ignores a failure of the cancel itself, so the overflow error is always the one thrown.

## Related

- [Resilience pipeline](07-resilience-pipeline.md#shouldhandle-a-custom-predicate): retry by status and wait as long as `Retry-After` asks.
- [`@spinajs/throttle`](../throttle/01-throttle.md): growing waits on keys such as the ones `throttleIp` builds.
- [Endpoints in logs](16-endpoints-in-logs.md): print the address of a server without its credentials.
