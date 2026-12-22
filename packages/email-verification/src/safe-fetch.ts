import { Injectable } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { readCappedText } from '@spinajs/util';

export interface SafeFetchOptions {
  readonly timeoutMs: number;
  readonly maxBytes: number;
  readonly headers?: Record<string, string>;
}

export interface FetchedText {
  readonly status: number;
  readonly headers: Headers;
  readonly body: string;
}

export class ResponseTooLarge extends Error {
  public readonly name = 'ResponseTooLarge';
}

/** GET over https only: no redirect is followed, and the body is cut off at `maxBytes`. */
@Injectable()
export class SafeFetch {
  public async get(url: string, options: SafeFetchOptions): Promise<FetchedText> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new InvalidArgument('invalid URL');
    }
    if (parsed.protocol !== 'https:') {
      throw new InvalidArgument('only https URLs are fetched');
    }
    // fetch refuses userinfo with a TypeError that quotes the whole URL, credentials included.
    if (parsed.username !== '' || parsed.password !== '') {
      throw new InvalidArgument('URLs with a user name or password are not fetched');
    }
    let res: Response;
    try {
      res = await fetch(url, { method: 'GET', redirect: 'manual', headers: options.headers, signal: AbortSignal.timeout(options.timeoutMs) });
    } catch (err) {
      // undici quotes the whole header value in this error, and header values carry API keys.
      if (err instanceof TypeError && /header/i.test(err.message)) throw new InvalidArgument('invalid request header');
      throw err;
    }
    return { status: res.status, headers: res.headers, body: await readCappedText(res, options.maxBytes, () => new ResponseTooLarge(`response is larger than ${options.maxBytes} bytes`)) };
  }
}
