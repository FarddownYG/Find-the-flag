// Home-made Kerberos sample captures for the extractor (no real challenge file or flag).
//   kerberos-as-req.pcap  AS-REQ without pre-auth (ignored), then AES256 and RC4 pre-auth timestamps.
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
  const { asReq, asRep, tgsRep, buildKerberosPcap } = fx;

  const asReqPcap = buildKerberosPcap([
    { der: asReq({ user: 'alice', realm: 'EXAMPLE.COM', etype: 18 }), toServer: true },
    {
      der: asReq({ user: 'alice', realm: 'EXAMPLE.COM', etype: 18, cipher: fill(52, 7, 3) }),
      toServer: true,
    },
    {
      der: asReq({ user: 'bob', realm: 'EXAMPLE.COM', etype: 23, cipher: fill(60, 5, 9) }),
      toServer: true,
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
