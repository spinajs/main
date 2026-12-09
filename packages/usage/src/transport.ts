import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

export const POSTHOG_ENDPOINT = 'https://eu.i.posthog.com/i/v0/e/';
/** Public PostHog project key (write-only by design). Empty: the ping is skipped. */
export const POSTHOG_PROJECT_KEY = 'phc_wzV8TfMce6K7VWpLD4GkUgAjy9GiRTWsiVDrLTBJqgvh';

export type Transport = (url: string, body: string) => Promise<boolean>;

export function createTransport(timeoutMs = 2000): Transport {
  return (url, body) =>
    new Promise((resolve) => {
      const request = url.startsWith('https:') ? httpsRequest : httpRequest;
      const req = request(url, { method: 'POST', timeout: timeoutMs, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (res) => {
        res.resume();
        const status = res.statusCode ?? 0;
        resolve(status >= 200 && status < 300);
      });
      // Once connected, an unref'd socket does not keep the process alive; a pending connect still can, up to the timeout.
      req.on('socket', (socket) => socket.unref());
      req.on('timeout', () => req.destroy());
      req.on('error', () => resolve(false));
      req.end(body);
    });
}
