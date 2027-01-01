import 'mocha';
import { expect } from 'chai';
import type { Class } from '@spinajs/di';
import { RealIp, parseTrustProxy } from '@spinajs/http';
import type { ProxyTrust } from '@spinajs/http';
import { BaseSocketController, Command, Connection, SocketConnection, SocketController } from '@spinajs/http-socket';

import { AuthnRealIp } from '../../src/middleware/client-ip.js';
import { AUTHN_PROBE_PATH } from '../v3/probe.js';
import { Client, bootApp, startApp, stopApp } from '../v3-app/app.js';
import { closeSockets, command, connected, resultOf, socketTo, startSockets } from './support.js';

const CLIENT = '203.0.113.7';
const LOOPBACK = /^(127\.0\.0\.1|::1)$/;

@SocketController('clientaddr')
export class ClientAddressProbe extends BaseSocketController {
  @Command('where')
  public async where(@Connection() conn: SocketConnection) {
    return conn.handshake.address;
  }
}

/** An app's RealIp: AuthnRealIp trusting the loopback proxy in code, whatever the settings say. */
class AppRealIp extends AuthnRealIp {
  protected override proxyTrust(): ProxyTrust {
    return parseTrustProxy('loopback', 'AppRealIp');
  }
}

const trust = (authnTrust: unknown, httpTrust: unknown) => ({ 'authn.http.trustProxy': authnTrust, 'http.trustProxy': httpTrust });

async function start(authnTrust: unknown, httpTrust: unknown, realIp?: Class<RealIp>): Promise<void> {
  await startApp({ config: trust(authnTrust, httpTrust), register: (c) => realIp && c.register(realIp).as(RealIp) });
  await startSockets(60000);
}

async function socketAddress(): Promise<string> {
  const socket = socketTo({ headers: { 'x-forwarded-for': CLIENT } });
  await connected(socket);
  return resultOf(await command<string>(socket, 'clientaddr.where'));
}

async function requestAddress(): Promise<string | null> {
  const res = await new Client().get(`/${AUTHN_PROBE_PATH}`, { 'X-Forwarded-For': CLIENT });
  return (res.body as { clientIp: string | null }).clientIp;
}

describe('@spinajs/authn-http/socket: a socket gets the client address AuthnRealIp gives a request', function () {
  this.timeout(60000);

  afterEach(async () => {
    closeSockets();
    await stopApp();
  });

  it('an app RealIp over AuthnRealIp gives the socket and the request one client, whatever the settings say', async () => {
    await start(0, 0, AppRealIp);

    const address = await socketAddress();
    expect(address).to.equal(CLIENT);
    expect(await requestAddress()).to.equal(address);
  });

  it('authn.http.trustProxy wins over http.trustProxy', async () => {
    await start([], 'loopback');

    const address = await socketAddress();
    expect(address).to.match(LOOPBACK);
    expect(await requestAddress()).to.equal(address);
  });

  it('authn.http.trustProxy: false does not fall back to http.trustProxy', async () => {
    await start(false, 'loopback');

    const address = await socketAddress();
    expect(address).to.match(LOOPBACK);
    expect(await requestAddress()).to.equal(address);
  });

  it('a null authn.http.trustProxy falls back to http.trustProxy', async () => {
    await start(null, 1);

    expect(await socketAddress()).to.equal(CLIENT);
    expect(await requestAddress()).to.equal(CLIENT);
  });

  it('refuses to start the socket server with a bad authn.http.trustProxy entry', async () => {
    // Passes the schema, which judges IPv6 by its characters only.
    await bootApp({ config: trust(['fe80:::1'], undefined) });

    const failure = await startSockets(60000).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect((failure as Error | undefined)?.message).to.match(/authn\.http\.trustProxy entry "fe80:::1"/);
  });
});
