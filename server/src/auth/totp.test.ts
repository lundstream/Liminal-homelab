// Item 55: one-time codes against the RFCs' own test vectors, the step window, and the URI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base32Decode, base32Encode, hotp, matchTotp, normaliseCode, otpauthUri, totpAt, totpStep } from './totp';

// RFC 4226 and RFC 6238 use the ASCII secret "12345678901234567890" for HMAC-SHA1.
const SECRET = Buffer.from('12345678901234567890', 'ascii');

test('HOTP matches RFC 4226 appendix D', () => {
  const expected = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
  expected.forEach((code, counter) => assert.equal(hotp(SECRET, counter), code, `counter ${counter}`));
});

test('TOTP with SHA-1 matches RFC 6238 appendix B, 8 digits and the 6 the app uses', () => {
  const vectors: Array<[number, string]> = [
    [59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130'],
  ];
  for (const [seconds, code] of vectors) {
    assert.equal(totpAt(SECRET, seconds * 1000, 8), code, `T=${seconds}`);
    assert.equal(totpAt(SECRET, seconds * 1000), code.slice(2), `T=${seconds}, 6 digits`);
  }
  assert.equal(totpStep(59_000), 1);
  assert.equal(totpStep(1111111109_000), 0x23523ec);
});

test('a code is accepted one step back and one ahead, and not two', () => {
  const t = 1234567890_000;
  const step = totpStep(t);
  const code = (s: number) => hotp(SECRET, s);
  assert.equal(matchTotp(SECRET, code(step), t), step);
  assert.equal(matchTotp(SECRET, code(step - 1), t), step - 1);
  assert.equal(matchTotp(SECRET, code(step + 1), t), step + 1);
  assert.equal(matchTotp(SECRET, code(step - 2), t), null);
  assert.equal(matchTotp(SECRET, code(step + 2), t), null);
  // At the very edge of a step the neighbour still counts.
  assert.equal(matchTotp(SECRET, code(step), (step + 1) * 30_000 + 29_999), step);
  // Not six digits: never.
  assert.equal(matchTotp(SECRET, '12345', t), null);
  assert.equal(matchTotp(SECRET, `${code(step)}0`, t), null);
  assert.equal(matchTotp(SECRET, 'abcdef', t), null);
});

test('base32 round trip and the RFC 4648 value of the test secret', () => {
  assert.equal(base32Encode(SECRET), 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.deepEqual(base32Decode('gezd gnbv gy3t qojq gezd gnbv gy3t qojq'), SECRET);
  assert.equal(base32Encode(Buffer.from('foobar')), 'MZXW6YTBOI');
  assert.throws(() => base32Decode('A1'), /Not base32/);
});

test('the otpauth URI names the issuer and account and carries the parameters', () => {
  const uri = otpauthUri({ issuer: 'Home Lab', account: 'owner', secret: 'JBSWY3DPEHPK3PXP' });
  assert.equal(uri, 'otpauth://totp/Home%20Lab:owner?secret=JBSWY3DPEHPK3PXP&issuer=Home%20Lab&algorithm=SHA1&digits=6&period=30');
  assert.equal(normaliseCode(' 123 456 '), '123456');
  assert.equal(normaliseCode('abcd-efgh-jkmn'), 'ABCDEFGHJKMN');
});
