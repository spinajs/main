import { createHmac } from 'node:crypto';
import { base32Decode } from '@spinajs/util/crypto';

type OtpAlgorithm = 'SHA1' | 'SHA256' | 'SHA512';

export function parseOtpauth(uri: string): { secret: string; algorithm: OtpAlgorithm; digits: number; period: number } {
  const q = new URL(uri).searchParams;
  const secret = q.get('secret');
  if (!secret) {
    throw new Error('otpauth URI has no secret');
  }
  const algorithm = (q.get('algorithm') ?? 'SHA1').toUpperCase();
  if (algorithm !== 'SHA1' && algorithm !== 'SHA256' && algorithm !== 'SHA512') {
    throw new RangeError(`unsupported otpauth algorithm ${algorithm}`);
  }
  const positive = (name: string, fallback: number): number => {
    const n = Number(q.get(name) ?? fallback);
    if (!Number.isInteger(n) || n < 1) {
      throw new RangeError(`invalid otpauth ${name}`);
    }
    return n;
  };
  return { secret, algorithm, digits: positive('digits', 6), period: positive('period', 30) };
}

/** RFC 6238 over RFC 4226 dynamic truncation. The secret may be in lower case. */
export function totp(secretBase32: string, at: Date, o: { digits?: number; period?: number; algorithm?: OtpAlgorithm } = {}): string {
  const key = base32Decode(secretBase32.toUpperCase());
  if (!key) {
    throw new RangeError('the secret is not base32');
  }
  const digits = o.digits ?? 6;
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at.getTime() / 1000 / (o.period ?? 30))));
  const mac = createHmac((o.algorithm ?? 'SHA1').toLowerCase(), key)
    .update(counter)
    .digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const code = (mac.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits;
  return String(code).padStart(digits, '0');
}

export function totpFromProvisioning(uri: string, at: Date): string {
  const { secret, ...rest } = parseOtpauth(uri);
  return totp(secret, at, rest);
}
