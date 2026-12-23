import { packageLibDirs } from '@spinajs/util';

const config = {
    system: {
        dirs: {
            controllers: packageLibDirs('queue-http-progress', 'controllers'),
        },
    },
};

export default config;
