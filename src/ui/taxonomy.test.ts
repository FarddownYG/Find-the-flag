import { describe, expect, it } from 'vitest';
import { TOOLS } from '../core/registry';
import { GUIDES, guidesFor } from './guides';
import { search } from './search';
import { SECTIONS } from './taxonomy';

const placed = SECTIONS.flatMap((s) => s.groups.flatMap((g) => g.tools));

describe('tool taxonomy', () => {
  it('places every listed tool exactly once (a new tool must be added to taxonomy.ts)', () => {
    const listed = TOOLS.map((t) => t.id).sort();
    expect([...placed].sort()).toEqual(listed);
    expect(new Set(placed).size).toBe(placed.length);
  });

  it('guides only point at listed tools', () => {
    const ids = new Set(TOOLS.map((t) => t.id));
    for (const g of GUIDES) for (const [id] of g.pick) expect(ids, `${g.id}: ${id}`).toContain(id);
  });
});

describe('search by intent', () => {
  const top = (q: string, n = 3) =>
    search(q)
      .slice(0, n)
      .map((t) => t.id);

  it.each<[string, string, string[]]>([
    ['je veux craquer un zip', 'zip', ['zipcrypto-crack', 'zip-aes-crack']],
    ['crack zip password', 'zip', ['zipcrypto-crack', 'zip-aes-crack']],
    ['casser un mot de passe pdf', 'password', ['pdf-crack']],
    ['lire une capture pcap', 'capture', ['pcap']],
    ['message caché dans une image', 'image', []],
    ['identifier un hash', 'hash', ['hash-identify']],
  ])('%s → guide %s, right tools on top', (q, guide, first) => {
    expect(guidesFor(q).map((g) => g.id)).toEqual([guide]);
    for (const id of first) expect(top(q), q).toContain(id);
  });

  it('a sentence finds what its keywords find', () => {
    expect(search('je veux craquer un zip').length).toBeGreaterThan(0);
    expect(search('comment ouvrir un zip').map((t) => t.id)).toContain('archive');
  });

  it('no guide for a plain tool name', () => {
    expect(guidesFor('octal')).toEqual([]);
    expect(guidesFor('base64')).toEqual([]);
  });
});

describe('which-to-pick order', () => {
  it('a cracking question puts the cracking tools first, opening one keeps the guide order', async () => {
    const { pickFor } = await import('./guides');
    const zip = GUIDES.find((g) => g.id === 'zip')!;
    expect(
      pickFor(zip, 'craquer un zip')
        .slice(0, 2)
        .map(([id]) => id),
    ).toEqual(['zipcrypto-crack', 'zip-aes-crack']);
    expect(pickFor(zip, 'ouvrir un zip')[0]![0]).toBe('extract');
  });
});
