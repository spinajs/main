import { tmpdir } from 'node:os';

export default {
  fs: {
    defaultProvider: 'fs-temp',
    providers: [{ service: 'fsNative', name: 'fs-temp', basePath: tmpdir() }],
  },
};
