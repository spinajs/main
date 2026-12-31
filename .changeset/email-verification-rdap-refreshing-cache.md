---
"@spinajs/email-verification": major
---

`RdapVerifier` keeps its list of RDAP servers in a `RefreshingCache` of `@spinajs/util` instead of its own refresh code. The behaviour is the same: the list is loaded on first use and again after 24 hours, a failed load is tried again after 5 minutes, and the last good list stays in use until then.

Breaking: the functions `rdapCandidates`, `parseRdapBootstrap` and `registrationTime` are no longer exported. They are the protected methods `candidates(domain)`, `parseBootstrap(body)` and `registrationTime(body)` of `RdapVerifier`, so a subclass can override them:

```ts
@Injectable(DomainVerifier)
export class ExactDomainVerifier extends RdapVerifier {
  // before: not possible, verify() called the function rdapCandidates()
  protected candidates(domain: string): string[] {
    return [domain]; // never asks for a parent domain
  }
}
```

Breaking for a subclass: the protected members `Bootstrap`, `BootstrapRetryAt`, `BootstrapLoading` and `servers()` are gone. Write `await this.Servers.get()` instead of `await this.servers()`. An overridden `loadBootstrap()` now only loads the list or throws; keeping the last list is the job of `Servers`.
