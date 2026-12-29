import { Autoinject, Injectable, NewInstance } from "@spinajs/di";
import { FileProportions, FileTypeEnum, FileUploadMiddleware, FileValidationRules, IUploadedFile, IUploadOptions } from "../interfaces.js";
import { Log, Logger } from "@spinajs/log-common";
import { FileInfoService } from "@spinajs/fs";
import { ValidationFailed } from "@spinajs/validation";

function refuse(instancePath: string, schemaPath: string, keyword: string, params: Record<string, unknown>, message: string): never {
    throw new ValidationFailed('validation error', [{ instancePath, schemaPath, keyword, params, message }]);
}

/**
 * Middleware that validates file before upload eg. check file type, withth, height, size, etc.
 */
@Injectable()
@NewInstance()
export class FileValidationMiddleware extends FileUploadMiddleware {
    @Logger('http')
    protected Log!: Log;

    @Autoinject()
    protected FileInfo!: FileInfoService;

    constructor(protected Rules: FileValidationRules) {
        super();
    }


    public async beforeUpload(file: IUploadedFile<any>, _paramOptions: IUploadOptions): Promise<any> {
        // No rules configured -> nothing to validate (and guards against a
        // TypeError if the middleware is resolved without an options object).
        if (!this.Rules) {
            return file;
        }

        await this.ensureFileInfo(file);

        this.validateSize(file);
        this.validateType(file);
        this.validateProportions(file);
        this.validateResolution(file);
        return file;
    }

    /**
     * Type / proportion / resolution rules need content-detected metadata
     * (`file.Info`). It is normally populated by FileInfoMiddleware, but only
     * when the `fileInfo` upload option is set. Fetch it here when it's missing
     * so validation works regardless of upload options — otherwise every rule
     * would fail with a misleading "unable to determine ..." error.
     */
    protected async ensureFileInfo(file: IUploadedFile<any>) {
        const needsInfo = !!(this.Rules.types?.length || this.Rules.proportions || this.Rules.resolution);
        if (!needsInfo || file.Info) {
            return;
        }

        if (this.FileInfo && file.OriginalFile?.filepath) {
            file.Info = await this.FileInfo.getInfo(file.OriginalFile.filepath);
        }
    }

    protected validateSize(file: IUploadedFile<any>) {
        if (!this.Rules.size) {
            return;
        }

        const { min, max } = this.Rules.size;

        if (min !== undefined && file.Size < min) {
            refuse('/file/size', '#/properties/file/size', 'size', { min, actual: file.Size }, `File size must be at least ${min} bytes. Got: ${file.Size} bytes`);
        }

        if (max !== undefined && file.Size > max) {
            refuse('/file/size', '#/properties/file/size', 'size', { max, actual: file.Size }, `File size must be at most ${max} bytes. Got: ${file.Size} bytes`);
        }
    }

    protected validateType(file: IUploadedFile<any>) {

        if (!this.Rules.types || this.Rules.types.length === 0) {
            return;
        }
 

        if (!file.Info || !file.Info!.MimeType) {
            refuse('/file/type', '#/properties/file/type', 'type', {}, 'Unable to determine file type');
        }

        const isValid = this.Rules.types.some(allowedType => {
            if (allowedType === FileTypeEnum.any) {
                return true;
            }

            // Support wildcards like 'image/*'
            if (allowedType.endsWith('/*')) {
                const category = allowedType.split('/')[0];
                return file.Info!.MimeType!.startsWith(category + '/');
            }
            return file.Info!.MimeType!.toLowerCase() === allowedType.toLowerCase();
        });

        if (!isValid) {
            refuse('/file/type', '#/properties/file/type', 'type', { allowedTypes: this.Rules.types, actual: file.Info!.MimeType }, `File type must be one of: ${this.Rules.types.join(', ')}. Got: ${file.Info!.MimeType}`);
        }

    }

    protected validateProportions(file: IUploadedFile<any>) {

        if (!this.Rules.proportions || this.Rules.proportions.length === 0) {
            return;
        }

        if (!file.Info! || !file.Info!.Width || !file.Info!.Height) {
            refuse('/file', '#/properties/file/proportions', 'proportions', {}, 'Unable to read image dimensions from file metadata');
        }

        const actualRatio = file.Info!.Width! / file.Info!.Height!;
        const tolerance = 0.01; // 1% tolerance

        const matches = this.Rules.proportions.some(prop => {
            if (prop === FileProportions.Free) {
                return true;
            }

            const [expectedWidth, expectedHeight] = prop.split(':').map(Number);
            if (!expectedWidth || !expectedHeight) {
                refuse('/file/proportions', '#/properties/file/proportions', 'proportions', { proportions: prop }, `Invalid proportion format: ${prop}`);
            }

            const expectedRatio = expectedWidth / expectedHeight;
            return Math.abs(actualRatio - expectedRatio) <= tolerance;
        });

        if (!matches) {
            refuse('/file/proportions', '#/properties/file/proportions', 'proportions', { expected: this.Rules.proportions, actual: `${file.Info!.Width}x${file.Info!.Height}`, ratio: actualRatio.toFixed(2) }, `Image proportions must be one of ${this.Rules.proportions}. Got: ${file.Info!.Width}x${file.Info!.Height} (${actualRatio.toFixed(2)})`);
        }
    }

    protected validateResolution(file: IUploadedFile<any>) {

        if (!this.Rules.resolution) {
            return;
        }

        if (!file.Info || !file.Info!.Width || !file.Info!.Height) {
            refuse('/file', '#/properties/file/resolution', 'resolution', {}, 'Unable to read image dimensions from file metadata');
        }

        const { Width, Height } = file.Info;
        const { minWidth, minHeight, maxHeight, maxWidth } = this.Rules.resolution;
        const limits = [
            { side: 'width', limit: minWidth, actual: Width, word: 'greater' },
            { side: 'height', limit: minHeight, actual: Height, word: 'greater' },
            { side: 'height', limit: maxHeight, actual: Height, word: 'lower' },
            { side: 'width', limit: maxWidth, actual: Width, word: 'lower' },
        ];

        for (const { side, limit, actual, word } of limits) {
            if (limit !== undefined && (word === 'greater' ? actual < limit : actual > limit)) {
                refuse(`/file/${side}`, `#/properties/file/resolution/${side}`, 'resolution', { expected: limit, actual }, `Image ${side} must be ${word} than ${limit}px. Got: ${actual}px`);
            }
        }
    }
}
