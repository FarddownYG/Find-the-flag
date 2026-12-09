# Boîte à craquer — extraire → identifier → casser → exporter

Craquer un mot de passe est lent, et un navigateur l'est encore plus qu'un GPU. Ces outils ne
prétendent donc pas tout casser dans l'onglet. Leur valeur tient en quatre temps :

1. **Extraire** le hash d'une capture ou d'un fichier, sans erreur de format.
2. **Identifier** le mode hashcat et le format John the Ripper exacts.
3. **Casser** sur place les mots de passe **faibles** (liste courte, résultat vérifié en recalculant
   le hash — jamais une supposition).
4. **Exporter** la commande hashcat / John et le fichier de hash prêts pour un vrai run GPU.

Tout tourne côté client : rien n'est envoyé nulle part. Le navigateur casse le faible ; le GPU
casse le reste, avec la commande qu'on vous donne.

## Les outils

| Outil                  | Entrée                                      | Extrait                                                         | Casse ici                                                            | Exporte                                      |
| ---------------------- | ------------------------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------- |
| `kerberos-extract`     | pcap / pcapng                               | krb5pa (AS-REQ pré-auth), krb5tgs (TGS-REP), krb5asrep (AS-REP) | pré-auth AS-REQ faible (vérif timestamp)                             | `$krb5*$` + hashcat 7500/19600/18200… + John |
| `ntlm-hashes`          | pcap avec authentification Windows          | NetNTLMv1 / NetNTLMv2 (NTLMSSP)                                 | —                                                                    | hashcat 5500 / 5600                          |
| `ntlm-crack`           | pwdump / SAM (`user:rid:LM:NT:::`) ou NT nu | LM, NT                                                          | NT faible = MD4(UTF-16LE(mdp))                                       | hashcat 1000 / 3000 + John                   |
| `shadow-crack`         | `/etc/shadow`                               | md5crypt, sha256crypt, sha512crypt, bcrypt, yescrypt            | md5crypt / sha256crypt / sha512crypt faibles                         | hashcat 500/7400/1800/3200… + John           |
| `wpa-handshake`        | capture Wi-Fi 802.11                        | poignée de main WPA/WPA2 4-way + PMKID                          | —                                                                    | hashcat 22000 (hc22000)                      |
| `pdf-crack`            | PDF protégé                                 | `$pdf$` (pdf2john), mot de passe utilisateur vide               | mot de passe utilisateur faible (clé rederivée)                      | hashcat 10400/10500/10600/10700 + John       |
| `zipcrypto-crack`      | archive ZipCrypto + texte clair connu       | clés internes (Biham-Kocher)                                    | déchiffre sans le mot de passe                                       | fichiers en clair                            |
| `cert-inspect`         | certificat X.509 (PEM/DER)                  | module RSA, SPKI, dates                                         | clé faible (bibliothèque, Fermat, petits facteurs)                   | N décimal + commande factordb                |
| `rsa`, `rsa-batch-gcd` | clés / modules RSA                          | —                                                               | Fermat, Wiener, Håstad, module commun, petit e, dp/dq, PGCD par lots | facteurs p·q                                 |
| `hash-identify`        | un hash                                     | type probable + mode hashcat / format John                      | —                                                                    | —                                            |
| `jwt`                  | jeton JWT                                   | en-tête, charge, algo                                           | `none`, confusion de clé, secret HMAC faible                         | commande de crack                            |

## Pourquoi « casser ici » reste limité

Le navigateur n'essaie qu'une **liste courte** de mots de passe courants (plus la liste que vous
fournissez). Il trouve un mot de passe faible en secondes, confirmé en recalculant le hash — zéro
faux positif. Un mot de passe sérieux ne tombera pas ici : c'est à ça que servent la commande
hashcat exportée et le fichier de hash. On ne réimplémente pas hashcat ; on prépare son travail.

## État du mandat (boîte à craquer)

Le dépôt `cyberguard` a servi de **référence à auditer** : rien n'en a été copié tel quel. Chaque
outil est écrit en TypeScript / WASM natif, testé sur des fixtures maison ancrées sur de vrais
vecteurs (hashes d'exemple hashcat, `openssl passwd`, vecteurs RFC).

| Livré ce mandat                     | Déjà présent dans FTF                  | Proposé, non encore fait                                            |
| ----------------------------------- | -------------------------------------- | ------------------------------------------------------------------- |
| `kerberos-extract` (+ crack AS-REQ) | `wpa-handshake` (WPA/EAPOL 22000)      | `office` → `$office$` (9400-9600) — EncryptionInfo CFB/OLE2         |
| `shadow-crack` (crypt(3))           | `ntlm-hashes` (NetNTLMv1/v2)           | `ssh` → `$sshng$` (ssh2john) — clé OpenSSH chiffrée                 |
| `ntlm-crack` (LM/NTLM)              | `zipcrypto-crack` (known-plaintext)    | `7z` → `$7z$`, `rar` → rar2john                                     |
| `pdf-crack` (`$pdf$` pdf2john)      | `rsa`, `rsa-batch-gcd`, `cert-inspect` | `keepass` → `$keepass$`, GPG symétrique                             |
|                                     | `hash-identify`, `jwt`                 | page d'aide in-app + doc par outil (ce fichier en est le brouillon) |

Chaque ligne « livré » est sur `main`, testée (unitaire + e2e) et traduite en 5 langues.
