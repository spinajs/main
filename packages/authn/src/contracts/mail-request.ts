/** The answer to a request for a mail: 'accepted' tells nothing about whether an account exists or a mail goes out. */
export type MailRequestResult = { readonly status: 'accepted' } | { readonly status: 'throttled'; readonly retryAfterSeconds: number };
