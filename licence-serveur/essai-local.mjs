// Essai local du service de licences : moteur du serveur + vrai code de l'extension (controlerEnLigne).
// node essai-local.mjs "<dossier de l'extension>"
// La clé privée est lue en mémoire dans le dossier PRIVÉ (hors dépôt), jamais affichée ni écrite.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { traiter, revocationsDuFichier, CLE_PUBLIQUE, CLE_REPONSES, DUREE_CODE } from './moteur.js';

const ext = process.argv[2];
const L = await import(pathToFileURL(ext + '/commun/licence.js').href);
// Avant la bascule, une seule clé fait tout ; après, la clé neuve fabrique les licences et l'ancienne signe les réponses.
const PRIVE = process.argv[3] || ext + '/../Licences (PRIVÉ)';
const lirePrive = (apres, avant) => fs.readFileSync(PRIVE + '/' + (fs.existsSync(PRIVE + '/' + apres) ? apres : avant), 'utf8');
const brut = lirePrive('cle-du-serveur-NE-JAMAIS-DIFFUSER.json', 'cle-privee-NE-JAMAIS-DIFFUSER.json'); // secret du serveur
const jwk = JSON.parse(lirePrive('cle-privee-LICENCES-NE-JAMAIS-DIFFUSER.json', 'cle-privee-NE-JAMAIS-DIFFUSER.json')); // fabrique les licences
const prive = await crypto.subtle.importKey('jwk', { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
const autre = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const b64u = o => Buffer.from(o).toString('base64url');
async function fabriquer(contenu, cle = prive, prefixe = 'ZTIP1') {
  const d = b64u(new TextEncoder().encode(JSON.stringify(contenu)));
  return `${prefixe}.${d}.${b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, cle, new TextEncoder().encode(d)))}`;
}
let ok = 0, ko = 0; const t = (n, c, i = '') => { if (c) ok++; else { ko++; console.log('ÉCHEC', n, i); } };

// Mémoire KV simulée
const kv = new Map(), metas = new Map();
const LICENCES = { get: async (k, type) => kv.has(k) ? (type === 'json' ? JSON.parse(kv.get(k)) : kv.get(k)) : null, put: async (k, v, o) => { kv.set(k, v); metas.set(k, o?.metadata); },
  delete: async k => { kv.delete(k); }, list: async ({ prefix = '' } = {}) => ({ keys: [...kv.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name, ...(metas.get(name) ? { metadata: metas.get(name) } : {}) })), list_complete: true }) };
const env = { CLE_PRIVEE_LICENCE: brut, LICENCES };
const PUB_REPONSES = CLE_REPONSES;
const separees = CLE_PUBLIQUE.x !== CLE_REPONSES.x;
if (separees) { // après la bascule : une clé du serveur volée ne fabrique pas de licence
  const vole = await crypto.subtle.importKey('jwk', JSON.parse(brut), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const fausse = await fabriquer({ n: 'ZTIP-X', c: 'x', a: 'ESSA-IAPP-AREI', d: '2026-01-01', f: '2027-12-31', m: 12, e: 1 }, vole);
  t('clé du serveur : licence refusée par le programme', !(await L.signatureValide(fausse)));
  t('clé du serveur : réponse acceptée', await L.signeServeur('abc', b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, vole, new TextEncoder().encode('abc')))));
  const r = await traiter(new Request('https://essai.local/licence/verifier', { method: 'POST', body: JSON.stringify({ cle: fausse, appareil: 'ESSA-IAPP-AREI' }) }), env, 'verifier');
  t('clé du serveur : licence refusée par le serveur', JSON.parse(Buffer.from((await r.json()).reponse, 'base64url')).statut === 'inconnue');
}
{
  const sante = async e => (await traiter(new Request('https://essai.local/licence/sante'), e, 'sante')).json();
  const s = await sante(env), faux = JSON.stringify(await crypto.subtle.exportKey('jwk', autre.privateKey));
  t('santé : bonne clé, version du moteur, clés séparées ou non', s.cleAttendue === true && !!s.moteur && s.clesSeparees === separees);
  t('santé : une autre clé dans Cloudflare est signalée', (await sante({ ...env, CLE_PRIVEE_LICENCE: faux })).cleAttendue === false);
}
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
{ const g = JSON.parse(kv.get('licence:ZTIP-ESSAI-0001')); t('type et dates donnés au serveur par le programme', g.debut === '2026-01-01' && g.fin === '2027-12-31' && g.mois === 12 && g.client === 'Atelier Essai', JSON.stringify(g)); }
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

// ---------------------------------------------------------------- vérification de l'e-mail (21/12/2026)
{
  const partis = [];
  const envoyerCourriel = async (courriel, m) => { partis.push({ courriel, m }); return true; };
  const ORIG = 'chrome-extension://pdmminhibfgglbppnlcbknocmahdflfi';
  const appel = async (action, corps, o = {}) => {
    const r = await traiter(new Request(SRV + '/' + action, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIG }, body: JSON.stringify(corps) }), o.env || env, action, { lireEtat, envoyerCourriel: o.sansEnvoi ? undefined : envoyerCourriel, maintenant: o.maintenant });
    return { statut: r.status, corps: await r.json(), cors: r.headers.get('access-control-allow-origin') };
  };
  const pub = await crypto.subtle.importKey('jwk', PUB_REPONSES, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const lire = async c => {
    if (!c.reponse || !c.signature) return null;
    const okSig = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, Buffer.from(c.signature, 'base64url'), new TextEncoder().encode(c.reponse));
    return okSig ? JSON.parse(Buffer.from(c.reponse, 'base64url').toString()) : null;
  };
  const MAIL = 'atelier@essai.test', APPC = 'ESSA-ICOU-RRIE';
  let r = await appel('courriel-code', { courriel: MAIL, appareil: APPC, version: '1.4.99' });
  t('courriel : code envoyé, jeton rendu, CORS de l\'extension', r.statut === 200 && /^ZTIC1\./.test(r.corps.jeton) && r.cors === ORIG, JSON.stringify(r));
  const code = partis.at(-1)?.m.texte.match(/: (\d{6})/)?.[1];
  t('courriel : e-mail en français, code de 6 chiffres, 15 minutes, sans tiret long', partis.length === 1 && partis[0].courriel === MAIL && /^\d{6}$/.test(code || '') && /valable 15 minutes/.test(partis[0].m.texte) && partis[0].m.sujet === 'ZTi Prospection : votre code de vérification' && !/—/.test(partis[0].m.texte + partis[0].m.html));
  t('courriel : le jeton ne contient ni l\'adresse ni le code', !r.corps.jeton.includes(code) && !Buffer.from(r.corps.jeton.split('.')[1], 'base64url').toString().includes('atelier'));
  const jeton = r.corps.jeton;
  let v = await lire((await appel('courriel-verifier', { courriel: MAIL, appareil: APPC, code: code === '000000' ? '111111' : '000000', jeton })).corps);
  t('vérifier : code faux -> « faux », réponse signée', v?.statut === 'faux' && v.courriel === MAIL && v.appareil === APPC && Math.abs(v.le - Date.now()) < 60e3, JSON.stringify(v));
  v = await lire((await appel('courriel-verifier', { courriel: 'autre@essai.test', appareil: APPC, code, jeton })).corps);
  t('vérifier : bon code mais autre adresse -> « faux »', v?.statut === 'faux');
  v = await lire((await appel('courriel-verifier', { courriel: MAIL, appareil: 'ESSA-IAUT-REPC', code, jeton })).corps);
  t('vérifier : bon code mais autre poste -> « faux »', v?.statut === 'faux');
  v = await lire((await appel('courriel-verifier', { courriel: MAIL, appareil: APPC, code, jeton })).corps);
  t('vérifier : bon code -> « verifie », signé par ZTi', v?.statut === 'verifie', JSON.stringify(v));
  v = await lire((await appel('courriel-verifier', { courriel: MAIL, appareil: APPC, code, jeton })).corps);
  t('vérifier : code à usage unique (2e fois refusé)', v?.statut === 'trop', JSON.stringify(v));
  r = await appel('courriel-code', { courriel: MAIL, appareil: APPC });
  const code2 = partis.at(-1).m.texte.match(/: (\d{6})/)[1], j2 = r.corps.jeton;
  v = await lire((await appel('courriel-verifier', { courriel: MAIL, appareil: APPC, code: code2, jeton: j2 }, { maintenant: Date.now() + DUREE_CODE + 1000 })).corps);
  t('vérifier : après 15 minutes -> « expire »', v?.statut === 'expire', JSON.stringify(v));
  r = await appel('courriel-code', { courriel: MAIL, appareil: APPC });
  const j3 = r.corps.jeton, c3 = partis.at(-1).m.texte.match(/: (\d{6})/)[1], mauvais = c3 === '123456' ? '654321' : '123456';
  const statuts = [];
  for (let i = 0; i < 5; i++) statuts.push((await lire((await appel('courriel-verifier', { courriel: MAIL, appareil: APPC, code: mauvais, jeton: j3 })).corps))?.statut);
  v = await lire((await appel('courriel-verifier', { courriel: MAIL, appareil: APPC, code: c3, jeton: j3 })).corps);
  t('vérifier : 5 codes faux -> « trop », même le bon code ensuite', statuts.join(',') === 'faux,faux,faux,faux,trop' && v?.statut === 'trop', statuts.join(',') + ' / ' + v?.statut);
  r = await appel('courriel-code', { courriel: MAIL, appareil: APPC });
  t('code : 4e envoi dans l\'heure refusé (3 au plus par poste)', r.statut === 429 && /Trop de codes/.test(r.corps.erreur), JSON.stringify(r));
  r = await appel('courriel-code', { courriel: MAIL, appareil: APPC }, { maintenant: Date.now() + 3601e3 });
  t('code : de nouveau possible après une heure', r.statut === 200 && r.corps.jeton);
  r = await appel('courriel-code', { courriel: 'nom@exemple', appareil: 'ESSA-IVAL-IDEC' });
  t('code : adresse invalide refusée', r.statut === 400 && /Adresse e-mail invalide/.test(r.corps.erreur));
  r = await appel('courriel-code', { courriel: MAIL, appareil: 'mauvais' });
  t('code : code de l\'appareil invalide refusé', r.statut === 400);
  v = await lire((await appel('courriel-verifier', { courriel: MAIL, appareil: APPC, code: '123456', jeton: 'ZTIC1.abc.def' })).corps);
  t('vérifier : jeton fabriqué -> « faux »', v?.statut === 'faux');
  r = await appel('courriel-code', { courriel: MAIL, appareil: 'ESSA-ISAN-SBRE' }, { sansEnvoi: true });
  t('code : sans Brevo configuré -> erreur claire 503', r.statut === 503 && /pas encore configuré/.test(r.corps.erreur));
  const enEchec = await traiter(new Request(SRV + '/courriel-code', { method: 'POST', body: JSON.stringify({ courriel: MAIL, appareil: 'ESSA-IECH-ECEE' }) }), env, 'courriel-code', { envoyerCourriel: async () => false });
  t('code : envoi refusé par le service de courriel -> erreur 502, tentative comptée (audit, point 13)', enEchec.status === 502 && JSON.parse(kv.get('courriel-envois:ESSA-IECH-ECEE')).n === 1);
  const opt = await traiter(new Request(SRV + '/courriel-code', { method: 'OPTIONS', headers: { origin: ORIG } }), env, 'courriel-code', {});
  t('CORS : demande préalable acceptée pour l\'extension', opt.status === 204 && opt.headers.get('access-control-allow-origin') === ORIG);
  const optAutre = await traiter(new Request(SRV + '/courriel-code', { method: 'OPTIONS', headers: { origin: 'https://exemple.test' } }), env, 'courriel-code', {});
  t('CORS : autre origine non autorisée', !optAutre.headers.get('access-control-allow-origin'));
  t('mémoire : aucune adresse ni code gardés', [...kv.entries()].every(([k, val]) => !String(k + val).includes('atelier') && !String(val).includes(code)));
  const sante = await (await traiter(new Request(SRV + '/sante'), env, 'sante', {})).json();
  t('santé : indique courriel non configuré ici', sante.courriel === false);
}

// ---------------------------------------------------------------- licence passée à 5 ans (23/12/2026)
{
  const N = 'ZTIP-ESSAI-ILLI', AP = 'ESSA-IILL-IMIT', j = ms => new Date(ms).toLocaleDateString('fr-CA');
  const c12 = await fabriquer({ n: N, c: 'Atelier Essai', a: AP, d: j(now - 864e5), f: j(now + 364 * 864e5), m: 12, e: now });
  const etat = async (k, quand = Date.now()) => L.etatLicence({ cle: c12, appareil: AP, controle: { ...k, le: quand }, cleLe: quand }, quand, SRV);
  let k = await controle(c12, AP, 'activer'), e = await etat(k);
  t('5 ans : au départ, 12 mois avec une date de fin', e.valide && !e.illimitee && !!e.fin, JSON.stringify(e));
  const cinq = j(now + 1826 * 864e5);
  await admin({ op: 'prolonger', numero: N, jusqua: cinq });
  k = await controle(c12, AP); e = await etat(k);
  t('5 ans : la clé de 12 mois va jusqu\'à 5 ans sans nouvelle clé', e.valide && !e.illimitee && e.fin === cinq, JSON.stringify(e));
  t('5 ans : valable après 4 ans, expirée après 6 ans', (await etat(k, now + 1460 * 864e5)).valide && (await etat(k, now + 2190 * 864e5)).raison === 'expiree');
  await admin({ op: 'revoquer', numero: N, revoquee: true });
  t('5 ans : reste révocable', !(await etat(await controle(c12, AP))).valide);
  await admin({ op: 'revoquer', numero: N, revoquee: false }); await admin({ op: 'prolonger', numero: N, jusqua: null });
  k = await controle(c12, AP); e = await etat(k);
  t('5 ans retirés : date de la clé revenue', e.valide && !e.illimitee && e.fin === j(now + 364 * 864e5), JSON.stringify(e));
  t('5 ans retirés : expirée après 12 mois', (await etat(k, now + 400 * 864e5)).raison === 'expiree');
}

// ---------------------------------------------------------------- demande de licence (22/12/2026)
{
  const partis = [];
  const envoyerCourriel = async (boite, m, repondreA) => { partis.push({ boite, m, repondreA }); return true; };
  const ORIG = 'chrome-extension://pdmminhibfgglbppnlcbknocmahdflfi';
  const envD = { ...env, BREVO_API_KEY: 'x', COURRIEL_EXPEDITEUR: 'boite@essai.test' };
  const demande = async (corps, o = {}) => {
    const r = await traiter(new Request(SRV + '/demande-licence', { method: o.methode || 'POST', headers: { 'content-type': 'application/json', origin: ORIG }, body: o.methode ? undefined : (typeof corps === 'string' ? corps : JSON.stringify(corps)) }), o.env || envD, 'demande-licence', { envoyerCourriel: o.echec ? async () => false : o.sansEnvoi ? undefined : envoyerCourriel, maintenant: o.maintenant });
    return { statut: r.status, corps: r.status === 204 ? null : await r.json(), cors: r.headers.get('access-control-allow-origin') };
  };
  const APPD = 'ESSA-IDEM-ANDE';
  const TEXTE = 'DEMANDE DE LICENCE\nClient : Atelier Essai\nE-mail : Atelier@Essai.test\nDurée : 3 mois\n<b>gras</b> & co';
  let r = await demande({ appareil: APPD, version: '1.4.82', duree: '3m', texte: TEXTE });
  const p = partis.at(-1);
  t('demande : envoyée, { ok: true }, CORS de l\'extension', r.statut === 200 && r.corps.ok === true && r.cors === ORIG, JSON.stringify(r));
  t('demande : à la boîte de ZTi (COURRIEL_EXPEDITEUR par défaut)', p?.boite === 'boite@essai.test');
  t('demande : objet avec durée en clair et appareil', p?.m.sujet === 'ZTi Prospection : demande de licence (3 mois) - ESSA-IDEM-ANDE', p?.m.sujet);
  t('demande : texte tel quel, HTML échappé', p?.m.texte === TEXTE && p?.m.html.includes('&lt;b&gt;gras&lt;/b&gt; &amp; co') && !p?.m.html.includes('<b>gras'));
  t('demande : adresse du client en réponse (Reply-To)', p?.repondreA === 'atelier@essai.test', p?.repondreA);
  await demande({ appareil: APPD, duree: '1a', texte: 'Sans adresse' });
  t('demande : sans adresse, pas de Reply-To', partis.at(-1).repondreA === '');
  await demande({ appareil: APPD, duree: 'illimitee', texte: 'x' });
  t('demande : ancienne « illimitée » reçue comme 5 ans', /\(5 ans\)/.test(partis.at(-1).m.sujet), partis.at(-1).m.sujet);
  r = await demande({ appareil: APPD, duree: '1m', texte: 'x' });
  t('demande : 4e dans l\'heure refusée (429)', r.statut === 429 && /Trop de demandes/.test(r.corps.erreur), JSON.stringify(r));
  r = await demande({ appareil: APPD, duree: '1m', texte: 'x' }, { maintenant: Date.now() + 3601e3 });
  t('demande : de nouveau possible après une heure', r.statut === 200);
  await demande({ appareil: 'ESSA-ICIN-QANS', duree: '5a', texte: 'x' });
  t('demande : 5 ans acceptés, en clair dans l\'objet', /\(5 ans\) - ESSA-ICIN-QANS$/.test(partis.at(-1).m.sujet), partis.at(-1).m.sujet);
  await demande({ appareil: 'ESSA-IVIN-GTQA', duree: '2a', texte: 'x' }); const o24 = partis.at(-1).m.sujet; await demande({ appareil: 'ESSA-IVIN-GTQA', duree: '1a', texte: 'x' });
  t('demande : 24 mois et 12 mois en clair dans l\'objet', /\(24 mois\)/.test(o24) && /\(12 mois\)/.test(partis.at(-1).m.sujet), o24);
  t('demande : durées gratuites jamais commandables', (await demande({ appareil: 'ESSA-IGRA-TUIT', duree: 'j7', texte: 'x' })).statut === 400 && (await demande({ appareil: 'ESSA-IGRA-TUIT', duree: 'j30', texte: 'x' })).statut === 400);
  t('demande : appareil hors format refusé', (await demande({ appareil: 'BANC-TEST-0001', duree: '1m', texte: 'x' })).statut === 400);
  t('demande : durée inconnue refusée', (await demande({ appareil: 'ESSA-IDUR-EEEE', duree: '9a', texte: 'x' })).statut === 400);
  t('demande : durée « toString » refusée', (await demande({ appareil: 'ESSA-IDUR-EEEE', duree: 'toString', texte: 'x' })).statut === 400);
  t('demande : texte vide refusé', (await demande({ appareil: 'ESSA-IDUR-EEEE', duree: '1m', texte: '  ' })).statut === 400);
  t('demande : texte de 2001 caractères refusé', (await demande({ appareil: 'ESSA-IDUR-EEEE', duree: '1m', texte: 'a'.repeat(2001) })).statut === 400);
  t('demande : texte de 2000 caractères accepté', (await demande({ appareil: 'ESSA-ILON-GUEE', duree: '6m', texte: 'a'.repeat(2000) })).statut === 200);
  t('demande : corps illisible refusé', (await demande('{pas du json')).statut === 400);
  r = await demande({ appareil: 'ESSA-IECH-ECDE', duree: '1m', texte: 'x' }, { echec: true });
  t('demande : refus du service de courriel -> 502, tentative comptée (audit, point 13)', r.statut === 502 && JSON.parse(kv.get('demandes:ESSA-IECH-ECDE')).n === 1);
  r = await demande({ appareil: 'ESSA-ISAN-SBRD', duree: '1m', texte: 'x' }, { sansEnvoi: true, env });
  t('demande : sans Brevo configuré -> 503', r.statut === 503 && /pas encore configuré/.test(r.corps.erreur));
  r = await demande(null, { methode: 'OPTIONS' });
  t('demande : CORS préalable accepté pour l\'extension', r.statut === 204 && r.cors === ORIG);
  t('demande : rien gardé sauf le compteur', [...kv.keys()].filter(k => k.startsWith('demandes:')).every(k => /^demandes:[A-Z2-9-]+$/.test(k)) && [...kv.entries()].filter(([k]) => !k.startsWith('licence:')).every(([k, val]) => !String(k + val).includes('Atelier') && !String(val).includes('DEMANDE')));
}

// ---------------------------------------------------------------- postes en version d'essai
{
  const A = 'ESSA-IPST-EENE', J = 864e5, T0 = Date.now();
  let permis = true;
  const post = async (corps, o = {}) => { const r = await traiter(new Request(SRV + '/essai', { method: o.methode || 'POST', body: o.methode ? undefined : typeof corps === 'string' ? corps : JSON.stringify(corps) }), env, 'essai', { maintenant: o.le, limiteur: async () => permis }); const j = r.status === 204 ? {} : await r.json(); return { statut: r.status, j, c: j.reponse ? JSON.parse(Buffer.from(j.reponse, 'base64url').toString()) : null }; };
  const adm = async c => { const r = await traiter(new Request(SRV + '/admin', { method: 'POST', body: JSON.stringify({ jeton: await fabriquer({ t: 'admin', le: Date.now(), ...c }, c.faux ? autre.privateKey : prive, 'ZTIA1') }) }), env, 'admin', { lireEtat }); return { statut: r.status, j: await r.json() }; };
  const vu = async () => (await adm({ op: 'liste' })).j.essais.find(e => e.appareil === A);
  { // 28/12/2026 : preuve du poste
    const B = 'ESSA-IPRE-UVEE', S1 = 'secret-du-premier-poste-1', S2 = 'secret-d-un-autre-poste-2', D = async () => (await adm({ op: 'liste' })).j.essais.find(e => e.appareil === B);
    await post({ appareil: B, version: '1', depuis: T0 - J, client: 'Atelier Essai' }); await post({ appareil: B, version: '1', depuis: T0 - J, preuve: S1 });
    t('preuve : adoptée par un poste déjà déclaré, jamais montrée', (await D()).prouve && !JSON.stringify(await D()).includes(S1) && !(await D()).preuve && !kv.get('essai:' + B).includes(S1));
    const cleP = await licence('ZTIP-ESSAI-0200', B); await adm({ op: 'livrer', appareil: B, cle: cleP });
    const x = await post({ appareil: B, version: '9', depuis: T0 - 90 * J, client: 'Intrus', preuve: S2 }, { le: T0 + 2 * J });
    t('preuve : un autre poste ne reçoit pas la licence et ne change rien', x.c.statut === 'essai' && !x.c.cle && x.c.depuis === T0 - J && (await D()).client === 'Atelier Essai' && (await D()).autrePosteLe === T0 + 2 * J, JSON.stringify([x.c, await D()]));
    t('preuve : sans secret, pareil', !(await post({ appareil: B })).c.cle); t('preuve : le vrai poste reçoit sa licence', (await post({ appareil: B, preuve: S1 })).c.cle === cleP);
    await adm({ op: 'oublier', appareil: B }); t('preuve : poste oublié, il peut se déclarer de nouveau', (await post({ appareil: B, preuve: S2 })).c.statut === 'essai' && (await D()).prouve); await adm({ op: 'oublier', appareil: B });
  }
  { // 28/12/2026 : un passage parti d'une vieille lecture n'efface plus une décision
    const N = 'ZTIP-ESSAI-0201', c = await licence(N); await controle(c, APP, 'activer');
    const vieux = kv.get('licence:' + N); await adm({ op: 'prolonger', numero: N, jusqua: '2030-01-31' }); kv.set('licence:' + N, vieux);
    t('décision : la prolongation survit', (await controle(c, APP)).jusqua === '2030-01-31');
    await adm({ op: 'revoquer', numero: N, revoquee: true }); kv.set('licence:' + N, vieux);
    t('décision : la révocation survit', (await controle(c, APP)).statut === 'revoquee' && (await adm({ op: 'liste' })).j.fiches.find(f => f.numero === N)?.revoquee === true);
    await adm({ op: 'revoquer', numero: N, revoquee: false }); await controle(c, APP, 'liberer'); kv.set('licence:' + N, vieux);
    t('décision : la libération survit', (await controle(c, APP)).statut === 'liberee');
    await adm({ op: 'delier', numero: N }); t('délier efface tout', ![...kv.keys()].some(x => x.endsWith(N)));
    kv.set('licence:' + N, JSON.stringify({ appareil: APP, revoquee: true, message: 'ancien' })); t('ancienne fiche : sa révocation compte toujours', (await controle(c, APP)).statut === 'revoquee');
    await adm({ op: 'revoquer', numero: N, revoquee: false }); const y = await controle(c, APP); t('ancienne fiche : révocation annulée, message gardé', y.statut === 'active' && y.message === 'ancien', JSON.stringify(y));
    await adm({ op: 'revoquer', numero: 'ZTIP-ESSAI-0202', revoquee: true }); t('révoquée avant toute activation : visible dans la liste', (await adm({ op: 'liste' })).j.fiches.some(f => f.numero === 'ZTIP-ESSAI-0202' && f.revoquee));
    for (const n of [N, 'ZTIP-ESSAI-0202']) await adm({ op: 'delier', numero: n });
  }
  { // 28/12/2026 : e-mails, plus de contournement en changeant de code d'appareil
    const garde = new Map(kv); let partis = 0; const L32 = 'ABCDEFGHJKLMNPQR', code = i => `ESSA-I${L32[i >> 8 & 15]}${L32[i >> 4 & 15]}${L32[i & 15]}-MAIL`;
    const dem = async (i, courriel, o = {}) => (await traiter(new Request(SRV + '/courriel-code', { method: 'POST', body: JSON.stringify({ courriel, appareil: code(i) }) }), env, 'courriel-code', { envoyerCourriel: async () => { partis++; return o.part !== false; }, limiteur: o.limiteur })).status;
    for (let i = 0; i < 50; i++) await dem(i, 'cible@essai.test'); t('50 codes d\'appareil, une adresse : 3 e-mails', partis === 3, partis);
    partis = 0; t('même connexion : refusé', (await dem(60, 'b@essai.test', { limiteur: async (r, n, m) => !(n === 'courriel' && m === 10) })) === 429 && !partis);
    for (let i = 0; i < 3; i++) await dem(61, 'c@essai.test', { part: false }); partis = 0; t('envois ratés comptés aussi', (await dem(61, 'c@essai.test')) === 429 && !partis);
    partis = 0; for (let i = 100; i < 260; i++) await dem(i, `n${i}@essai.test`); t('limite de la journée', partis > 80 && partis <= 100, partis);
    t('aucune adresse gardée', ![...kv.entries()].flat().some(x => /cible@|n100@/.test(String(x)))); kv.clear(); for (const [a, b] of garde) kv.set(a, b);
  }
  let r = await post({ appareil: A, version: '1.4.90', depuis: T0 - 2 * J });
  const pub = await crypto.subtle.importKey('jwk', PUB_REPONSES, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  t('essai : déclaré, réponse signée', r.c?.statut === 'essai' && r.c.appareil === A && await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, Buffer.from(r.j.signature, 'base64url'), Buffer.from(r.j.reponse)), JSON.stringify(r));
  t('essai : visible dans la liste, avec son début', (await vu())?.depuis === T0 - 2 * J && !(await vu()).client, JSON.stringify(await vu()));
  await post({ appareil: A, version: '1.4.90', depuis: T0, client: 'Atelier Essai\n', whatsapp: '+237 6 90 00 00 01', courriel: 'A@essai.test' });
  let e = await vu();
  t('essai : client noté dès qu\'il est connu', e.client === 'Atelier Essai' && e.whatsapp === '237690000001' && e.courriel === 'a@essai.test', JSON.stringify(e));
  t('essai : réinstaller ne rajeunit pas l\'essai', e.depuis === T0 - 2 * J);
  const avant = kv.get('essai:' + A); await post({ appareil: A, version: '1.4.90', depuis: T0 });
  t('essai : pas d\'écriture inutile', kv.get('essai:' + A) === avant);
  await post({ appareil: A, version: '1.4.91' }, { le: T0 + J });
  e = await vu(); t('essai : revu le lendemain, infos gardées', e.vuLe === T0 + J && e.version === '1.4.91' && e.client === 'Atelier Essai');
  const cle = await licence('ZTIP-ESSAI-0100', A);
  t('livrer : clé d\'un autre poste refusée', (await adm({ op: 'livrer', appareil: A, cle: cleA })).statut === 400);
  t('livrer : poste inconnu, message clair', /WhatsApp/.test((await adm({ op: 'livrer', appareil: APP2, cle: await licence('ZTIP-ESSAI-0101', APP2) })).j.erreur));
  t('livrer : demande non signée par ZTi refusée', (await adm({ op: 'livrer', appareil: A, cle, faux: 1 })).statut === 403);
  t('livrer : acceptée', (await adm({ op: 'livrer', appareil: A, cle })).j.livree === 'ZTIP-ESSAI-0100');
  e = await vu(); t('livrer : la liste le montre sans donner la clé', e.livree === 'ZTIP-ESSAI-0100' && !JSON.stringify(e).includes('ZTIP1.'));
  r = await post({ appareil: A }); t('le poste reçoit sa licence', r.c.cle === cle && (await L.signatureValide(r.c.cle)));
  const av = kv.get('essai:' + A); await post({ appareil: A, version: '9' }, { le: T0 + 5 * J }); t('licence livrée : le poste n\'est plus réécrit', kv.get('essai:' + A) === av);
  k = await controle(r.c.cle, A, 'activer');
  t('licence activée : le poste n\'est plus en essai', k.statut === 'active' && !(await vu()) && !kv.has('livraison:' + A), JSON.stringify(k));
  kv.set('essai:' + A, av); metas.set('essai:' + A, JSON.parse(av)); t('effacement perdu : poste sous licence absent des essais', !(await vu())); kv.delete('licence:ZTIP-ESSAI-0100');
  await post({ appareil: A }); await adm({ op: 'oublier', appareil: A }); t('oublier : poste retiré', !(await vu()));
  permis = false; t('trop de nouveaux postes : 429, rien écrit', (await post({ appareil: A })).statut === 429 && !kv.has('essai:' + A)); permis = true;
  t('essai : code invalide et corps illisible refusés', (await post({ appareil: 'x' })).statut === 400 && (await post('{')).statut === 400);
  await post({ appareil: A, depuis: T0 + 9 * J, client: 'x'.repeat(500), courriel: 'faux', whatsapp: '12' }); e = await vu();
  t('essai : valeurs fausses écartées', e.depuis <= Date.now() && e.client.length === 80 && !e.courriel && !e.whatsapp && JSON.stringify(e).length < 1000, JSON.stringify(e).slice(0, 200));
  t('essai : GET refusé, OPTIONS accepté', (await post(null, { methode: 'GET' })).statut === 405 && (await post(null, { methode: 'OPTIONS' })).statut === 204);
}

// ---------------- économie de la mémoire Cloudflare et quota atteint
{ const app = 'ESSA-IQUO-TAKV', num = 'ZTIP-ESSAI-QUOTA', cle = await licence(num, app); let listes = 0, ecrits = 0, plein = false;
  const M = { ...LICENCES, list: async o => { listes++; return LICENCES.list(o); }, put: async (...x) => { if (plein) throw new Error('KV put() limit exceeded for the day.'); ecrits++; return LICENCES.put(...x); }, delete: async x => { if (plein) throw new Error('KV delete() limit exceeded for the day.'); return LICENCES.delete(x); } };
  const envQ = { ...env, LICENCES: M }, H = 3600e3, T = Date.now();
  const appel = async (action, h = 0) => { const r = await traiter(new Request('https://essai/licence/' + action, { method: 'POST', body: JSON.stringify({ cle, appareil: app, version: '1' }) }), envQ, action, { maintenant: T + h * H }); const j = await r.json(); return { s: r.status, statut: j.reponse && JSON.parse(Buffer.from(j.reponse, 'base64url')).statut }; };
  plein = true; let r = await appel('activer'); t('quota atteint : activation acceptée', r.s === 200 && r.statut === 'active', JSON.stringify(r));
  plein = false; await appel('verifier'); ecrits = 0;
  for (let h = 1; h <= 48; h++) await appel('verifier', h); t('48 contrôles en 2 jours : 2 enregistrements', ecrits === 2, ecrits);
  plein = true; r = await appel('verifier', 90); t('quota atteint : contrôle normal', r.statut === 'active');
  let lib = null; try { lib = await appel('liberer', 91); } catch (_) {} t('quota atteint : libération non annoncée à tort', lib?.statut !== 'liberee'); plein = false;
  kv.set('licence:' + num, JSON.stringify({ ...JSON.parse(kv.get('licence:' + num)), revoquee: true })); plein = true; t('quota atteint : révocation vue', (await appel('verifier', 92)).statut === 'revoquee'); plein = false;
  await traiter(new Request('https://essai/licence/essai', { method: 'POST', body: JSON.stringify({ appareil: 'ESSA-IQUO-TAKW', client: 'Atelier Essai' }) }), envQ, 'essai', { limiteur: async () => true });
  listes = 0; const d = b64u(new TextEncoder().encode(JSON.stringify({ t: 'admin', le: Date.now(), op: 'liste' }))), jeton = `ZTIA1.${d}.${b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, prive, new TextEncoder().encode(d)))}`;
  const l = await (await traiter(new Request('https://essai/licence/admin', { method: 'POST', body: JSON.stringify({ jeton }) }), envQ, 'admin', {})).json();
  t('une seule liste, licences et essais présents', listes === 1 && l.fiches.some(f => f.numero === num) && l.essais.some(e => e.appareil === 'ESSA-IQUO-TAKW'), JSON.stringify([listes, l.essais?.length])); }

console.log(`Essai local du service de licences : ${ok} réussis, ${ko} échoués.`);
process.exit(ko ? 1 : 0);
