import { DateTime } from "luxon";
import { CloudFrontUrlSigner } from "./interfaces.js";
import { getSignedUrl } from "@aws-sdk/cloudfront-signer";
import { Injectable, NewInstance } from "@spinajs/di";
import { OptionsSchema } from "@spinajs/configuration";

@Injectable(CloudFrontUrlSigner)
// built with per-provider options ( domain, keys ), so it must not be shared
@NewInstance()
@OptionsSchema({
    type: 'object',
    required: ['domain', 'publicKeyId', 'privateKey'],
    properties: {
        domain: { type: 'string', minLength: 1 },
        publicKeyId: { type: 'string', minLength: 1 },
        // the AWS signer also takes the PEM as a Buffer
        privateKey: { anyOf: [{ type: 'string', minLength: 1 }, { type: 'object' }] },
        bucket: { description: 'Set by fsS3.' },
        s3Client: { description: 'Set by fsS3.' },
    },
})
export class CloudFrontSigner extends CloudFrontUrlSigner {

    public async sign(path: string, until?: DateTime) {
        const url = `${this.options.domain}/${path}`;

        return getSignedUrl({
            url,
            keyPairId: this.options.publicKeyId,
            privateKey: this.options.privateKey,
            dateLessThan: this.getDateLessThan(until),
        });
    }

}
