# Mail language

`IEmail.lang` picks the language a mail template is rendered in. One template file serves every language: the texts are phrases, and the template engine translates them with [`@spinajs/intl`](../intl/README.md). The package does **not** pick a template file per language and does **not** translate the subject.

## How it works

1. The transport downloads the template file and calls `Templates.render(file, model, email.lang)`.
2. The Handlebars, MJML and Pug engines use `email.lang` as the render language. Without it they use [`guessLanguage()`](../intl/04-request-language.md): the language of the current request, else `intl.defaultLocale`.
3. `__` and `__n` in the template look the phrase up in the table of that language. A missing phrase prints as written; see [Translating text](../intl/01-translating-text.md#important-behaviour).

```handlebars
{{!-- welcome.handlebars --}}
<p>{{__ "Hello %s" name}}</p>
<p>{{__n "%d items" count}}</p>
```

With `locales/pl.json` holding both phrases, `lang: 'pl'`, `name: 'Anna'` and `count: 3` give `Witaj Anna` and `3 rzeczy`.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `intl.defaultLocale` | `string` | `'en'` | a loaded locale | Language of a mail without `lang` outside a request. |
| `system.dirs.locales` | `string[]` | `[]` | directories | Where the phrase files are; see [Translation sources](../intl/03-translation-sources.md). |
| `email.password.lang` | `string` | not set | a loaded locale | Language of the [password mails](08-password-mailer.md) that name none. |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Translations | `Intl`, singleton | `SpineJsInternationalizationFromJson` | your subclass | [Custom `Intl` service](../intl/05-custom-intl-service.md) |

## Important behaviour

- **A deferred mail loses the request language.** The queue job carries `lang`, not the context of the request that queued it. A worker renders a mail without `lang` in `intl.defaultLocale`.
- **The language is not checked.** With a `lang` that has no phrase table, `__` uses the table of the current locale and `__n` [prints the raw plural object](../intl/02-plural-forms.md#important-behaviour) into the mail.
- **The subject is sent as given.** Translate it yourself before `send()`.
- **The recipient's language is not the caller's.** Inside a request a mail without `lang` uses the language of the user who made the request, also when it goes to somebody else.

## Best practices

- Always set `lang` from the recipient's profile, after a check against `Object.keys(intl.Locales)`.
- For a layout that differs per language, keep one file per language and build the `template` name yourself.

## Examples

### Send an order mail in the customer's language

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { EmailService } from '@spinajs/email';
import { defaultLanguage, Intl } from '@spinajs/intl';

interface Customer {
  email: string;
  name: string;
  language?: string;
}

@Injectable()
export class OrderMailer {
  @Autoinject(EmailService)
  protected Emails: EmailService;

  @Autoinject(Intl)
  protected Translations: Intl;

  @Config('email.defaultConnection')
  protected Connection: string;

  public async sendShipped(customer: Customer, orderNo: string): Promise<void> {
    const known = Object.keys(this.Translations.Locales);
    const lang = customer.language && known.includes(customer.language) ? customer.language : defaultLanguage();

    await this.Emails.sendDeferred({
      connection: this.Connection,
      to: [customer.email],
      subject: this.Translations.__({ phrase: 'Order %s shipped', locale: lang }, orderNo),
      template: 'order-shipped.handlebars',
      model: { name: customer.name, orderNo },
      lang,
      tag: 'orders',
    });
  }
}
```

## Related

- [Sending email](01-sending-email.md#the-iemail-shape): `lang`, `template` and `model`.
- [Deferred sending](04-deferred-sending.md): what a queued mail carries.
- [Rendering Handlebars templates](../templates-handlebars/01-rendering-templates.md) and [MJML templates](../template-mjml/01-rendering-mjml-templates.md): the `__` helpers in a template.
