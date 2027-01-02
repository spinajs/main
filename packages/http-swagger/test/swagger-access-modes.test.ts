import 'mocha';
import { expect } from 'chai';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

type Mode = 'public' | 'authenticated' | 'policy' | 'disabledPolicy' | 'unknownPolicy';
type Answers = Record<'anonymous' | 'signedIn' | 'withKey', Record<'spec' | 'ui' | 'uiAsset' | 'initScript', number>>;
interface Probed {
  answers: Answers;
  principalMiddleware: boolean;
  bootError?: string;
}

/** Each mode in a fresh process: the package config is read once per process and DI keeps the first server. */
function probe(mode: Mode): Probed {
  const run = spawnSync(process.execPath, ['--loader', 'ts-node/esm', '--experimental-specifier-resolution=node', resolve(process.cwd(), 'test', 'support', 'probe.access-mode.ts'), mode], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: { ...process.env, TS_NODE_PROJECT: resolve(process.cwd(), 'tsconfig.json') },
  });
  const match = /<<JSON\n([\s\S]*?)\nJSON>>/.exec(run.stdout);
  if (!match) throw new Error(`probe failed (${run.status}):\n${run.stdout}\n${run.stderr}`);
  const probed: Probed = JSON.parse(match[1]);
  return probed;
}

describe('http.swagger.access without authz', function () {
  this.timeout(300000);

  it("'public' serves the spec and the page to everyone", () => {
    const { answers: a, principalMiddleware } = probe('public');
    expect([a.anonymous.spec, a.anonymous.ui, a.signedIn.spec, a.signedIn.ui]).to.deep.equal([200, 200, 200, 200]);
    expect(principalMiddleware, 'authz-http must not be loaded').to.equal(false);
  });

  it("'authenticated' answers 401 to an anonymous caller, 200 to a signed-in one, and keeps the static files public", () => {
    const { answers: a } = probe('authenticated');
    expect([a.anonymous.spec, a.anonymous.ui]).to.deep.equal([401, 401]);
    expect([a.signedIn.spec, a.signedIn.ui]).to.deep.equal([200, 200]);
    expect([a.anonymous.uiAsset, a.anonymous.initScript]).to.deep.equal([200, 200]);
  });

  it('{ policy } lets the named policy decide, signed in or not', () => {
    const { answers: a } = probe('policy');
    expect([a.anonymous.spec, a.anonymous.ui, a.signedIn.spec]).to.deep.equal([403, 403, 403]);
    expect([a.withKey.spec, a.withKey.ui]).to.deep.equal([200, 200]);
    expect([a.anonymous.uiAsset, a.anonymous.initScript]).to.deep.equal([200, 200]);
  });

  it('a named policy decides even when its isEnabled() returns false', () => {
    const { answers: a } = probe('disabledPolicy');
    expect([a.anonymous.spec, a.anonymous.ui]).to.deep.equal([403, 403]);
  });

  it('a policy name that matches no registered policy fails the boot', () => {
    expect(probe('unknownPolicy').bootError).to.match(/http\.swagger\.access\.policy.*NoSuchDocsPolicy/);
  });
});
