// Home-made Kerberos sample captures for the extractor (no real challenge file or flag).
//   kerberos-as-req.pcap  AS-REQ without pre-auth (ignored), then a real AES256 and a real RC4
//                         pre-auth timestamp encrypted with weak passwords the built-in wordlist
//                         catches, each timestamp equal to its own frame time.
//   kerberos-roast.pcap   a Kerberoast TGS-REP ticket and an AS-REP roasting reply.
// Run: node scripts/gen-samples-kerberos.mjs
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'vite';

const ROOT = new URL('..', import.meta.url).pathname;
const OUT = join(ROOT, 'public/samples');

const fill = (n, a, b) => Uint8Array.from({ length: n }, (_, i) => (i * a + b) & 0xff);

const vite = await createServer({
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'silent',
});
try {
  const fx = await vite.ssrLoadModule('/src/tools/forensics/_krb5-fixtures.ts');
  const kc = await vite.ssrLoadModule('/src/tools/forensics/_krb5-crypt.ts');
  const { asReq, asRep, tgsRep, buildKerberosPcap } = fx;
  const { initPrimitives, encryptKrb5pa, buildPaTsEnc, defaultSalt } = kc;
  const prims = await initPrimitives();

  const t1 = 1700000000;
  const t2 = 1700000005;
  const aesCipher = await encryptKrb5pa(
    prims,
    18,
    'Summer2024!',
    defaultSalt('EXAMPLE.COM', 'alice'),
    buildPaTsEnc(t1),
    fill(16, 13, 7),
  );
  const rc4Cipher = await encryptKrb5pa(
    prims,
    23,
    'P@ssw0rd',
    defaultSalt('EXAMPLE.COM', 'bob'),
    buildPaTsEnc(t2),
    fill(16, 5, 9),
  );

  const asReqPcap = buildKerberosPcap([
    {
      der: asReq({ user: 'alice', realm: 'EXAMPLE.COM', etype: 18 }),
      toServer: true,
      time: 1699999990,
    },
    {
      der: asReq({ user: 'alice', realm: 'EXAMPLE.COM', etype: 18, cipher: aesCipher, till: t1 }),
      toServer: true,
      time: t1,
    },
    {
      der: asReq({ user: 'bob', realm: 'EXAMPLE.COM', etype: 23, cipher: rc4Cipher, till: t2 }),
      toServer: true,
      time: t2,
    },
  ]);
  writeFileSync(join(OUT, 'kerberos-as-req.pcap'), asReqPcap);

  const roastPcap = buildKerberosPcap([
    {
      der: tgsRep({
        user: 'dave',
        realm: 'EXAMPLE.COM',
        etype: 23,
        cipher: fill(140, 5, 9),
        spn: ['HTTP', 'web.example.com'],
      }),
      toServer: false,
    },
    {
      der: asRep({ user: 'carol', realm: 'EXAMPLE.COM', etype: 18, cipher: fill(120, 7, 3) }),
      toServer: false,
    },
  ]);
  writeFileSync(join(OUT, 'kerberos-roast.pcap'), roastPcap);

  console.log(`kerberos-as-req.pcap: ${asReqPcap.length} bytes`);
  console.log(`kerberos-roast.pcap: ${roastPcap.length} bytes`);
} finally {
  await vite.close();
}
