import { Schema } from '@spinajs/validation';

/**
 * Body of the admin routes that take only the caller's password. `freshAuthRefusal` reads it from `req.body`, so
 * `@Body()` must not name it `sensitive`. Not closed: callers of these routes may send other keys.
 */
@Schema({
  type: 'object',
  $id: 'arrow.common.reauthPasswordDTO',
  properties: {
    reauthPassword: { type: 'string', description: "The caller's password, for fresh authentication" },
  },
})
export class ReauthPasswordDto {
  public reauthPassword?: string;

  constructor(data: Partial<ReauthPasswordDto>) {
    Object.assign(this, data);
  }
}
