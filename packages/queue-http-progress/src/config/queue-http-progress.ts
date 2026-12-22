import { packageLibDirs } from '@spinajs/configuration';

const config = {
    system: {
        dirs: {
            controllers: packageLibDirs('@spinajs/queue-http-progress', 'controllers'),
        },
    },
};

export default config;
