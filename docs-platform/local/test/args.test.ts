import { describe, expect, it } from 'vitest';

import { CliUsageError, DEFAULT_HTTP_PORT, parseCliArgs } from '../src/args.ts';

describe('parseCliArgs', () => {
  it('defaults to stdio over the checkout, watching, without a site origin', () => {
    expect(parseCliArgs([], {})).toEqual({
      repo: undefined,
      http: false,
      port: DEFAULT_HTTP_PORT,
      index: undefined,
      cacheDir: undefined,
      siteOrigin: undefined,
      repoUrl: undefined,
      watch: true,
      printConfig: false,
      help: false,
    });
  });

  it('reads every flag', () => {
    expect(
      parseCliArgs(
        ['--repo', '.', '--http', '--port', '0', '--cache-dir', 'c', '--site-origin', 'https://docs.test/', '--repo-url', 'https://git.test/a/b', '--no-watch'],
        {},
      ),
    ).toMatchObject({ repo: '.', http: true, port: 0, cacheDir: 'c', siteOrigin: 'https://docs.test', repoUrl: 'https://git.test/a/b', watch: false });
  });

  it('takes the site origin from DOCS_SITE_ORIGIN unless the flag is given', () => {
    expect(parseCliArgs([], { DOCS_SITE_ORIGIN: 'https://env.test' }).siteOrigin).toBe('https://env.test');
    expect(parseCliArgs(['--site-origin', 'https://flag.test'], { DOCS_SITE_ORIGIN: 'https://env.test' }).siteOrigin).toBe('https://flag.test');
    expect(parseCliArgs([], { DOCS_SITE_ORIGIN: '' }).siteOrigin).toBeUndefined();
  });

  it('does not watch a prebuilt index file', () => {
    expect(parseCliArgs(['--index', 'docs-index.json'], {})).toMatchObject({ index: 'docs-index.json', watch: false });
  });

  it('reads --print-config', () => {
    expect(parseCliArgs(['--print-config'], {}).printConfig).toBe(true);
  });

  it('rejects a bad port and an unknown flag', () => {
    expect(() => parseCliArgs(['--port', '70000'], {})).toThrow(CliUsageError);
    expect(() => parseCliArgs(['--port', 'x'], {})).toThrow(/--port/);
    expect(() => parseCliArgs(['--bogus'], {})).toThrow(CliUsageError);
  });
});
