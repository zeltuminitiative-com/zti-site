// Essai local du service de licences : moteur du serveur + vrai code de l'extension (controlerEnLigne).
// node essai-local.mjs "<dossier de l'extension>"
// La clé privée est lue en mémoire dans le dossier PRIVÉ (hors dépôt), jamais affichée ni écrite.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { traiter, revocationsDuFichier } from './moteur.js';

const ext = process.argv[2];
const L = await import(pathToFileURL(ext + '/commun/licence.js').href);
const brut = fs.readFileSync(ext + '/../Licences (PRIVÉ)/cle-privee-NE-JAMAIS-DIFFUSER.json', 'utf8');
const jwk = JSON.parse(brut);
const prive = await crypto.subtle.importKey('jwk', { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
const autre = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const b64u = o => Buffer.from(o).toString('base64url');
async function fabriquer(contenu, cle = prive, prefixe = 'ZTIP1') {
  const d = b64u(new TextEncoder().encode(JSON.stringify(contenu)));
  return `${prefixe}.${d}.${b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, cle, new TextEncoder().encode(d)))}`;
}
let ok = 0, ko = 0; const t = (n, c, i = '') => { if (c) ok++; else { ko++; console.log('ÉCHEC', n, i); } };

// Mémoire KV simulée
const kv = new Map();
const LICENCES = { get: async (k, type) => kv.has(k) ? (type === 'json' ? JSON.parse(kv.get(k)) : kv.get(k)) : null, put: async (k, v) => { kv.set(k, v); },
  delete: async k => { kv.delete(k); }, list: async ({ prefix = '' } = {}) => ({ keys: [...kv.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })), list_complete: true }) };
const env = { CLE_PRIVEE_LICENCE: brut, LICENCES };
const now = Date.now();
const APP = 'ESSA-IAPP-AREI', APP2 = 'ESSA-IAUT-REPC';
const licence = (n, a = APP) => fabriquer({ n, c: 'Atelier Essai', a, d: '2026-01-01', f: '2027-12-31', m: 12, e: now });
const cleA = await licence('ZTIP-ESSAI-0001');
const cleR = await licence('ZTIP-ESSAI-0002');
const cleFausse = await fabriquer({ n: 'ZTIP-ESSAI-0003', c: 'Atelier Essai', a: APP, d: '2026-01-01', f: '2027-12-31', m: 12, e: now }, autre.privateKey);
const etat = await fabriquer({ t: 'etat', le: now, revoquees: ['ZTIP-ESSAI-0002'] }, prive, 'ZTIE1');
const lireEtat = async () => etat;

// fetch de l'extension → moteur du serveur
const SRV = 'https://essai.local/licence';
const f = async (url, o) => {
  const action = url.slice(SRV.length + 1);
  const r = await traiter(new Request(url, { method: o.method, headers: o.headers, body: o.body }), env, action, { lireEtat });
  return r;
};
const controle = (cle, appareil, action = 'verifier') => L.controlerEnLigne({ cle, appareil, version: '1.4.99' }, action, f, SRV);

t('fichier d\'état : révocation lue', (await revocationsDuFichier(etat)).includes('ZTIP-ESSAI-0002'));
t('fichier d\'état faux : ignoré', (await revocationsDuFichier(await fabriquer({ t: 'etat', le: now, revoquees: ['X'] }, autre.privateKey, 'ZTIE1'))).length === 0);
let k = await controle(cleA, APP, 'activer');
t('licence active : réponse signée acceptée par l\'extension', k.statut === 'active' && !k.erreur, JSON.stringify(k));
t('activation notée dans la mémoire', JSON.parse(kv.get('licence:ZTIP-ESSAI-0001')).appareil === APP);
k = await controle(cleA, APP);
t('vérification du lendemain : active', k.statut === 'active', JSON.stringify(k));
k = await controle(cleR, APP);
t('licence révoquée : revoquee', k.statut === 'revoquee', JSON.stringify(k));
k = await controle(cleA, APP2);
t('autre appareil : appareil-different', k.statut === 'appareil-different', JSON.stringify(k));
k = await controle(cleFausse, APP);
t('clé fausse : inconnue', k.statut === 'inconnue', JSON.stringify(k));
// prolongation et message décidés sur le serveur
kv.set('licence:ZTIP-ESSAI-0001', JSON.stringify({ ...JSON.parse(kv.get('licence:ZTIP-ESSAI-0001')), jusqua: '2028-06-30', message: 'Merci' }));
k = await controle(cleA, APP);
t('prolongation transmise', k.statut === 'active' && k.jusqua === '2028-06-30' && k.message === 'Merci', JSON.stringify(k));
// libération
k = await controle(cleA, APP, 'liberer');
t('libération : liberee', k.statut === 'liberee', JSON.stringify(k));
k = await controle(cleA, APP);
t('après libération : la clé ne sert plus', k.statut === 'liberee', JSON.stringify(k));
// garde-fous
const brutJson = async (action, corps, methode = 'POST', e = env) => traiter(new Request(SRV + '/' + action, { method: methode, body: methode === 'POST' ? JSON.stringify(corps) : undefined }), e, action, { lireEtat });
t('action inconnue : 404', (await brutJson('effacer', {})).status === 404);
t('GET refusé : 405', (await brutJson('verifier', {}, 'GET')).status === 405);
t('appareil mal formé : 400', (await brutJson('verifier', { cle: cleA, appareil: 'x' })).status === 400);
t('sans secret : 503', (await brutJson('verifier', { cle: cleA, appareil: APP }, 'POST', { LICENCES })).status === 503);
const s = await (await brutJson('sante', {}, 'GET')).json();
t('santé : ne révèle pas le secret', s.secret === true && s.memoire === true && !JSON.stringify(s).includes(jwk.d));
// un faux serveur (autre clé) est refusé par l'extension
const envFaux = { CLE_PRIVEE_LICENCE: JSON.stringify(await crypto.subtle.exportKey('jwk', autre.privateKey)), LICENCES };
k = await L.controlerEnLigne({ cle: cleA, appareil: APP }, 'verifier', async (url, o) => traiter(new Request(url, { method: 'POST', body: o.body }), envFaux, 'verifier', { lireEtat }), SRV);
t('faux serveur : refusé par l\'extension', /non signée/.test(k.erreur || ''), JSON.stringify(k));

// ---------------- administration (jetons ZTIA1 signés par le générateur)
const admin = async (contenu, cle = prive, le = Date.now(), methode = 'POST') => {
  const jeton = await fabriquer({ t: 'admin', le, ...contenu }, cle, 'ZTIA1');
  const r = await traiter(new Request(SRV + '/admin', { method: methode, body: methode === 'POST' ? JSON.stringify({ jeton }) : undefined }), env, 'admin', { lireEtat });
  return { statut: r.status, cors: r.headers.get('access-control-allow-origin'), corps: methode === 'OPTIONS' ? null : await r.json() };
};
const cleB = await licence('ZTIP-ESSAI-0010');
await controle(cleB, APP, 'activer');
let a = await admin({ op: 'liste' });
t('admin : liste des fiches + révocations du fichier', a.statut === 200 && a.cors === '*' && a.corps.fiches.some(f => f.numero === 'ZTIP-ESSAI-0010' && f.appareil === APP) && a.corps.revoqueesFichier.includes('ZTIP-ESSAI-0002'), JSON.stringify(a));
t('admin : préflight CORS', (await admin({}, prive, Date.now(), 'OPTIONS')).statut === 204);
t('admin : jeton signé par une autre clé refusé', (await admin({ op: 'liste' }, autre.privateKey)).statut === 403);
t('admin : jeton périmé (3 min) refusé', (await admin({ op: 'liste' }, prive, Date.now() - 3 * 60e3)).statut === 403);
const sansJeton = await traiter(new Request(SRV + '/admin', { method: 'POST', body: JSON.stringify({ op: 'liste' }) }), env, 'admin', { lireEtat });
t('admin : sans jeton refusé', sansJeton.status === 403);
const faux = await fabriquer({ n: 'X', c: 'Atelier Essai', a: APP, d: '2026-01-01', f: '2027-12-31', m: 12 }); // une clé de licence n'est pas un jeton d'administration
t('admin : clé de licence utilisée comme jeton refusée', (await traiter(new Request(SRV + '/admin', { method: 'POST', body: JSON.stringify({ jeton: faux }) }), env, 'admin', { lireEtat })).status === 403);
a = await admin({ op: 'prolonger', numero: 'ZTIP-ESSAI-0010', jusqua: '2029-01-31' });
k = await controle(cleB, APP);
t('admin : prolongation vue par l\'extension', a.corps.ok && k.statut === 'active' && k.jusqua === '2029-01-31', JSON.stringify(k));
t('admin : date invalide refusée', (await admin({ op: 'prolonger', numero: 'ZTIP-ESSAI-0010', jusqua: '31/01/2029' })).statut === 400);
await admin({ op: 'message', numero: 'ZTIP-ESSAI-0010', message: 'Pensez au renouvellement' });
k = await controle(cleB, APP);
t('admin : message transmis', k.message === 'Pensez au renouvellement', JSON.stringify(k));
await admin({ op: 'revoquer', numero: 'ZTIP-ESSAI-0010', revoquee: true });
k = await controle(cleB, APP);
t('admin : révocation immédiate', k.statut === 'revoquee', JSON.stringify(k));
await admin({ op: 'revoquer', numero: 'ZTIP-ESSAI-0010', revoquee: false });
k = await controle(cleB, APP);
t('admin : révocation annulée', k.statut === 'active', JSON.stringify(k));
await controle(cleB, APP, 'liberer');
t('admin : libérée avant effacement', (await controle(cleB, APP)).statut === 'liberee');
a = await admin({ op: 'delier', numero: 'ZTIP-ESSAI-0010' });
k = await controle(cleB, APP, 'activer');
t('admin : fiche effacée, licence réactivable', a.corps.ok && k.statut === 'active', JSON.stringify(k));
t('admin : numéro invalide refusé', (await admin({ op: 'message', numero: 'a b', message: 'x' })).statut === 400);
t('admin : opération inconnue refusée', (await admin({ op: 'tout-effacer', numero: 'ZTIP-ESSAI-0010' })).statut === 400);

console.log(`Essai local du service de licences : ${ok} réussis, ${ko} échoués.`);
process.exit(ko ? 1 : 0);
