# Service de licences de ZTi Prospection

Adresse : `https://zti-sarl.pages.dev/licence/<action>` (aperçu : `https://corrections-test.zti-sarl.pages.dev/licence/<action>`).

- `POST /licence/activer`, `/licence/verifier`, `/licence/liberer` : corps `{ cle, appareil, version, numero }`,
  réponse `{ reponse, signature }` signée avec la clé privée des licences (contrat : `docs/serveur-licence.md` de l'extension).
- `GET /licence/sante` : dit si le secret, la mémoire et l'envoi des e-mails sont branchés, la version du moteur et si la clé en place est la bonne.

## Réglages Cloudflare (projet zti-sarl, Production ET Aperçu)

- Secret `CLE_PRIVEE_LICENCE` : texte du fichier JWK de la clé privée (placé par ZTi ; jamais dans ce dépôt).
- Liaison KV `LICENCES` vers l'espace de noms `zti-licences` : une fiche par licence, clé `licence:<numéro>`,
  `{ appareil, activeLe, vuLe, version, liberee?, libereeLe?, revoquee?, jusqua?, message? }`.
  Prolongation (`jusqua`, AAAA-MM-JJ), `message` et `revoquee: true` : dans `decision:<numéro>`, par la Gestion des licences.

## Statuts

- `inconnue` : clé non signée par ZTi.
- `revoquee` : numéro dans `public/etat-licences.txt` (fichier signé fabriqué par le générateur) ou `revoquee` dans la fiche.
- `liberee` : licence libérée de son poste ; la clé ne sert plus (ZTi fait une nouvelle clé pour le nouveau PC).
- `appareil-different` : clé faite pour un autre appareil, ou déjà liée à un autre poste.
- `active` : sinon (avec `jusqua` et `message` de la fiche s'ils existent).

## Essais

- `node licence-serveur/essai-local.mjs "<dossier de l'extension>"` : moteur + vrai code de l'extension (tous les essais doivent réussir, avant comme après la bascule).

## Vérification de l'e-mail du client (21/12/2026)

- `POST /licence/courriel-code` `{ courriel, appareil, version }` : un code de 6 chiffres part par e-mail (Brevo), valable 15 minutes ; réponse `{ jeton }`. Au plus 3 envois par poste et par heure.
- `POST /licence/courriel-verifier` `{ courriel, appareil, code, jeton }` : réponse signée par la clé ZTi `{ reponse, signature }`, contenu `{ courriel, appareil, statut, le }`, statut `verifie`, `faux`, `expire` ou `trop` (5 essais faux au plus, code à usage unique).
- Le jeton ne contient ni l'adresse ni le code (HMAC avec une clé tirée de `CLE_PRIVEE_LICENCE`). La mémoire ne garde que deux compteurs sans adresse.
- Réglages Cloudflare du projet zti-sarl (Production et Aperçu) : secret `BREVO_API_KEY` (clé Brevo « Licences ZTi », e-mails transactionnels seulement), variable `COURRIEL_EXPEDITEUR` (adresse vérifiée chez Brevo), variable facultative `COURRIEL_NOM`.
- `GET /licence/sante` indique `courriel: true` quand l'envoi est configuré.

## Postes en version d'essai (23/12/2026)

- `POST /licence/essai` `{ appareil, version, depuis, client?, whatsapp?, courriel? }` : déclaré au démarrage puis une fois par jour, sans licence. `depuis` = début de l'essai (millisecondes). Réponse signée `{ reponse, signature }`, contenu `{ appareil, statut: 'essai', depuis, le, cle? }` ; `cle` est la licence livrée par ZTi, à valider comme une clé saisie puis à activer (`/activer`), ce qui retire le poste des essais.
- Administration : `liste` renvoie aussi `essais` ; `livrer` `{ appareil, cle }` ; `oublier` `{ appareil }`.
- Mémoire `essai:<appareil>` et `livraison:<appareil>`, effacées à l'activation ou après 120 jours sans nouvelles. Au plus 20 nouveaux postes par heure et par adresse Internet.

## Clés (28/12/2026)

- Aucun secret à changer dans Cloudflare : `CLE_PRIVEE_LICENCE` reste en place, avant et après la bascule. Ne jamais y mettre une autre clé.
- Avant la bascule, cette clé fabrique les licences et signe les réponses. Après, elle signe seulement les réponses ; une clé neuve, gardée sur le PC de ZTi, fabrique les licences.
- Ordre : 1. mettre ce code en ligne, sans rien changer aux clés ; 2. contrôler ; 3. le même jour, lancer `inverser.py`, mettre le serveur en ligne puis installer la 1.18.0.
- `/licence/sante` doit dire `cleAttendue: true`, et `clesSeparees: true` après la bascule. `moteur` donne la version en ligne.
- Après la bascule, refaire `public/etat-licences.txt` avec la clé neuve : l'ancien fichier est ignoré.
- Les licences d'avant la bascule sont reconnues par leur empreinte (`LICENCES_AVANT`).

## Sécurité (28/12/2026, audit, points 13 et 14)

- E-mails : limites par connexion Internet (10 par heure), par poste et par adresse e-mail (3 par heure), et pour la journée (100 codes, 50 demandes). Comptés avant l'envoi.
- Mémoire : `licence:<n>` (passages du poste), `decision:<n>` (prolongation, message, révocation), `liberation:<n>`. Un passage ne peut plus effacer une décision. Les anciennes fiches restent valables.
- Essai : le poste envoie un secret `preuve` (programme 1.17.7 et plus) ; seule son empreinte est gardée. Sans ce secret, un autre poste ne change rien et ne reçoit pas la licence livrée. Programme réinstallé : envoyer la clé par WhatsApp, ou « oublier » le poste.
- Revenir à l'ancien moteur ferait ignorer les décisions rangées à part : noter les révocations avant de le faire.
