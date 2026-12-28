---
"@spinajs/log-common": patch
---

`renderValue()` keeps a `$` in a field value: `log.info({ price: '$5' }, 'paid ${price}')` logs `paid "$5"`, no longer `paid "\u00245"`. If your application has a log target of its own, it must not pass a finished message or a rendered line to `format()` as the layout: a `${env:NAME}` in a field value would then be expanded, and the escape no longer prevents that. Give `format()` the layout from the configuration and the entry's `Variables`, once.
