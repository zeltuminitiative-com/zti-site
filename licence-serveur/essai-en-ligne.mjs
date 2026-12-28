// Essai EN LIGNE du service de licences : le vrai code de l'extension (controlerEnLigne) appelle le vrai service.
// node essai-en-ligne.mjs "<dossier de l'extension>" [adresse du service]
// ATTENTION : l'aperçu et la production partagent la même mémoire ; les fiches d'essai sont effacées à la fin.
// Après la bascule, refaire d'abord etat-licences.txt avec la clé neuve (sinon l'essai « licence révoquée » échoue).
// Licences d'essai seulement (numéros ZTIP-ESSAI-…, client « Atelier Essai », appareils fictifs).
// La clé privée est lue en mémoire (dossier PRIVÉ, hors dépôt) pour fabriquer ces licences ; jamais affichée.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const ext = process.argv[2];
const SRV = process.argv[3] || 'https://corrections-test.zti-sarl.pages.dev/licence';
const L = await import(pathToFileURL(ext + '/commun/licence.js').href);
// Avant la bascule, une seule clé fait tout ; après, la clé neuve fabrique les licences et l'ancienne signe les réponses.
const PRIVE = process.argv[4] || ext + '/../Licences (PRIVÉ)';
const lirePrive = (apres, avant) => fs.readFileSync(PRIVE + '/' + (fs.existsSync(PRIVE + '/' + apres) ? apres : avant), 'utf8');
const j = JSON.parse(lirePrive('cle-privee-LICENCES-NE-JAMAIS-DIFFUSER.json', 'cle-privee-NE-JAMAIS-DIFFUSER.json'));
const prive = await crypto.subtle.importKey('jwk', { kty: j.kty, crv: j.crv, x: j.x, y: j.y, d: j.d }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
const autre = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const b64u = o => Buffer.from(o).toString('base64url');
async function fabriquer(contenu, cle = prive) {
  const d = b64u(new TextEncoder().encode(JSON.stringify(contenu)));
  return `ZTIP1.${d}.${b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, cle, new TextEncoder().encode(d)))}`;
}
let ok = 0, ko = 0; const t = (n, c, i = '') => { if (c) { ok++; console.log('ok  ', n); } else { ko++; console.log('ÉCHEC', n, i); } };
const now = Date.now();
// Un numéro neuf à chaque essai (la mémoire garde les essais précédents).
const suffixe = String(now).slice(-6);
const L1 = 'ZTIP-ESSAI-A' + suffixe, LIB = 'ZTIP-ESSAI-L' + suffixe;
const APP = 'ESSA-IAPP-AREI', APP2 = 'ESSA-IAUT-REPC';
const lic = (n, a = APP, cle) => fabriquer({ n, c: 'Atelier Essai', a, d: '2026-01-01', f: '2027-12-31', m: 12, e: now }, cle);
const controle = (cle, appareil, action = 'verifier') => L.controlerEnLigne({ cle, appareil, version: '1.4.99' }, action, fetch, SRV);

const s = await (await fetch(SRV + '/sante')).json();
t('santé : secret et mémoire branchés', s.secret === true && s.memoire === true, JSON.stringify(s));
t('santé : nouveau moteur, clé attendue en place', !!s.moteur && s.cleAttendue === true, JSON.stringify(s));
let k = await controle(await lic(L1), APP, 'activer');
t('licence active (réponse signée vérifiée par l\'extension)', k.statut === 'active' && !k.erreur, JSON.stringify(k));
k = await controle(await lic(L1), APP);
t('vérification suivante : active', k.statut === 'active', JSON.stringify(k));
k = await controle(await lic('ZTIP-ESSAI-0002'), APP);
t('licence révoquée (fichier d\'état) : revoquee', k.statut === 'revoquee', JSON.stringify(k));
k = await controle(await lic(L1), APP2);
t('autre appareil : appareil-different', k.statut === 'appareil-different', JSON.stringify(k));
k = await controle(await lic('ZTIP-ESSAI-F' + suffixe, APP, autre.privateKey), APP);
t('clé fausse : inconnue', k.statut === 'inconnue', JSON.stringify(k));
k = await controle(await lic(LIB), APP, 'activer');
k = await controle(await lic(LIB), APP, 'liberer');
t('libération : liberee', k.statut === 'liberee', JSON.stringify(k));
k = await controle(await lic(LIB), APP);
t('après libération : la clé ne sert plus', k.statut === 'liberee', JSON.stringify(k));
// L'extension elle-même tranche : réponse rejouée trop vieille refusée (contrôle local, rien à faire côté serveur).
const r = await fetch(SRV + '/verifier', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cle: await lic(L1), appareil: APP, version: '1.4.99' }) });
const brut = await r.json();
k = await L.controlerEnLigne({ cle: await lic(L1), appareil: APP }, 'verifier', async () => ({ ok: true, json: async () => brut }), SRV, now + 20 * 60e3);
t('réponse rejouée 20 min plus tard : refusée par l\'extension', /périmée/.test(k.erreur || ''), JSON.stringify(k));
t('GET sur verifier : 405', (await fetch(SRV + '/verifier')).status === 405);
t('action inconnue : 404', (await fetch(SRV + '/effacer', { method: 'POST', body: '{}' })).status === 404);

// ---------------- administration (jetons signés comme le générateur), puis nettoyage des fiches d'essai
async function jeton(contenu, cle = prive, le = Date.now()) {
  const d = b64u(new TextEncoder().encode(JSON.stringify({ t: 'admin', le, ...contenu })));
  return `ZTIA1.${d}.${b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, cle, new TextEncoder().encode(d)))}`;
}
const admin = async (contenu, cle, le) => { const r = await fetch(SRV + '/admin', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jeton: await jeton(contenu, cle, le) }) }); return { statut: r.status, corps: await r.json().catch(() => ({})) }; };
let a = await admin({ op: 'liste' });
t('admin : liste (fiche d\'essai présente)', a.statut === 200 && a.corps.fiches.some(f => f.numero === L1 && f.appareil === APP), JSON.stringify(a).slice(0, 300));
t('admin : autre clé refusée', (await admin({ op: 'liste' }, autre.privateKey)).statut === 403);
t('admin : jeton périmé refusé', (await admin({ op: 'liste' }, prive, Date.now() - 3 * 60e3)).statut === 403);
t('admin : préflight CORS (générateur ouvert depuis le disque)', (await fetch(SRV + '/admin', { method: 'OPTIONS', headers: { origin: 'null', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } })).headers.get('access-control-allow-origin') === '*');
await admin({ op: 'prolonger', numero: L1, jusqua: '2029-01-31' });
await admin({ op: 'message', numero: L1, message: 'Message d\'essai' });
k = await controle(await lic(L1), APP);
t('admin : prolongation et message vus par l\'extension', k.statut === 'active' && k.jusqua === '2029-01-31' && k.message === 'Message d\'essai', JSON.stringify(k));
await admin({ op: 'revoquer', numero: L1, revoquee: true });
t('admin : révocation immédiate', (await controle(await lic(L1), APP)).statut === 'revoquee');
await admin({ op: 'revoquer', numero: L1, revoquee: false });
t('admin : révocation annulée', (await controle(await lic(L1), APP)).statut === 'active');
for (const n of [L1, LIB]) await admin({ op: 'delier', numero: n });
a = await admin({ op: 'liste' });
t('nettoyage : fiches d\'essai effacées', a.statut === 200 && !a.corps.fiches.some(f => [L1, LIB].includes(f.numero)), JSON.stringify(a.corps).slice(0, 300));

console.log(`Essai en ligne (${SRV}) : ${ok} réussis, ${ko} échoués.`);
process.exit(ko ? 1 : 0);
