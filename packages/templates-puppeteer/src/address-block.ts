import { promises as dns } from 'node:dns';
import { isIP } from 'node:net';
import type { HTTPRequest, Page } from 'puppeteer';
import { InvalidOption } from '@spinajs/exceptions';
import { cidrMatcher, parseCidr } from '@spinajs/util';

/** Schemes that open no connection. */
const LOCAL_SCHEMES = ['data:', 'blob:', 'about:'];

/**
 * Refuse the requests of `page` that go to one of `addresses` (IPs and CIDR subnets), except to `assetOrigin`.
 * A name is refused when any of its addresses is listed, or when it does not resolve.
 */
export async function blockAddresses(page: Page, addresses: string[], assetOrigin: string): Promise<void> {
  const isListed = cidrMatcher(addresses);
  if (!isListed) {
    const invalid = addresses.find((address) => parseCidr(address) === null);
    throw new InvalidOption(`blockedAddresses: ${JSON.stringify(invalid)} is not an IP address or a CIDR subnet without host bits`);
  }

  const isBlocked = async (address: string): Promise<boolean> => {
    const url = new URL(address);
    if (LOCAL_SCHEMES.includes(url.protocol) || url.origin === assetOrigin) {
      return false;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return true;
    }
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(host) !== 0) {
      return isListed(host);
    }
    return (await dns.lookup(host, { all: true })).some((resolved) => isListed(resolved.address));
  };

  const answer = async (request: HTTPRequest): Promise<void> => {
    const blocked = await isBlocked(request.url()).catch(() => true);
    // a listener that uses no priority may have answered already; a second answer throws
    if (!request.isInterceptResolutionHandled()) {
      // with a priority other listeners can take part, and an abort wins over a continue of the same priority
      await (blocked ? request.abort('blockedbyclient', 0) : request.continue({}, 0));
    }
  };

  // puppeteer types the listener as void, but waits for the promise it returns
  page.on('request', (request): unknown => answer(request));
  await page.setRequestInterception(true);
}
