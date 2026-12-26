import { Log, Logger } from '@spinajs/log';
import { Autoinject } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';

export abstract class TranslationSource {
    @Autoinject()
    protected Configuration: Configuration;

    @Logger('intl')
    protected Log: Log;

    public abstract load(): Promise<{}>;
}