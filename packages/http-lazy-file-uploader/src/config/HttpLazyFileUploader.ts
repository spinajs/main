import { packageLibDirs } from '@spinajs/configuration';

const config = {
  system: {
    dirs: {
      cli: packageLibDirs('@spinajs/http-lazy-file-uploader', 'cli'),
    },
  },
  queue: {
    routing: {
      LazyUploadJob: '/queue/lazy-file-upload',
    },
  },
};

export default config;
