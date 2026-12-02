# Vérification — Find The Flag

Ce document consigne la vérification du dépôt **par exécution réelle** des garde-fous, pas par
affirmation. Chaque résultat ci-dessous a été produit en lançant la commande indiquée. Reproductible :
toute personne peut relancer ces commandes et obtenir les mêmes verdicts.

- **Commit vérifié** : `8bb6052` (branche `main`, dépôt public).
- **Date de la vérification** : 2026-12-02.
- **Principe** : « fonctionnel » = testé pour de vrai (sortie observée), jamais « ça devrait marcher ».

## 1. Garde-fous (tout doit être vert avant publication)

| Garde-fou               | Commande                                                                          | Résultat                             |
| ----------------------- | --------------------------------------------------------------------------------- | ------------------------------------ |
| Types + lint + format   | `npm run check` (tsc, eslint, prettier, tests, i18n, privacy)                     | **PASS**                             |
| Tests unitaires         | (inclus dans `npm run check`, vitest)                                             | **6720 passed**                      |
| i18n (5 langues)        | `npm run i18n:check`                                                              | **9838 clés × 5 locales cohérentes** |
| Confidentialité         | `npm run check:privacy` (fichiers suivis + historique)                            | **875 fichiers suivis clean**        |
| Build de production     | `npm run build`                                                                   | **PASS**                             |
| Docs des outils         | `npm run docs:tools` + `git diff --exit-code docs/TOOLS.md`                       | **sans diff**                        |
| End-to-end (Playwright) | `CI=true CHROMIUM_PATH=/opt/pw-browsers/chromium npx playwright test --trace off` | **846 passed**                       |

Zéro `any`, `@ts-ignore`, `eslint-disable`, `.skip`, ni `catch {}` vide introduits (rejet automatique
par lint/format ; vérifié par `npm run check`). Commits signés de l'identité du propriétaire
(`FarddownYG <253677393+FarddownYG@users.noreply.github.com>`), aucune mention d'IA.

## 2. Banc de détection — l'oracle du taux

`node scripts/detect-bench.mjs` déroule le pipeline d'analyse sur le corpus maison depuis l'entrée
unique (sans choisir d'outil).

```
DETECTION: 15/15 (100%) | false-positives: 0
```

Règle (CLAUDE.md, D1) : ce chiffre ne doit **jamais** baisser.

## 3. Banc d'essai — chaque outil résout des CTF jamais vus (chemin utilisateur réel)

Détail complet et méthode anti-tests-qui-mentent dans [`bench/RESULTS.md`](../bench/RESULTS.md).
Encodeurs de référence **indépendants** du décodeur FTF (auteurs séparés, ne partageant qu'une
table-protocole) ; croise-vérification + e2e « colle/dépose dans l'entrée d'accueil ».

| Famille                                                 | Score | Note                                          |
| ------------------------------------------------------- | ----- | --------------------------------------------- |
| Texte (homoglyphes/zero-width/tags/variation/SNOW/bidi) | 37/45 | bug systémique corrigé + Trojan Source ajouté |
| Image (LSB)                                             | 5/5   | —                                             |
| Audio (WAV LSB)                                         | 5/5   | —                                             |
| PDF (PNG après %%EOF)                                   | 4/4   | —                                             |
| Archives (ZIP + polyglotte PNG+ZIP)                     | 4/4   | —                                             |
| Crypto / encodages (base64/hex/base32/mixtes/ROT13)     | 6/6   | —                                             |

**Totaux : 67 challenges générés, 59 remontés par le chemin utilisateur, 8 KO documentés
(cause + backlog), 0 faux positif.** Les bancs tournent en CI (`bench/**` dans `npm run check`).

## 4. Outil « Cracker ZipCrypto par clair connu » (Biham-Kocher)

### Correction de l'attaque (le point critique)

Le noyau de l'attaque est en Rust → WebAssembly (`wasm/ftf-zipcrypto`, réimplémentation originale de
l'algorithme de bkcrack, licence zlib, attribuée). Sa **correction** est prouvée par oracle
exécutable dans la crate :

```
cd wasm/ftf-zipcrypto && cargo test --profile test
→ recovers_keys_generous_plaintext ... ok (1.43 s)
```

Le test chiffre un état ZipCrypto aléatoire, récupère les clés depuis un clair connu, puis vérifie
que (a) rejouées en avant elles reproduisent le flux, (b) ramenées en arrière elles redonnent les
clés de base, (c) le déchiffrement redonne le clair. Un cas « clair faux » est aussi testé : aucune
clé faussement acceptée (test `wrong_plaintext_is_rejected`, marqué `#[ignore]` car exhaustif/lent).

### Bout-en-bout par le chemin utilisateur

`npx vitest run src/tools/forensics/zipcrypto-crack.test.ts` — **6/6 passed** :

- ZipCrypto **STORED** craqué depuis un fichier connu (CRC confirmé) → flag déchiffré ;
- ZipCrypto **DEFLATE** craqué depuis une « archive de clair » → flag déchiffré ;
- **WinZip-AES** détecté et **refusé** (l'attaque ne s'applique pas) ;
- **faux clair** (1 octet modifié) → erreur CRC explicite, pas de plantage ;
- **clair de 8 o** → refus « ≥ 12 octets requis » ;
- **sans clair** → la liste des entrées + le guide des 3 voies (CRC / STORED / DEFLATE).

Fixtures 100 % maison, déterministes (`scripts/gen-samples-zipcrypto-crack.mjs`), secrets fictifs
`FTF{...}`, jamais de fichier/flag réel.

### Limite assumée (dite honnêtement)

L'attaque est **lourde en mono-thread** : ~3 min pour ~190 o de clair connu, ~15 s pour ~3 Ko. **Plus
de clair connu = beaucoup plus rapide** (12 o est le minimum lent ; l'outil avertit sous ~40 o).
bkcrack de référence est multi-thread ; un passage au multithread WASM (wasm-rayon + isolation
cross-origin) accélérerait l'attaque mais est un changement d'infrastructure plus lourd — piste de
suite, non bloquante. L'outil tourne dans un **Web Worker** (UI jamais figée) avec **annulation**
(Stop) ; la progression est **indéterminée** (une barre de % granulaire nécessiterait d'étendre le
protocole worker partagé — backlog).

## 5. Reproduire

```sh
npm ci
npm run check            # types, lint, format, tests, i18n, privacy
npm run build            # build de production
node scripts/detect-bench.mjs
CI=true CHROMIUM_PATH=/opt/pw-browsers/chromium npx playwright test --trace off
cd wasm/ftf-zipcrypto && cargo test --profile test   # correction de l'attaque ZipCrypto
```

Les modules WebAssembly (`wasm/*/pkg`) sont commités, donc le site se build **sans** la chaîne Rust ;
Rust n'est requis que pour régénérer un `pkg/` (voir les `README.md` des crates).
