import { describe, expect, it } from 'vitest';
import tool from './wireshark-filter';
import { buildFilter, explainFilter } from './_wireshark';

describe('buildFilter (BPF / plain → display filter)', () => {
  it('converts tcp/udp port primitives', () => {
    expect(buildFilter('tcp port 80').filter).toBe('tcp.port == 80');
    expect(buildFilter('udp dst port 53').filter).toBe('udp.dstport == 53');
    expect(buildFilter('port 443').filter).toBe('(tcp.port == 443 || udp.port == 443)');
  });

  it('converts host primitives with direction', () => {
    expect(buildFilter('host 10.0.0.1').filter).toBe('ip.addr == 10.0.0.1');
    expect(buildFilter('src host 10.0.0.1').filter).toBe('ip.src == 10.0.0.1');
    expect(buildFilter('dst host 10.0.0.1').filter).toBe('ip.dst == 10.0.0.1');
  });

  it('joins several clauses with &&', () => {
    expect(buildFilter('tcp port 80\nhost 10.0.0.1').filter).toBe(
      'tcp.port == 80 && ip.addr == 10.0.0.1',
    );
    expect(buildFilter('tcp port 80 and host 10.0.0.1').filter).toBe(
      'tcp.port == 80 && ip.addr == 10.0.0.1',
    );
  });

  it('recognises bare IPs, MACs and protocols', () => {
    expect(buildFilter('192.168.1.5').filter).toBe('ip.addr == 192.168.1.5');
    expect(buildFilter('00:00:0c:aa:bb:cc').filter).toBe('eth.addr == 00:00:0c:aa:bb:cc');
    expect(buildFilter('http').filter).toBe('http');
    expect(buildFilter('ether src host aa:bb:cc:dd:ee:ff').filter).toBe(
      'eth.src == aa:bb:cc:dd:ee:ff',
    );
    expect(buildFilter('vlan 10').filter).toBe('vlan.id == 10');
  });

  it('keeps an existing display-filter fragment and warns on junk', () => {
    expect(buildFilter('tcp.flags.syn == 1').filter).toBe('tcp.flags.syn == 1');
    expect(buildFilter('wat is this').warnings.length).toBeGreaterThan(0);
  });
});

describe('explainFilter', () => {
  it('paraphrases fields from the dictionary', () => {
    const ex = explainFilter('ip.addr == 10.0.0.1 && tcp.port == 80');
    expect(ex.fields.map((f) => f.field)).toEqual(['ip.addr', 'tcp.port']);
    expect(ex.paraphrase).toContain('TCP port');
    expect(ex.paraphrase).toContain('AND');
  });

  it('warns about the ip.addr != trap', () => {
    const ex = explainFilter('ip.addr != 10.0.0.1');
    expect(ex.warnings.join(' ')).toContain('Wireshark 3.6');
  });

  it('warns that ip.addr == matches both directions', () => {
    const ex = explainFilter('ip.addr == 10.0.0.1');
    expect(ex.warnings.join(' ')).toContain('source OR destination');
  });

  it('flags BPF keywords pasted as a display filter', () => {
    const ex = explainFilter('tcp port 80');
    expect(ex.warnings.join(' ')).toContain('capture-filter');
  });

  it('flags a single = instead of ==', () => {
    const ex = explainFilter('ip.src = 10.0.0.1');
    expect(ex.warnings.join(' ')).toContain('`==`');
  });
});

describe('wireshark-filter tool', () => {
  const run = (text: string, mode: 'build' | 'explain') =>
    Promise.resolve()
      .then(() => tool.run(text, { mode }))
      .then((o) => JSON.stringify(o));

  it('builds and explains through the tool entry', async () => {
    expect(await run('tcp port 80\nhost 10.0.0.1', 'build')).toContain('tcp.port == 80');
    expect(await run('ip.addr == 10.0.0.1 && tcp.port == 80', 'explain')).toContain('TCP port');
  });

  it('rejects empty input', async () => {
    await expect(run('', 'build')).rejects.toThrow();
  });
});
