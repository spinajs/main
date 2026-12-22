import { packageLibDirs } from '@spinajs/util';

const config = {
  system: {
    dirs: {
      cli: packageLibDirs('http-lazy-file-uploader', 'cli'),
    },
  },
  queue: {
    routing: {
      LazyUploadJob: '/queue/lazy-file-upload',
    },
  },
};

export default config;
