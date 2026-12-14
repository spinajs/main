# email-verification recipes

Task-first guides to `@spinajs/email-verification`: refusing throwaway and dead email domains at sign-up and in your own forms, keeping the domain lists current, adding domain-age and external API checks, and answering support when an address is refused. Each store package has its own page: [`-orm`](../../email-verification-orm/README.md), [`-redis`](../../email-verification-redis/README.md), [`-dynamodb`](../../email-verification-dynamodb/README.md).

| Recipe | Use it when |
| --- | --- |
| [Refuse throwaway and dead email domains](01-refuse-throwaway-addresses.md) | Sign-ups, invites, email changes or your own forms must not accept disposable or unreachable domains |
| [Keep the domain lists up to date](02-keep-domain-lists-up-to-date.md) | The block lists must follow new throwaway domains, and you add entries of your own |
| [Refuse new domains and ask a domain-check API](03-refuse-new-domains-and-ask-an-api.md) | Fraud comes from freshly registered domains, or you trust an external reputation service |
| [Find out why an address was refused and let it through](04-find-out-why-an-address-was-refused.md) | Support gets "my address is not accepted", or you build an override page for operators |
