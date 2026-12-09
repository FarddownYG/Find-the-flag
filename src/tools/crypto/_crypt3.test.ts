import { describe, expect, it } from 'vitest';
import { initCrypt3, matchesCrypt } from './_crypt3';

// Anchors generated with `openssl passwd -1/-5/-6` in this repo's environment.
const MD5 = '$1$saltsalt$qjXMvbEw8oaL.CzflDtaK/'; // password
const SHA256 = '$5$saltstring$5B8vYYiY.CVt1RlTTf8KbXBH3hsxY/GNooZaBBGWEc5'; // "Hello world!"
const SHA512 =
  '$6$saltstring$svn8UoSVapNtMuq1ukKS4tPQd8iKwSMHWjl/O817G3uBnIFNjnQJuesI68u4OTLiBFdcbYEdFCoEOfaS35inz1'; // "Hello world!"

describe('crypt(3) password hashes', () => {
  it('reproduces md5crypt, sha256crypt and sha512crypt exactly', async () => {
    const c = await initCrypt3();
    expect(c.verify('password', MD5)).toBe(MD5);
    expect(c.verify('Hello world!', SHA256)).toBe(SHA256);
    expect(c.verify('Hello world!', SHA512)).toBe(SHA512);
  });

  it('matches only the right password', async () => {
    const c = await initCrypt3();
    expect(matchesCrypt(c, 'password', MD5)).toBe(true);
    expect(matchesCrypt(c, 'wrong', MD5)).toBe(false);
    expect(matchesCrypt(c, 'Hello world!', SHA512)).toBe(true);
    expect(matchesCrypt(c, 'hello world!', SHA512)).toBe(false);
  });

  it('honours an explicit rounds= parameter', async () => {
    const c = await initCrypt3();
    const target = c.verify('secret', '$6$rounds=2000$abcdefgh$')!;
    expect(target.startsWith('$6$rounds=2000$abcdefgh$')).toBe(true);
    expect(matchesCrypt(c, 'secret', target)).toBe(true);
    expect(matchesCrypt(c, 'nope', target)).toBe(false);
  });
});
