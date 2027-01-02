import { Schema } from '@spinajs/validation';
import { bodyOf, codeField, mfaResponseField, mfaStepField } from '@spinajs/authn/schemas';

import { AuthnInput } from './base.js';

const stepField = { ...mfaStepField, description: 'one of the pending steps; default the first' } as const;

@Schema(bodyOf(['code'], { code: mfaResponseField, step: stepField }, 'authn.MfaVerifyBody'))
export class AuthnMfaVerifyBody extends AuthnInput {
  public readonly code: string;
  public readonly step?: string;
}

@Schema(bodyOf(['code'], { code: codeField }, 'authn.MfaCodeBody'))
export class AuthnMfaCodeBody extends AuthnInput {
  public readonly code: string;
}

@Schema(bodyOf(['code'], { code: mfaResponseField, step: { ...mfaStepField, description: "an enrolled step, or 'recovery'; default the first enrolled" } }, 'authn.MfaStepUpBody'))
export class AuthnMfaStepUpBody extends AuthnInput {
  public readonly code: string;
  public readonly step?: string;
}

@Schema(bodyOf([], { step: { ...mfaStepField, description: 'a pending step, or an enrolled one of an active session; default the first' } }, 'authn.MfaChallengeBody'))
export class AuthnMfaChallengeBody extends AuthnInput {
  public readonly step?: string;
}
