import { InvalidArgument, IOFail, UnexpectedServerError } from '@spinajs/exceptions';
import { Autoinject, Injectable, NewInstance } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log';
import { IEmail, EmailSender, EmailConnectionOptions, IEmailAttachement, attachmentFile, redactError, redactText } from '@spinajs/email';
import { Templates } from '@spinajs/templates';
import { BackoffType, ResiliencePipeline, ResiliencePipelineBuilder } from '@spinajs/util';
import * as nodemailer from 'nodemailer';
import { fs, getFs } from '@spinajs/fs';
import { isIP } from 'net';
import _ from 'lodash';
import { loggableEndpoint } from './loggable-endpoint.js';

// nodemailer sends `host` as written to the DNS servers, so a scheme, userinfo, port, path or query in it would be a DNS question
const NOT_A_HOST_NAME = /[@:/\\?#\s]/;

/** nodemailer reads `url` with the legacy url.parse(), which takes the user name of a broken-up userinfo for the host. */
function isDialledAsWritten(url: string): boolean {
  // url.parse() reads a backslash in the userinfo as '/' and takes the user name for the host; new URL() does not, for an smtp:, socks: or registered scheme
  if (url.slice(0, url.lastIndexOf('@') + 1).includes('\\')) return false;
  try {
    const parsed = new URL(url);
    return !`${parsed.pathname}${parsed.search}${parsed.hash}`.includes('@');
  } catch {
    return false;
  }
}

/** nodemailer parses only a non-empty string proxy, with url.parse() as well, and ignores every other value. */
function isMisreadProxy(proxy: unknown): boolean {
  return typeof proxy === 'string' && proxy !== '' && !isDialledAsWritten(proxy);
}

/** nodemailer's SMTP transport parses a `url` in the query of options.url again, with url.parse(), and dials that one. */
function isMisreadNestedUrl(url: string): boolean {
  const nested = new URL(url).searchParams.get('url');
  return nested !== null && nested !== '' && !isDialledAsWritten(nested);
}

/** A url replaces host; otherwise nodemailer looks a host that is not an IP address up as written. */
function isMisreadHost(url: string | undefined, host: unknown): boolean {
  return url === undefined && typeof host === 'string' && isIP(host) === 0 && NOT_A_HOST_NAME.test(host);
}

/** nodemailer's XOAuth2 emits an unhandled 'error' event for a service account without privateKey or user, which ends the process. */
function isIncompleteServiceAccount(auth: unknown, pooled: boolean): boolean {
  if (typeof auth !== 'object' || auth === null || String(Reflect.get(auth, 'type')).toUpperCase() !== 'OAUTH2') return false;
  const user: unknown = Reflect.get(auth, 'user');
  // without user or service the transport builds no OAuth2 login, so nothing is emitted; a pool builds one regardless
  if (!pooled && !user && !Reflect.get(auth, 'service')) return false;
  return Boolean(Reflect.get(auth, 'serviceClient')) && (!Reflect.get(auth, 'privateKey') || !user);
}

/** Without a pool, nodemailer drops an OAuth2 login that has neither user nor service and connects without AUTH. */
function isOAuth2WithoutUser(auth: unknown, pooled: boolean): boolean {
  if (pooled || typeof auth !== 'object' || auth === null || String(Reflect.get(auth, 'type')).toUpperCase() !== 'OAUTH2') return false;
  return !Reflect.get(auth, 'user') && !Reflect.get(auth, 'service');
}

type OAuth2Refusal = 'incomplete service account' | 'without user';

function oauth2RefusalText(refusal: OAuth2Refusal): string {
  return refusal === 'without user'
    ? 'has an OAuth2 auth without user: nodemailer would connect without logging in; set user'
    : 'has an OAuth2 service account (serviceClient) without privateKey or user: set both, or remove serviceClient';
}

/** A url replaces auth, so only an OAuth2 auth without one can be refused. */
function oauth2Refusal(url: string | undefined, auth: unknown, pooled: boolean): OAuth2Refusal | undefined {
  if (url !== undefined) return undefined;
  if (isIncompleteServiceAccount(auth, pooled)) return 'incomplete service account';
  return isOAuth2WithoutUser(auth, pooled) ? 'without user' : undefined;
}

/** With a url, nodemailer takes every option, the proxy too, from the url and ignores options.proxy. */
function proxyOf(url: string | undefined, options: object): unknown {
  return url === undefined ? _.get(options, 'proxy') : (new URL(url).searchParams.get('proxy') ?? undefined);
}

/** What a server that quotes the client's AUTH line sends back: the password, and its base64 as AUTH LOGIN and AUTH PLAIN send it. */
function credentialForms(user: unknown, pass: unknown): string[] {
  if (typeof pass !== 'string' || pass === '') return [];
  const name = typeof user === 'string' ? user : '';
  const encoded = [Buffer.from(pass).toString('base64'), Buffer.from(`\u0000${name}\u0000${pass}`).toString('base64')];
  // SMTP carries only the base64 forms; a raw password this short would match ordinary words of every reply
  const raw = pass.length >= 4 ? [pass] : [];
  // a server may quote the base64 without its padding
  return [...raw, ...encoded, ...encoded.map((form) => form.replace(/=+$/, ''))];
}

/** For an OAuth2 login: its secrets, and the AUTH XOAUTH2 argument as nodemailer builds it, base64 with and without padding. */
function oauth2Forms(options: unknown): string[] {
  if (typeof options !== 'object' || options === null || String(Reflect.get(options, 'type')).toUpperCase() !== 'OAUTH2') return [];
  const auth = options;
  const text = (key: string): string => {
    const value: unknown = Reflect.get(auth, key);
    return typeof value === 'string' ? value : '';
  };
  const token = text('accessToken');
  // the token request and its reply carry these raw; one this short would match ordinary words of every reply
  const raw = [token, text('refreshToken'), text('clientSecret')].filter((secret) => secret.length >= 4);
  const encoded = token === '' ? [] : [Buffer.from(`user=${text('user')}\u0001auth=Bearer ${token}\u0001\u0001`).toString('base64')];
  return [...raw, ...encoded, ...encoded.map((form) => form.replace(/=+$/, ''))];
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Every credential nodemailer may log in with: auth, and the userinfo of options.url and of a url in its query, which url.parse() hands over decoded. */
function credentialFormsOf(url: string | undefined, options: object): string[] {
  const urls = url === undefined ? [] : [url, new URL(url).searchParams.get('url')];
  const fromUrls = urls.flatMap((text) => {
    if (!text) return [];
    const parsed = new URL(text);
    return credentialForms(decoded(parsed.username), decoded(parsed.password));
  });
  return [...credentialForms(_.get(options, 'auth.user'), _.get(options, 'auth.pass')), ...oauth2Forms(_.get(options, 'auth')), ...fromUrls];
}

/**
 * nodemailer fetches a new access token after resolve() (at verify, at the first send, after each expiry), so a fetched token
 * cannot be listed; every AUTH XOAUTH2 argument of this user starts with the same base64, the whole 3-byte groups of its fixed prefix.
 */
function xoauth2Patterns(auth: unknown): RegExp[] {
  if (typeof auth !== 'object' || auth === null || String(Reflect.get(auth, 'type')).toUpperCase() !== 'OAUTH2') return [];
  const user: unknown = Reflect.get(auth, 'user');
  const prefix = Buffer.from(`user=${typeof user === 'string' ? user : ''}\u0001auth=Bearer `);
  const stable = prefix.subarray(0, prefix.length - (prefix.length % 3)).toString('base64').replace(/\+/g, '\\+');
  // the decoded argument delimits the token by \x01, a control character: everything up to it or to whitespace is the token
  return [new RegExp(`${stable}[A-Za-z0-9+/]*={0,2}`, 'g'), /Bearer\s+[^\s\p{Cc}]+/giu];
}

const KEPT_FIELDS = ['code', 'command', 'responseCode'];

/** The error itself, unless its message or SMTP response holds a credential form or shape: then a copy of the same name with them redacted, which keeps the fields the retry and callers read. */
function withoutCredentials(err: unknown, forms: readonly string[], patterns: readonly RegExp[]): unknown {
  if (!(err instanceof Error)) return err;
  const scrub = (text: string): string => patterns.reduce((current, pattern) => current.replace(pattern, '[redacted]'), redactText(text, forms));
  const response: unknown = Reflect.get(err, 'response');
  const message = scrub(err.message);
  const reply = typeof response === 'string' ? scrub(response) : response;
  if (message === err.message && reply === response) return err;
  const copy = new Error(message);
  copy.name = err.name;
  for (const field of KEPT_FIELDS) if (field in err) Reflect.set(copy, field, Reflect.get(err, field));
  if (reply !== undefined) Reflect.set(copy, 'response', reply);
  return copy;
}

// nodemailer logs its token request and the endpoint's reply as JSON: it masks only access_token (to 6 characters), and prints the rest whole
const OAUTH2_SECRET_FIELD = /"(access_token|refresh_token|client_secret|id_token)"\s*:\s*"(?:[^"\\]|\\.)*"/g;

const LOG_LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'];

/** A value nodemailer hands its logger, with the credential forms, shapes and OAuth2 secret fields redacted; an error becomes a redacted copy. */
function redactLogged(value: unknown, forms: readonly string[], patterns: readonly RegExp[]): unknown {
  if (value instanceof Error) return withoutCredentials(value, forms, patterns);
  if (typeof value !== 'string') return value;
  const text = patterns.reduce((current, pattern) => current.replace(pattern, '[redacted]'), redactText(value, forms));
  return text.replace(OAUTH2_SECRET_FIELD, '"$1":"[redacted]"');
}

/** nodemailer's log entries are flat: a copy one level deep, so nodemailer's own entry and error objects are never changed. */
function redactEntry(entry: unknown, forms: readonly string[], patterns: readonly RegExp[]): unknown {
  if (typeof entry !== 'object' || entry === null || entry instanceof Error) return redactLogged(entry, forms, patterns);
  return Object.fromEntries(Object.entries(entry).map(([key, value]) => [key, redactLogged(value, forms, patterns)]));
}

/**
 * An application's nodemailer logger object behind a new object that redacts every call; its methods are called on it,
 * so `this` stays the application's logger, and the application's object is not modified. Any other value is returned as it is.
 */
function redactingLogger(logger: unknown, forms: readonly string[], patterns: readonly RegExp[]): unknown {
  if (typeof logger !== 'object' || logger === null) return logger;
  const methods = LOG_LEVELS.flatMap((level) => {
    const method: unknown = Reflect.get(logger, level);
    if (typeof method !== 'function') return [];
    const call = (entry: unknown, ...rest: unknown[]): void => {
      Reflect.apply(method, logger, [redactEntry(entry, forms, patterns), ...rest.map((value) => redactLogged(value, forms, patterns))]);
    };
    return [[level, call]];
  });
  return methods.length === 0 ? logger : Object.fromEntries(methods);
}

/** The server as logs and errors print it: scheme, host and port, never the credentials or the query of a url. */
function loggableServer(url: string | undefined, host: unknown, port: unknown, secure: unknown): string {
  if (url !== undefined) return loggableEndpoint(url);
  const name = typeof host === 'string' && host !== '' ? host : 'localhost';
  const scheme = secure === true ? 'smtps' : 'smtp';
  // resolve() refused every host with userinfo, a path or a query before this runs
  return `${scheme}://${isIP(name) === 6 ? `[${name}]` : name}${typeof port === 'number' ? `:${port}` : ''}`;
}

@Injectable(EmailSender)
@NewInstance()
export class EmailSenderSmtp extends EmailSender {
  @Logger('email')
  protected Log: Log;

  @Autoinject(Templates)
  protected Templates: Templates;

  protected Transporter: nodemailer.Transporter;

  /**
   * In-process resilience pipeline guarding the SMTP send ( per-attempt timeout + retry ).
   */
  protected SendPipeline: ResiliencePipeline<nodemailer.SentMessageInfo>;

  /** Redacted from an SMTP error before it is logged or rethrown: a server may quote the client's AUTH line in its reply. */
  protected CredentialForms: string[] = [];

  /** Shapes redacted from an SMTP error beside the forms: an OAuth2 login's tokens are fetched after resolve(). */
  protected CredentialPatterns: RegExp[] = [];

  constructor(public Options: EmailConnectionOptions) {
    super();
  }

  /**
   * Builds the in-process resilience pipeline guarding the SMTP send
   * ( per-attempt timeout + exponential retry ). Extracted so the send
   * behavior can be tested hermetically without opening a real connection.
   */
  protected buildSendPipeline(): ResiliencePipeline<nodemailer.SentMessageInfo> {
    return new ResiliencePipelineBuilder<nodemailer.SentMessageInfo>()
      .addRetry({
        MaxRetryAttempts: this.Options.resilience?.retries ?? 2,
        Delay: this.Options.resilience?.delay ?? 500,
        BackoffType: BackoffType.Exponential,
        UseJitter: true,
        // SMTP 5xx replies are permanent rejections, repeating them cannot succeed
        ShouldHandle: ({ Error: error }) => error !== undefined && ((error as { responseCode?: number }).responseCode ?? 0) < 500,
      })
      .addTimeout(this.Options.resilience?.timeout ?? 30_000)
      .build();
  }

  public async resolve(): Promise<void> {

    await super.resolve();

    const options = Object.assign(
      {
        host: this.Options.host,
        port: this.Options.port,
        secure: this.Options.ssl, // true for 465, false for other ports
        // nodemailer attempts LOGIN whenever an auth object is present, even an empty one
        auth: this.Options.user || this.Options.password ? { user: this.Options.user, pass: this.Options.password } : undefined,
      },

      // all additional options merged
      this.Options.options,
    );

    // nodemailer dials a non-empty url and ignores host, port and auth then
    const option: unknown = _.get(options, 'url');
    const url = typeof option === 'string' && option !== '' ? option : undefined;
    if (url !== undefined && (!isDialledAsWritten(url) || isMisreadNestedUrl(url))) {
      throw new InvalidArgument(
        `Email smtp connection ${this.Options.name} has an options.url that is not a URL: percent-encode a '/', '?', '#', '@' or '\\' in its user name, password or query (%2F, %3F, %23, %40, %5C), or set user / password`,
      );
    }
    if (isMisreadProxy(proxyOf(url, options))) {
      throw new InvalidArgument(
        `Email smtp connection ${this.Options.name} has an options.proxy (or a proxy in options.url) that is not a URL: percent-encode a '/', '?', '#', '@' or '\\' in its user name, password or query (%2F, %3F, %23, %40, %5C)`,
      );
    }
    const host: unknown = options.host;
    if (isMisreadHost(url, host)) {
      throw new InvalidArgument(
        `Email smtp connection ${this.Options.name} has a host that is not a host name: set host to the server name or IP address alone (no scheme, port or brackets; the port goes in port), and the user name and password in user / password`,
      );
    }
    const refusal = oauth2Refusal(url, _.get(options, 'auth'), Boolean(_.get(options, 'pool')));
    if (refusal !== undefined) {
      throw new InvalidArgument(`Email smtp connection ${this.Options.name} ${oauth2RefusalText(refusal)}`);
    }
    const server = loggableServer(url, host, options.port, options.secure);
    this.CredentialForms = credentialFormsOf(url, options);
    this.CredentialPatterns = url === undefined ? xoauth2Patterns(_.get(options, 'auth')) : [];
    // options is this call's own merged copy: the application's configuration keeps its logger object
    Reflect.set(options, 'logger', redactingLogger(_.get(options, 'logger'), this.CredentialForms, this.CredentialPatterns));

    this.Log.info({ user: options.auth?.user, host: server, secure: options.secure }, 'Creating connection to smtp: ${user} at ${host}, secure: ${secure}');

    // create reusable transporter object using the default SMTP transport
    this.Transporter = nodemailer.createTransport(options);

    // in-process resilience applied only around the SMTP send. Queue-level retry
    // handles deferred sends once this pipeline gives up.
    this.SendPipeline = this.buildSendPipeline();

    try {
      // verify returns Promise<true> so always is true
      // we must catch exception
      await this.Transporter.verify();
    } catch (err) {
      const failure = withoutCredentials(err, this.CredentialForms, this.CredentialPatterns);
      this.Log.error({ error: failure, connection: this.Options.name, host: server }, 'Cannot verify smtp connection ${connection} (${host})');
      throw new UnexpectedServerError(`Cannot verify smtp connection ${this.Options.name} (${server})`, failure);
    }

    this.Log.success({ connection: this.Options.name, host: server }, 'Email smtp connection ${connection} on host ${host} established !');
  }

  public async send(email: IEmail): Promise<void> {
    if (!email.from && !this.Options.defaults?.mailFrom) {
      throw new IOFail(`Email from address is required. Please provide it in email or in configuration`);
    }

    // only resolve / download / render a template when one is actually provided.
    // text-only emails leave html undefined.
    let html: string | undefined;

    if (email.template) {
      // string template -> default template filesystem
      // IEmailTemplate object -> resolve its own fs provider
      // getFs() throws ResolveException for a name that is not registered
      const templateFs: fs | undefined = _.isString(email.template) ? this.defaultTemplateFs : getFs(email.template.fs);

      if (!templateFs) {
        throw new IOFail(`No filesystem to load email template from. Set email.templateFs, or fs of the template`);
      }

      this.Log.trace({ filesystem: templateFs.Name }, 'Using filesystem ${filesystem} to resolve email template');
      const tfile = await (_.isString(email.template) ? templateFs.download(email.template) : templateFs.download(email.template.file));
      this.Log.trace({ templateFile: tfile }, 'Resolved email template ${templateFile}');

      try {
        html = await this.Templates.render(tfile, { ...this.Options.templates?.defaults, ...email.model }, email.lang, email.redact ? { redact: email.redact } : undefined);
      } catch (err) {
        // template rendering is a deterministic failure - log & rethrow, do not retry
        const failure = redactError(err, email.redact);
        this.Log.error({ error: failure, templateFile: tfile, connection: this.Options.name }, 'Cannot render email template ${templateFile} for connection ${connection}');
        throw failure;
      }
    }

    const options = {
      from: email.from ?? this.Options.defaults?.mailFrom, // sender address
      to: email.to.join(','), // list of receivers
      cc: email.cc ? email.cc.join(',') : undefined,
      bcc: email.bcc ? email.bcc.join(',') : undefined,
      replyTo: email.replyTo,
      subject: email.subject, // Subject line
      text: email.text, // plain text body
      html, // rendered template or undefined for text-only emails
      attachments: [] as any[],
    };

    if (email.attachements) {
      options.attachments = await Promise.all(
        // A local path rather than content: nodemailer streams it, which suits bigger files.
        email.attachements.map(async (a: IEmailAttachement) => ({
          cid: a.cid,
          filename: a.name,
          path: await attachmentFile(a, this.DefaultFileProvider),
        })),
      );
    }

    let message: nodemailer.SentMessageInfo;
    try {
      // guard only the SMTP send with the resilience pipeline ( timeout + retry )
      message = await this.SendPipeline.execute(() => this.Transporter.sendMail(options));
    } catch (err) {
      // an SMTP response may quote the message back, secret values included
      const failure = redactError(withoutCredentials(err, this.CredentialForms, this.CredentialPatterns), email.redact);
      this.Log.error(
        { error: failure, connection: this.Options.name, subject: email.subject, recipients: email.to?.length ?? 0 },
        'Cannot send email for connection ${connection}, subject: ${subject}, recipients: ${recipients}',
      );
      throw failure;
    }

    this.Log.trace(
      { email: _.pick(email, ['from', 'to', 'cc', 'bcc', 'replyTo', 'subject']), messageId: message?.messageId, response: message?.response },
      'Sent email with data: ${email}, messageId: ${messageId}, response: ${response}',
    );
  }
}
