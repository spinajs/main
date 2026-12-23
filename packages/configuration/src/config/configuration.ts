// No environment flags here: this file is evaluated at import, before `--env` and the `process.env`
// DI value are known, and as a config file it would override the flags load() derives from them.
const config = {
  app: {
    name: 'spinajs',
    version: '1.0.0',
  },
  system: {
    manifest: {
      path: 'app.manifest.json',
      mode: 'off',
    },
    usage: {
      enabled: true,
    },
  },
};

export default config;
