// Service de licences de l'extension « ZTi Prospection » (19/12/2026).
// Appelé par l'extension : POST /licence/activer, /licence/verifier (une fois par jour), /licence/liberer,
// corps { cle, appareil, version, numero }. Réponse { reponse, signature } : « reponse » = JSON en base64url signé
// ECDSA P-256 / SHA-256 avec la clé privée des licences (secret Cloudflare CLE_PRIVEE_LICENCE, jamais dans le dépôt).
// Contrat complet : docs/serveur-licence.md de l'extension.
//
// Ce que le serveur garde (mémoire Cloudflare KV « LICENCES », clé « licence:<numéro> ») :
//   { appareil, client, debut, fin, mois?, jours?, activeLe, vuLe, version, liberee?, libereeLe?, revoquee?, jusqua?, message? }
// Les révocations viennent du fichier signé /etat-licences.txt (fabriqué par le générateur de ZTi) ; une révocation
// peut aussi être notée à la main dans la mémoire (revoquee: true).

export const CLE_PUBLIQUE = {"kty":"EC","crv":"P-256","x":"hA_joO1EJUWXC9kvqyIHYjQGRlV23vyi0oyWdHGLMSY","y":"hZ_z7izSUgA6cnZl5iXh84dT6Boghbr34Jo7We7feVE"};
// CLE_REPONSES : clé publique du secret CLE_PRIVEE_LICENCE, qui signe les réponses. La même que CLE_PUBLIQUE jusqu'à la bascule
// des clés ; ensuite CLE_PUBLIQUE est la clé neuve, gardée sur le PC de ZTi. LICENCES_AVANT : empreintes des licences d'avant
// la bascule, seules acceptées avec l'ancienne clé. Ces trois lignes sont remplies par « inverser.py ».
export const CLE_REPONSES = {"kty":"EC","crv":"P-256","x":"wUDy_SVe8RhmD6FcqsOqmk5ToII51bQ3ZS2e7oSlOCY","y":"L2QV7N_mazh1f_Ja_oMwnEKYeatHIXC_TcuaHS71HX4"};
export const LICENCES_AVANT = ["c4049b0bdcb20c556322c82286dc40a4f9bb44f3b2d7c11229d140adce0254c9"];
export const VERSION_MOTEUR = '2026-12-30c';
export const ACTIONS = ['activer', 'verifier', 'liberer'];
const FORMAT_APPAREIL = /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/;
const UN_JOUR = 24 * 3600e3;
// Mémoire gratuite de Cloudflare : 1 000 enregistrements et 1 000 listes par jour pour tout le compte. Le passage d'un poste
// n'est donc noté qu'une fois par jour, même s'il se contrôle toutes les heures ; un changement est noté tout de suite.
const PASSAGE_MS = 23 * 3600e3;
// Quota atteint : le poste reçoit quand même sa réponse ; ce qui n'a pas pu être noté le sera au contrôle suivant.
const siPossible = async f => { try { return await f(); } catch (e) { console.warn('mémoire non écrite', String(e?.message || e)); return null; } };

const enB64u = octets => btoa(String.fromCharCode(...new Uint8Array(octets))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const deB64u = s => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4)), c => c.charCodeAt(0));
const texteB64u = t => enB64u(new TextEncoder().encode(t));

function lireJeton(texte, prefixe) {
  const m = String(texte || '').replace(/\s+/g, '').match(new RegExp('^' + prefixe + '\\.([A-Za-z0-9_-]+)\\.([A-Za-z0-9_-]+)$'));
  if (!m) return null;
  try { return { contenu: JSON.parse(new TextDecoder().decode(deB64u(m[1]))), donnees: m[1], signature: m[2] }; } catch (_) { return null; }
}

async function verifier(jwkPublique, donnees, signature) {
  try {
    const cle = await crypto.subtle.importKey('jwk', jwkPublique, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, cle, deB64u(signature), new TextEncoder().encode(donnees));
  } catch (_) { return false; }
}

// Licence faite par ZTi : signée par la clé des licences, ou licence d'avant la bascule reconnue par son empreinte exacte.
async function licenceBonne(clePublique, l) {
  if (await verifier(clePublique, l.donnees, l.signature)) return true;
  if (!LICENCES_AVANT.length) return false;
  const e = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`ZTIP1.${l.donnees}.${l.signature}`)))].map(x => x.toString(16).padStart(2, '0')).join('');
  return LICENCES_AVANT.includes(e) && verifier(CLE_REPONSES, l.donnees, l.signature);
}

// Le secret placé dans Cloudflare est-il bien celui attendu ? (dit par /sante, sans rien révéler)
function secretAttendu(env) {
  try { const j = JSON.parse(secretServeur(env)); return j.x === CLE_REPONSES.x && j.y === CLE_REPONSES.y; } catch (_) { return false; }
}

// La clé privée est lue depuis le secret (texte JSON du fichier JWK) ; seuls les champs utiles sont gardés.
const secretServeur = env => env.CLE_PRIVEE_LICENCE;
async function clePriveeDepuis(secret) {
  const j = typeof secret === 'string' ? JSON.parse(secret) : secret;
  const jwk = { kty: j.kty, crv: j.crv, x: j.x, y: j.y, d: j.d };
  return crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
}

// Liste des numéros révoqués, tirée du fichier d'état signé (une absence ou un fichier faux = aucune révocation).
export async function revocationsDuFichier(texte, jwkPublique = CLE_PUBLIQUE) {
  const j = lireJeton(texte, 'ZTIE1');
  if (!j || !(await verifier(jwkPublique, j.donnees, j.signature))) return [];
  return j.contenu?.t === 'etat' && Array.isArray(j.contenu.revoquees) ? j.contenu.revoquees.map(String) : [];
}

const json = (corps, statut = 200) => new Response(JSON.stringify(corps), {
  status: statut, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
});

// 28/12/2026 (audit, point 14) : les décisions de ZTi et la libération ont leur propre place, que le passage quotidien d'un poste
// ne réécrit jamais. Avant, un passage parti d'une lecture un peu ancienne pouvait effacer une révocation ou une prolongation.
//   « licence:<n> » : passages du poste ; « decision:<n> » : { jusqua?, message?, revoquee? } ; « liberation:<n> » : { libereeLe }.
// Les fiches d'avant gardent leurs anciens champs : ils comptent tant qu'aucune décision n'est rangée à part.
const CHAMPS_DECISION = ['jusqua', 'message', 'messageFin', 'revoquee', 'navMax', 'limite'];
// Message de ZTi avec une durée (29/12/2026) : « messageFin » = heure de fin ; absent = affiché jusqu'à ce que ZTi le retire.
const messageVivant = (f, maintenant) => (f?.message && !(f.messageFin && f.messageFin <= maintenant) ? f.message : '');
const finDuMessage = (c, maintenant) => { const n = Number(c.messageFin); return n > maintenant && n < maintenant + 400 * 864e5 ? Math.floor(n) : 0; };
export function reunir(passage, decision, liberation) {
  if (!passage && !decision && !liberation) return null;
  const f = { ...(passage || {}) };
  if (decision) { for (const k of CHAMPS_DECISION) delete f[k]; for (const k of CHAMPS_DECISION) if (decision[k]) f[k] = decision[k]; }
  if (liberation) Object.assign(f, { liberee: true, libereeLe: liberation.libereeLe });
  return f;
}
async function lireFiche(env, numero) {
  const [passage, decision, liberation] = await Promise.all(['licence:', 'decision:', 'liberation:'].map(p => env.LICENCES.get(p + numero, 'json')));
  return { passage, decision, fiche: reunir(passage, decision, liberation) };
}
// Ce que le passage d'un poste a le droit d'écrire : jamais une décision (les anciens champs restent tels quels).
function passageSeul(ecrire, passage, decision) {
  const f = { ...ecrire };
  for (const k of CHAMPS_DECISION) { delete f[k]; if (!decision && passage?.[k]) f[k] = passage[k]; }
  return f;
}

// 30/12/2026 : comparées nombre par nombre (1.18.10 après 1.18.9). Deux navigateurs du même PC peuvent avoir deux versions : on garde
// la plus récente, sinon chacun réécrirait la fiche à chaque contrôle.
const rangVersion = v => String(v || '').split('.').slice(0, 4).reduce((t, x) => t * 10000 + (parseInt(x, 10) || 0), 0) * 10000 ** Math.max(0, 4 - String(v || '').split('.').length);
const plusRecente = (a, b) => rangVersion(a) > rangVersion(b);

// Décide le statut. Renvoie { statut, jusqua, message, ecrire } ; ecrire = nouvelle fiche à garder (ou null).
export function decider({ action, licence, appareil, fiche, revoquees, maintenant, version }) {
  const n = licence.n;
  if (fiche?.revoquee || revoquees.includes(n)) return { statut: 'revoquee', message: fiche?.message || '', ecrire: null };
  if (fiche?.liberee) return { statut: 'liberee', message: 'Licence libérée : demandez une nouvelle clé à ZTi.', ecrire: null };
  if (licence.a !== appareil || (fiche?.appareil && fiche.appareil !== appareil)) return { statut: 'appareil-different', message: '', ecrire: null };
  if (action === 'liberer') return { statut: 'liberee', message: '', ecrire: { ...(fiche || {}), appareil, liberee: true, libereeLe: maintenant } };
  // Type et dates lus dans la clé signée envoyée par le programme : la Gestion affiche le temps restant sans le registre.
  const dates = { client: licence.c, debut: licence.d, fin: licence.f, ...(licence.j ? { jours: licence.j } : { mois: licence.m }) };
  const aEcrire = !fiche || !fiche.vuLe || fiche.fin !== licence.f || maintenant - fiche.vuLe >= PASSAGE_MS || plusRecente(version, fiche.version);
  return {
    statut: 'active', jusqua: fiche?.jusqua || null, message: messageVivant(fiche, maintenant),
    ecrire: aEcrire ? { ...(fiche || {}), ...dates, appareil, activeLe: fiche?.activeLe || maintenant, vuLe: maintenant, version: plusRecente(fiche?.version, version) ? fiche.version : version } : null
  };
}

// ---------------------------------------------------------------- navigateurs et numéros WhatsApp d'une licence (30/12/2026, décisions de M. Meukam)
// Une licence = un PC, et 1, 2 ou 3 navigateurs (autant de numéros). Le navigateur est noté UNE fois, à sa première utilisation :
// ensuite le serveur lit seulement, sans rien écrire. Un numéro sert dans un seul navigateur à la fois.
// Licence complète : comme WhatsApp Web, « rester là-bas » ou « utiliser ici » (prendre = navigateur à quitter), sans compteur.
// Mémoire « places:<n> » : { ids: [{ id, marque, depuis }], numeros: [{ numero, id, depuis }], retires: [id], gestes: [ms] }.
// retires : navigateurs retirés par ZTi ; ils ne reprennent pas seuls la place laissée à un autre.
// gestes : garde-fou des écritures gratuites (30 par jour et par licence), jamais une sanction montrée au client.
// La limite ne compte que si « strict » : licence dont la clé porte « nav », ou limite mise par ZTi (decision.limite 'oui' / 'non').
const FORMAT_INST = /^[A-Za-z0-9_-]{20,100}$/, MARQUES = ['Chrome', 'Edge', 'Opera', 'Brave'];
const GESTES_JOUR = 30;
// Remplacer un numéro (décision de M. Meukam) : le client prévient ZTi, qui lui donne un code de 8 caractères, valable 48 h, une seule fois,
// pour ce nouveau numéro seulement. « codenum:<n> » : { h: empreinte du code, w: nouveau numéro, ancien, fin, essais }. Lu seulement quand un code arrive.
const CODE_NUM_S = 48 * 3600, ESSAIS_CODE = 5, LETTRES = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const codePropre = v => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
const empreinteCode = async (n, code) => enB64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`zti-codenum|${n}|${code}`)));
const lireNumeroWa = v => { const n = String(v ?? '').replace(/\D/g, ''); return n.length >= 8 && n.length <= 15 ? n : ''; };
const de1a3 = v => { const n = Number(v); return Number.isInteger(n) && n >= 1 && n <= 3 ? n : 0; };
export const droitsDe = (licence, fiche) => ({ max: de1a3(fiche?.navMax) || de1a3(licence?.nav) || 1, strict: fiche?.limite ? fiche.limite === 'oui' : !!de1a3(licence?.nav) });
const placesPropres = p => ({ ids: p?.ids || [], retires: p?.retires || [], numeros: p?.numeros || [], gestes: p?.gestes || [] });
// Gardé jusqu'à 120 jours après la fin de la licence. L'étiquette (metadata) évite une lecture par licence dans la liste de la Gestion.
async function garderPlaces(env, numero, p, fins) {
  const fin = Math.max(0, ...fins.map(f => Date.parse(f + 'T23:59:59Z') || 0)), { retires, gestes, ...metadata } = p;
  await env.LICENCES.put('places:' + numero, JSON.stringify(p), { metadata, ...(fin ? { expiration: Math.floor(Math.max(fin, Date.now()) / 1000) + 120 * 86400 } : {}) });
}
const oterNavigateur = (p, id) => { p.ids = p.ids.filter(x => x.id !== id); p.retires = [...p.retires.filter(x => x !== id), id].slice(-10); for (const x of p.numeros) if (x.id === id) x.id = ''; };

// Décide la place du navigateur et du numéro. Ne lit et n'écrit rien : renvoie { p, change, reponse }.
export function deciderPlaces({ avant, id, marque, numeroWa, gestes = {}, max, maintenant }) {
  const p = structuredClone(placesPropres(avant)); let change = false;
  p.gestes = p.gestes.filter(t => maintenant - t < UN_JOUR); // l'oubli seul ne vaut pas une écriture
  const libre = p.gestes.length < GESTES_JOUR, compter = () => { p.gestes.push(maintenant); change = true; };
  const moi = () => p.ids.findIndex(x => x.id === id), aPlace = () => moi() >= 0 && moi() < max, neuf = { id, marque, depuis: maintenant };
  if (moi() < 0 && p.ids.length < max && !p.retires.includes(id)) { p.ids.push(neuf); change = true; }
  if (!aPlace() && gestes.prendre && libre) { // « Utiliser ici » ; une place est libre (retiré par ZTi) : rien à quitter
    const quitte = p.ids.findIndex(x => x.id === gestes.prendre && x.id !== id);
    if (p.ids.length < max || (quitte >= 0 && quitte < max)) {
      if (p.ids.length < max) p.ids = [...p.ids.filter(x => x.id !== id), neuf];
      else { // le nouveau prend la place et les numéros du navigateur quitté, dans le même geste
        p.ids[quitte] = neuf; p.ids = p.ids.filter((x, k) => k === quitte || x.id !== id);
        for (const x of p.numeros) if (x.id === gestes.prendre) x.id = id;
      }
      p.retires = p.retires.filter(x => x !== id); compter();
    }
  }
  const place = aPlace() ? 'ok' : 'prise';
  let etatNumero;
  if (place === 'ok' && !numeroWa) etatNumero = 'illisible';
  else if (place === 'ok') {
    if (gestes.codeBon && !p.numeros.some(x => x.numero === numeroWa)) { // code de ZTi vérifié : le nouveau numéro prend la place de l'ancien
      const k = p.numeros.findIndex(x => x.numero === gestes.codeBon.ancien), ou = k >= 0 ? k : p.numeros.length === 1 && max === 1 ? 0 : p.numeros.length, neufNum = { numero: numeroWa, id, depuis: maintenant };
      if (ou < max) { p.numeros[ou] = neufNum; change = true; }
    }
    const i = p.numeros.findIndex(x => x.numero === numeroWa), x = p.numeros[i];
    if (x && i < max) {
      if (x.id && x.id !== id && p.ids.some(y => y.id === x.id) && !(gestes.numeroIci && libre)) etatNumero = 'ailleurs';
      else { etatNumero = 'ok'; if (x.id !== id) { x.id = id; compter(); } }
    } else if (p.numeros.length < max && (!p.numeros.length || gestes.ajouterNumero)) { p.numeros.push({ numero: numeroWa, id, depuis: maintenant }); etatNumero = 'ok'; change = true; }
    else if (p.numeros.length < max) etatNumero = 'a-ajouter';
    else etatNumero = 'refuse';
  }
  const nom = i => p.ids.find(x => x.id === i)?.marque || '';
  return { p, change, reponse: { place, max, navigateurs: p.ids.map(x => ({ id: x.id, marque: x.marque, depuis: x.depuis, ici: x.id === id })),
    ...(etatNumero ? { etatNumero } : {}), ...(place === 'ok' ? { numeros: p.numeros.map(x => ({ numero: x.numero, marque: nom(x.id), ici: x.id === id })) } : {}), // sans place, les numéros ne sont pas montrés
  } };
}
// Code tapé par le client : 'ok', 'faux', 'expire' (passé, déjà utilisé ou trop d'erreurs) ou 'autre-numero'. Il n'est effacé qu'une fois le numéro noté.
async function lireCodeNumero(env, n, tape, numeroWa, maintenant) {
  const c = await env.LICENCES.get('codenum:' + n, 'json');
  if (!c || c.fin <= maintenant || c.essais >= ESSAIS_CODE) return { etat: 'expire' };
  if (!egal(c.h, await empreinteCode(n, codePropre(tape)))) {
    await siPossible(() => env.LICENCES.put('codenum:' + n, JSON.stringify({ ...c, essais: c.essais + 1 }), { expiration: Math.max(Math.floor(c.fin / 1000), Math.floor(Date.now() / 1000) + 61), metadata: { w: c.w, fin: c.fin } }));
    return { etat: 'faux' };
  }
  return c.w === numeroWa ? { etat: 'ok', ancien: c.ancien } : { etat: 'autre-numero' };
}
// Programme d'avant la 1.18.10 (sans « inst ») : aucune limite, réponse d'avant.
async function traiterPlaces(env, corps, licence, fiche, maintenant) {
  const inst = String(corps?.inst || ''); if (!FORMAT_INST.test(inst)) return {};
  const { max, strict } = droitsDe(licence, fiche), id = enB64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('zti-inst|' + inst))).slice(0, 12);
  try {
    const numeroWa = lireNumeroWa(corps.numeroWa), code = codePropre(corps.codeNumero) && numeroWa ? await lireCodeNumero(env, licence.n, corps.codeNumero, numeroWa, maintenant) : null;
    const d = deciderPlaces({ avant: await env.LICENCES.get('places:' + licence.n, 'json'), id, marque: MARQUES.includes(corps.marque) ? corps.marque : 'autre', numeroWa, max, maintenant,
      gestes: { ...(corps.prendre !== undefined ? { prendre: String(corps.prendre) } : {}), ajouterNumero: corps.ajouterNumero === true, numeroIci: corps.numeroIci === true, ...(code?.etat === 'ok' ? { codeBon: code } : {}) } });
    const note = !d.change || await siPossible(async () => { await garderPlaces(env, licence.n, d.p, [licence.f, fiche?.jusqua]); return true; });
    if (code?.etat === 'ok' && d.reponse.etatNumero === 'ok' && note) await siPossible(() => env.LICENCES.delete('codenum:' + licence.n));
    return { inst, strict, arret7: false, ...d.reponse, ...(code ? { codeNumero: code.etat } : {}) }; // arret7 : arrêt après 7 jours sans vérification, pas encore allumé
  } catch (_) { return { inst, strict: false, arret7: false, place: 'ok', max }; } // mémoire illisible : un client en règle n'est jamais arrêté
}

// ---------------------------------------------------------------- administration (19/12/2026)
// POST /licence/admin, corps { jeton: "ZTIA1.<{ t:'admin', op, le, numero?, jusqua?, message?, revoquee? }>.<signature> }".
// Seul le détenteur de la clé privée (le générateur de licences de ZTi) peut signer : pas de mot de passe.
// Jeton valable 2 minutes (une demande captée ne peut pas être rejouée plus tard).
// op : liste | droits { max, limite } | place-retirer { id } | numero-retirer { whatsapp } | code-numero { whatsapp, ancien } | prolonger | message | revoquer | delier | livrer | oublier | message-essai (postes en essai : appareil, cle, message).
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' };
const jsonCors = (corps, statut = 200) => new Response(JSON.stringify(corps), {
  status: statut, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS }
});
const FRAICHEUR_ADMIN = 2 * 60e3;
const FORMAT_NUMERO = /^[A-Z0-9][A-Z0-9-]{2,59}$/;

export async function traiterAdmin(requete, env, options = {}) {
  const clePublique = options.clePublique || CLE_PUBLIQUE;
  const maintenant = options.maintenant ?? Date.now();
  if (requete.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (requete.method !== 'POST') return jsonCors({ erreur: 'méthode non permise' }, 405);
  if (!env.LICENCES) return jsonCors({ erreur: 'service pas encore configuré' }, 503);
  let corps;
  try { corps = await requete.json(); } catch (_) { return jsonCors({ erreur: 'demande illisible' }, 400); }
  const j = lireJeton(corps?.jeton, 'ZTIA1');
  if (!j || !(await verifier(clePublique, j.donnees, j.signature)) || j.contenu?.t !== 'admin') return jsonCors({ erreur: 'demande non signée par ZTi' }, 403);
  const c = j.contenu;
  if (!(Math.abs(maintenant - Number(c.le)) <= FRAICHEUR_ADMIN)) return jsonCors({ erreur: 'demande périmée (vérifiez l\'heure du PC)' }, 403);

  if (c.op === 'liste') {
    const numeros = new Set(), fiches = [], essais = [], messages = {}, places = {}, codes = {};
    let curseur;
    do {
      const page = await env.LICENCES.list({ cursor: curseur }); // une seule liste pour les licences et les essais
      // La liste de Cloudflare suit les effacements avec environ une minute de retard : une fiche vide est ignorée.
      for (const k of page.keys) {
        if (k.name.startsWith('essai:') && k.metadata) { const { preuve, autre, ...e } = k.metadata; essais.push({ appareil: k.name.slice(6), ...e, ...(autre ? { autreClient: autre.client } : {}), ...(preuve ? { prouve: true } : {}) }); }
        if (k.name.startsWith('message-essai:') && k.metadata?.message) messages[k.name.slice(14)] = k.metadata;
        if (k.name.startsWith('codenum:') && k.metadata?.fin > maintenant) codes[k.name.slice(8)] = k.metadata;
        if (k.name.startsWith('places:') && k.metadata) places[k.name.slice(7)] = k.metadata;
        const m = k.name.match(/^(?:licence|decision|liberation):(.+)$/); if (m) numeros.add(m[1]);
      }
      curseur = page.list_complete ? null : page.cursor;
    } while (curseur);
    for (const numero of numeros) { const { fiche } = await lireFiche(env, numero); if (fiche) { if (fiche.message && !messageVivant(fiche, maintenant)) { delete fiche.message; delete fiche.messageFin; } fiches.push({ numero, ...fiche, ...(places[numero] ? { places: places[numero] } : {}), ...(codes[numero] ? { codeNum: codes[numero] } : {}) }); } }
    let revoquees = [];
    try { revoquees = await revocationsDuFichier(await (options.lireEtat ? options.lireEtat() : ''), clePublique); } catch (_) {}
    return jsonCors({ fiches, essais: essais.filter(e => !fiches.some(f => f.appareil === e.appareil && !f.liberee && f.activeLe >= e.depuis)).map(e => messageVivant(messages[e.appareil], maintenant) ? { ...e, ...messages[e.appareil] } : e), messagesEssai: true, dureeMessage: true, navigateurs: true, codeNumero: true, revoqueesFichier: revoquees, le: maintenant });
  }
  // Postes en version d'essai : livrer la licence au poste (sans clé à recopier), ou oublier le poste.
  if (c.op === 'livrer' || c.op === 'oublier' || c.op === 'message-essai') {
    const appareil = String(c.appareil || '').trim().toUpperCase();
    if (!FORMAT_APPAREIL.test(appareil)) return jsonCors({ erreur: 'code de l\'appareil invalide' }, 400);
    if (c.op === 'oublier') { await Promise.all([oublierEssai(env, appareil), env.LICENCES.delete('poste:' + appareil)]); return jsonCors({ ok: true, oublie: appareil }); }
    if (c.op === 'message-essai') {
      const message = propre(c.message, 200), fin = finDuMessage(c, maintenant), m = { message, ...(fin ? { messageFin: fin } : {}) };
      if (!message) await env.LICENCES.delete('message-essai:' + appareil);
      else {
        if (!(await env.LICENCES.get('essai:' + appareil, 'json'))) return jsonCors({ erreur: 'ce poste n\'est pas connu du serveur en version d\'essai' }, 404);
        await env.LICENCES.put('message-essai:' + appareil, JSON.stringify(m), { expirationTtl: GARDE_ESSAI_S, metadata: m });
      }
      return jsonCors({ ok: true, message });
    }
    const l = lireJeton(c.cle, 'ZTIP1');
    if (!l || !(await licenceBonne(clePublique, l)) || l.contenu?.a !== appareil) return jsonCors({ erreur: 'cette clé n\'est pas faite pour ce poste' }, 400);
    const f = await env.LICENCES.get('essai:' + appareil, 'json');
    if (!f) return jsonCors({ erreur: 'ce poste n\'est pas connu du serveur en version d\'essai : envoyez la clé au client par WhatsApp' }, 404);
    // Programme réinstallé depuis : la clé n'arriverait jamais. ZTi confirme, et elle va à la dernière installation.
    if (f.autre?.preuve && f.autrePosteLe > f.vuLe) {
      if (!c.derniere) return jsonCors({ erreur: 'le programme a été réinstallé depuis : confirmez l\'envoi à la dernière installation', autreInstallation: true, client: f.autre.client || '' }, 409);
      f.preuve = f.autre.preuve; if (f.autre.client) f.client = f.autre.client;
      delete f.autre; delete f.autrePosteLe; f.vuLe = maintenant;
    }
    // La clé est rangée à part : une déclaration du poste au même moment ne peut pas l'écraser.
    await env.LICENCES.put('livraison:' + appareil, String(c.cle).replace(/\s+/g, ''), { expirationTtl: GARDE_ESSAI_S });
    await garderEssai(env, appareil, { ...f, livree: l.contenu.n });
    return jsonCors({ ok: true, livree: l.contenu.n });
  }

  const numero = String(c.numero || '').trim().toUpperCase();
  if (!FORMAT_NUMERO.test(numero)) return jsonCors({ erreur: 'numéro de licence invalide' }, 400);
  const fiche = (await lireFiche(env, numero)).fiche || {};
  const garder = async f => {
    const decision = Object.fromEntries(CHAMPS_DECISION.filter(k => f[k]).map(k => [k, f[k]]));
    await env.LICENCES.put('decision:' + numero, JSON.stringify(decision)); // même vide : elle remplace les anciens champs
    return jsonCors({ ok: true, fiche: { numero, ...f } });
  };
  const lirePlaces = async () => placesPropres(await env.LICENCES.get('places:' + numero, 'json'));
  const rangerPlaces = async p => { await garderPlaces(env, numero, p, [fiche.fin, fiche.jusqua]); const { retires, gestes, ...places } = p; return jsonCors({ ok: true, places }); };
  switch (c.op) {
    case 'droits': { // 1, 2 ou 3 : le même nombre pour les navigateurs et les numéros
      if (!de1a3(c.max)) return jsonCors({ erreur: 'choisissez 1, 2 ou 3' }, 400);
      const p = await lirePlaces(); // une place de plus : un navigateur retiré avant peut revenir seul
      if (p.retires.length && de1a3(c.max) > droitsDe(null, fiche).max) { p.retires = []; await rangerPlaces(p); }
      return garder({ ...fiche, navMax: de1a3(c.max), ...(typeof c.limite === 'boolean' ? { limite: c.limite ? 'oui' : 'non' } : {}) });
    }
    case 'place-retirer': {
      const p = await lirePlaces(); if (!p.ids.some(x => x.id === c.id)) return jsonCors({ erreur: 'ce navigateur n\'est plus sur la licence' }, 404);
      oterNavigateur(p, c.id); return rangerPlaces(p);
    }
    case 'numero-retirer': {
      const p = await lirePlaces(), w = lireNumeroWa(c.whatsapp); if (!p.numeros.some(x => x.numero === w)) return jsonCors({ erreur: 'ce numéro n\'est plus sur la licence' }, 404);
      p.numeros = p.numeros.filter(x => x.numero !== w); return rangerPlaces(p);
    }
    case 'code-numero': { // le code n'est donné qu'une fois, à ZTi ; le serveur n'en garde que l'empreinte. Un nouveau code remplace l'ancien.
      const p = await lirePlaces(), w = lireNumeroWa(c.whatsapp), ancien = lireNumeroWa(c.ancien), fin = maintenant + CODE_NUM_S * 1000;
      if (!w) return jsonCors({ erreur: 'numéro WhatsApp invalide' }, 400);
      if (p.numeros.some(x => x.numero === w)) return jsonCors({ erreur: 'ce numéro est déjà sur la licence' }, 409);
      if (!p.numeros.some(x => x.numero === ancien)) return jsonCors({ erreur: 'le numéro à remplacer n\'est plus sur la licence' }, 404);
      const code = Array.from(crypto.getRandomValues(new Uint8Array(8)), o => LETTRES[o % 32]).join('');
      await env.LICENCES.put('codenum:' + numero, JSON.stringify({ h: await empreinteCode(numero, code), w, ancien, fin, essais: 0 }), { expirationTtl: CODE_NUM_S, metadata: { w, fin } });
      return jsonCors({ ok: true, code: code.slice(0, 4) + '-' + code.slice(4), fin });
    }
    case 'prolonger': {
      if (c.jusqua === null || c.jusqua === '') { const f = { ...fiche }; delete f.jusqua; return garder(f); }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(c.jusqua))) return jsonCors({ erreur: 'date invalide (AAAA-MM-JJ)' }, 400);
      const p = await env.LICENCES.get('places:' + numero, 'json');
      if (p) await siPossible(() => garderPlaces(env, numero, placesPropres(p), [fiche.fin, c.jusqua])); // sinon la liste s'effacerait 120 jours après l'ancienne date
      return garder({ ...fiche, jusqua: c.jusqua });
    }
    case 'message': {
      const m = String(c.message || '').slice(0, 200);
      const f = { ...fiche, message: m, messageFin: finDuMessage(c, maintenant) }; if (!f.messageFin || !m) delete f.messageFin; if (!m) delete f.message;
      return garder(f);
    }
    case 'revoquer': {
      const f = { ...fiche, revoquee: !!c.revoquee }; if (!c.revoquee) delete f.revoquee;
      return garder(f);
    }
    case 'delier': // efface la fiche : la licence peut être réactivée (libération annulée, poste oublié)
      await Promise.all(['licence:', 'decision:', 'liberation:', 'places:', 'codenum:'].map(p => env.LICENCES.delete(p + numero)));
      if (fiche.appareil && (await env.LICENCES.get('poste:' + fiche.appareil, 'json'))?.n === numero) await env.LICENCES.delete('poste:' + fiche.appareil);
      return jsonCors({ ok: true, efface: numero });
    default:
      return jsonCors({ erreur: 'opération inconnue' }, 400);
  }
}

// Traitement complet d'une demande. env : { CLE_PRIVEE_LICENCE (secret), LICENCES (KV) } ;
// options : { clePublique, lireEtat: () => texte du fichier d'état, maintenant }.
// ---------------------------------------------------------------- vérification de l'e-mail du client (21/12/2026)
// POST courriel-code     { courriel, appareil, version }       -> un code de 6 chiffres part par e-mail (Brevo) ; réponse { jeton }
// POST courriel-verifier { courriel, appareil, code, jeton }   -> réponse SIGNÉE { reponse, signature }, comme /verifier :
//      contenu { courriel, appareil, statut: verifie | faux | expire | trop, le }.
// Le jeton ne contient ni l'adresse ni le code : { x: fin de validité, n: numéro tiré au hasard } et un HMAC de
// « courriel|appareil|code|x|n » avec une clé tirée du secret CLE_PRIVEE_LICENCE (rien à ajouter dans Cloudflare
// pour cela). La mémoire KV ne garde que deux compteurs sans adresse : envois par appareil (1 h), essais par jeton (15 min).
// Réglages Cloudflare du projet : secret BREVO_API_KEY, variable COURRIEL_EXPEDITEUR (adresse vérifiée chez Brevo),
// variable COURRIEL_NOM (facultative, « Zèl Tum Initiative (ZTi) » par défaut).
export const ACTIONS_COURRIEL = ['courriel-code', 'courriel-verifier'];
export const DUREE_CODE = 15 * 60e3;
export const ENVOIS_PAR_HEURE = 3;
export const ESSAIS_PAR_JETON = 5;
const ORIGINE_EXTENSION = 'chrome-extension://pdmminhibfgglbppnlcbknocmahdflfi';
const FORMAT_COURRIEL = /^[^\s@<>"'(),;:]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,24}$/i;
// 28/12/2026 (audit, point 13) : le code de l'appareil est donné par l'appelant, il ne suffit donc pas à limiter. On compte aussi
// par adresse Internet, par adresse e-mail (empreinte, jamais l'adresse) et pour toute la journée, et on compte AVANT d'envoyer.
// La mémoire de Cloudflare n'est pas instantanée : des demandes simultanées peuvent dépasser un peu, la limite du jour reste le garde-fou.
export const COURRIELS_PAR_ADRESSE_INTERNET = 10; // par heure
export const CODES_PAR_JOUR = 100, DEMANDES_PAR_JOUR = 50; // pour tous les postes ; les codes n'épuisent pas les demandes de licence
// Ajoute 1 au compteur ; renvoie 0 si c'est permis, sinon les minutes d'attente. Compteur impossible à écrire = refusé.
async function compterEnvoi(env, cle, max, duree, maintenant) {
  const v = await env.LICENCES.get(cle, 'json'), actif = v && maintenant - v.debut < duree;
  const attente = () => Math.max(1, Math.ceil(((actif ? v.debut : maintenant) + duree - maintenant) / 60e3));
  if (actif && v.n >= max) return attente();
  try { await env.LICENCES.put(cle, JSON.stringify(actif ? { debut: v.debut, n: v.n + 1 } : { debut: maintenant, n: 1 }), { expirationTtl: Math.ceil(duree / 1000) + 100 }); }
  catch (_) { return 5; }
  return 0;
}
const minutes = n => `${n} minute${n > 1 ? 's' : ''}`;
export const courrielValide = c => typeof c === 'string' && c.length <= 254 && FORMAT_COURRIEL.test(c);

const enTetesCourriel = requete => {
  const o = requete.headers.get('origin');
  return o === ORIGINE_EXTENSION ? { 'access-control-allow-origin': o, 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400', vary: 'origin' } : {};
};
const jsonC = (requete, corps, statut = 200) => new Response(JSON.stringify(corps), {
  status: statut, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...enTetesCourriel(requete) }
});

async function cleHmac(secret) {
  const j = typeof secret === 'string' ? JSON.parse(secret) : secret;
  const brut = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('zti-courriel-code|' + j.d));
  return crypto.subtle.importKey('raw', brut, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}
const hmac = async (cle, texte) => enB64u(await crypto.subtle.sign('HMAC', cle, new TextEncoder().encode(texte)));
const egal = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const tirerCode = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1e6).padStart(6, '0');
const tirerNumero = () => enB64u(crypto.getRandomValues(new Uint8Array(12)));

export function messageCode(code) {
  const texte = ['Bonjour,', '', `Voici votre code de vérification pour ZTi Prospection : ${code}`, '',
    'Il est valable 15 minutes. Saisissez-le dans le programme pour confirmer votre adresse e-mail.', '',
    'Si vous n\'avez pas demandé ce code, ignorez simplement ce message.', '', 'L\'équipe ZTi', 'Zèl Tum Initiative, Yaoundé'].join('\n');
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#141833;max-width:520px;margin:auto;padding:24px">
  <p style="margin:0 0 16px">Bonjour,</p><p style="margin:0 0 12px">Voici votre code de vérification pour <b>ZTi Prospection</b> :</p>
  <p style="font-size:32px;letter-spacing:8px;font-weight:bold;color:#02008A;background:#F4F6FA;border-radius:12px;padding:16px;text-align:center;margin:0 0 16px">${code}</p>
  <p style="margin:0 0 12px">Il est valable <b>15 minutes</b>. Saisissez-le dans le programme pour confirmer votre adresse e-mail.</p>
  <p style="margin:0 0 20px;color:#4A5568">Si vous n'avez pas demandé ce code, ignorez simplement ce message.</p>
  <p style="margin:0">L'équipe ZTi<br><span style="color:#8993B8">Zèl Tum Initiative, Yaoundé</span></p></div>`;
  return { sujet: 'ZTi Prospection : votre code de vérification', texte, html };
}

async function envoyerParBrevo(env, courriel, m) {
  const r = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST', headers: { 'api-key': env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ sender: { email: env.COURRIEL_EXPEDITEUR, name: env.COURRIEL_NOM || 'Zèl Tum Initiative (ZTi)' }, to: [{ email: courriel }],
      subject: m.sujet, textContent: m.texte, htmlContent: m.html, tags: ['zti-prospection-code'] })
  });
  return r.ok;
}

export async function traiterCourriel(requete, env, action, options = {}) {
  const maintenant = options.maintenant ?? Date.now();
  if (requete.method === 'OPTIONS') return new Response(null, { status: 204, headers: enTetesCourriel(requete) });
  if (requete.method !== 'POST') return jsonC(requete, { erreur: 'méthode non permise' }, 405);
  if (!secretServeur(env) || !env.LICENCES) return jsonC(requete, { erreur: 'Service pas encore configuré.' }, 503);
  let corps;
  try { corps = await requete.json(); } catch (_) { return jsonC(requete, { erreur: 'Demande illisible.' }, 400); }
  const courriel = String(corps?.courriel || '').trim().toLowerCase();
  const appareil = String(corps?.appareil || '').trim().toUpperCase();
  if (!FORMAT_APPAREIL.test(appareil)) return jsonC(requete, { erreur: 'Code de l\'appareil invalide.' }, 400);
  if (!courrielValide(courriel)) return jsonC(requete, { erreur: 'Adresse e-mail invalide : vérifiez-la (exemple : nom@domaine.cm).' }, 400);
  let cle;
  try { cle = await cleHmac(secretServeur(env)); } catch (_) { return jsonC(requete, { erreur: 'Service mal configuré.' }, 503); }

  if (action === 'courriel-code') {
    const envoyer = options.envoyerCourriel || ((c, m) => envoyerParBrevo(env, c, m));
    if (!options.envoyerCourriel && !(env.BREVO_API_KEY && env.COURRIEL_EXPEDITEUR)) return jsonC(requete, { erreur: 'L\'envoi des e-mails n\'est pas encore configuré chez ZTi.' }, 503);
    if (!(await (options.limiteur || limiteurCache)(requete, 'courriel', COURRIELS_PAR_ADRESSE_INTERNET))) return jsonC(requete, { erreur: 'Trop de codes demandés depuis cette connexion : réessayez dans une heure.' }, 429);
    let min = await compterEnvoi(env, 'courriel-envois:' + appareil, ENVOIS_PAR_HEURE, 3600e3, maintenant);
    if (min) return jsonC(requete, { erreur: `Trop de codes demandés pour ce poste : réessayez dans ${minutes(min)}.` }, 429);
    min = await compterEnvoi(env, 'courriel-adresse:' + (await hmac(cle, 'adresse|' + courriel)).slice(0, 32), ENVOIS_PAR_HEURE, 3600e3, maintenant);
    if (min) return jsonC(requete, { erreur: `Trop de codes demandés pour cette adresse : réessayez dans ${minutes(min)}.` }, 429);
    if (await compterEnvoi(env, 'courriel-jour', CODES_PAR_JOUR, UN_JOUR, maintenant)) return jsonC(requete, { erreur: 'Trop de codes demandés aujourd\'hui : réessayez demain.' }, 429);
    const code = tirerCode(), x = maintenant + DUREE_CODE, n = tirerNumero();
    let parti = false;
    try { parti = await envoyer(courriel, messageCode(code)); } catch (_) { parti = false; }
    if (!parti) return jsonC(requete, { erreur: 'Le code n\'a pas pu partir par e-mail : vérifiez l\'adresse ou réessayez plus tard.' }, 502);
    const corpsJeton = texteB64u(JSON.stringify({ x, n }));
    return jsonC(requete, { jeton: `ZTIC1.${corpsJeton}.${await hmac(cle, [courriel, appareil, code, x, n].join('|'))}` });
  }

  // courriel-verifier : la réponse est toujours signée (le statut dit le résultat)
  const signer = async statut => {
    const reponse = texteB64u(JSON.stringify({ courriel, appareil, statut, le: maintenant }));
    let clePrivee;
    try { clePrivee = await clePriveeDepuis(secretServeur(env)); } catch (_) { return jsonC(requete, { erreur: 'Service mal configuré.' }, 503); }
    const signature = enB64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, clePrivee, new TextEncoder().encode(reponse)));
    return jsonC(requete, { reponse, signature });
  };
  const morceaux = String(corps?.jeton || '').split('.');
  let info = null;
  try { if (morceaux.length === 3 && morceaux[0] === 'ZTIC1') info = JSON.parse(new TextDecoder().decode(deB64u(morceaux[1]))); } catch (_) {}
  if (!info || typeof info.x !== 'number' || typeof info.n !== 'string' || !/^[A-Za-z0-9_-]{8,40}$/.test(info.n)) return signer('faux');
  if (maintenant > info.x) return signer('expire');
  const cleEssais = 'courriel-essais:' + info.n;
  const essais = Number(await env.LICENCES.get(cleEssais)) || 0;
  if (essais >= ESSAIS_PAR_JETON) return signer('trop');
  const code = String(corps?.code || '').replace(/\s/g, '');
  const bon = /^\d{6}$/.test(code) && egal(await hmac(cle, [courriel, appareil, code, info.x, info.n].join('|')), morceaux[2]);
  const ttl = Math.max(60, Math.ceil((info.x - maintenant) / 1000) + 60);
  if (bon) { await env.LICENCES.put(cleEssais, String(ESSAIS_PAR_JETON), { expirationTtl: ttl }); return signer('verifie'); } // code à usage unique
  await env.LICENCES.put(cleEssais, String(essais + 1), { expirationTtl: ttl });
  return signer(essais + 1 >= ESSAIS_PAR_JETON ? 'trop' : 'faux');
}

// Demande de licence envoyée par l'extension (bouton « Commander une licence ») : POST /licence/demande-licence
// { appareil, version, duree, texte } -> e-mail à la boîte de ZTi (COURRIEL_EQUIPE, sinon COURRIEL_EXPEDITEUR).
// Rien n'est gardé, sauf un compteur sans adresse : au plus DEMANDES_PAR_HEURE demandes par appareil et par heure.
export const DUREES_DEMANDE = { '1a': '12 mois', '2a': '24 mois', '5a': '5 ans', // durées payantes, seules proposées au client
  '1m': '1 mois', '3m': '3 mois', '6m': '6 mois', 'illimitee': '5 ans' }; // gardées pour les versions 1.4.82 et 1.4.83 (l'illimitée est devenue 5 ans)
export const DEMANDES_PAR_HEURE = 3;
export const TEXTE_DEMANDE_MAX = 2000;
const echapper = t => t.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function messageDemande(appareil, duree, texte) {
  const enClair = DUREES_DEMANDE[duree];
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#141833;max-width:600px;padding:16px">
  <p style="margin:0 0 12px;font-weight:bold;color:#02008A">Demande de licence ZTi Prospection (${echapper(enClair)})</p>
  <pre style="white-space:pre-wrap;font-family:inherit;font-size:14px;background:#F4F6FA;border-radius:10px;padding:14px;margin:0">${echapper(texte)}</pre></div>`;
  return { sujet: `ZTi Prospection : demande de licence (${enClair}) - ${appareil}`, texte, html };
}
// Adresse de réponse : la première adresse du texte, seulement si elle est bien formée.
export function adresseReponse(texte) {
  const m = texte.match(/[^\s@<>"'(),;:]{1,64}@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}/);
  const c = m ? m[0].toLowerCase() : '';
  return courrielValide(c) ? c : '';
}

export async function traiterDemande(requete, env, options = {}) {
  const maintenant = options.maintenant ?? Date.now();
  if (requete.method === 'OPTIONS') return new Response(null, { status: 204, headers: enTetesCourriel(requete) });
  if (requete.method !== 'POST') return jsonC(requete, { erreur: 'méthode non permise' }, 405);
  if (!env.LICENCES) return jsonC(requete, { erreur: 'Service pas encore configuré.' }, 503);
  let corps;
  try { corps = await requete.json(); } catch (_) { return jsonC(requete, { erreur: 'Demande illisible.' }, 400); }
  const appareil = String(corps?.appareil || '').trim().toUpperCase();
  const duree = String(corps?.duree || '');
  const texte = typeof corps?.texte === 'string' ? corps.texte.replace(/\r\n?/g, '\n').trim() : '';
  if (!FORMAT_APPAREIL.test(appareil)) return jsonC(requete, { erreur: 'Code de l\'appareil invalide.' }, 400);
  if (!Object.hasOwn(DUREES_DEMANDE, duree)) return jsonC(requete, { erreur: 'Durée de licence invalide.' }, 400);
  if (!texte) return jsonC(requete, { erreur: 'Le message de la demande est vide.' }, 400);
  if (texte.length > TEXTE_DEMANDE_MAX) return jsonC(requete, { erreur: `Le message de la demande est trop long (${TEXTE_DEMANDE_MAX} caractères au plus).` }, 400);
  const boite = env.COURRIEL_EQUIPE || env.COURRIEL_EXPEDITEUR;
  if (!options.envoyerCourriel && !(env.BREVO_API_KEY && env.COURRIEL_EXPEDITEUR && boite)) return jsonC(requete, { erreur: 'L\'envoi des e-mails n\'est pas encore configuré chez ZTi.' }, 503);
  if (!(await (options.limiteur || limiteurCache)(requete, 'demande', COURRIELS_PAR_ADRESSE_INTERNET))) return jsonC(requete, { erreur: 'Trop de demandes envoyées depuis cette connexion : réessayez dans une heure.' }, 429);
  const min = await compterEnvoi(env, 'demandes:' + appareil, DEMANDES_PAR_HEURE, 3600e3, maintenant);
  if (min) return jsonC(requete, { erreur: `Trop de demandes envoyées depuis ce poste : réessayez dans ${minutes(min)}.` }, 429);
  if (await compterEnvoi(env, 'demandes-jour', DEMANDES_PAR_JOUR, UN_JOUR, maintenant)) return jsonC(requete, { erreur: 'Trop de demandes aujourd\'hui : écrivez à ZTi par WhatsApp.' }, 429);
  const m = messageDemande(appareil, duree, texte);
  const repondreA = adresseReponse(texte);
  const envoyer = options.envoyerCourriel || (async (c, mm, r) => {
    const rep = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST', headers: { 'api-key': env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ sender: { email: env.COURRIEL_EXPEDITEUR, name: env.COURRIEL_NOM || 'Zèl Tum Initiative (ZTi)' }, to: [{ email: c }],
        ...(r ? { replyTo: { email: r } } : {}), subject: mm.sujet, textContent: mm.texte, htmlContent: mm.html, tags: ['zti-prospection-demande'] })
    });
    return rep.ok;
  });
  let parti = false;
  try { parti = await envoyer(boite, m, repondreA); } catch (_) { parti = false; }
  if (!parti) return jsonC(requete, { erreur: 'La demande n\'a pas pu partir par e-mail : réessayez plus tard.' }, 502);
  return jsonC(requete, { ok: true });
}

// ---------------------------------------------------------------- postes en version d'essai (23/12/2026)
// POST /licence/essai { appareil, version, depuis, client?, whatsapp?, courriel? } : le poste en essai se déclare
// (au démarrage, puis une fois par jour). Réponse SIGNÉE { reponse, signature }, contenu
// { appareil, statut: 'essai', depuis, le, cle?, message? }, ou { appareil, statut: 'licence', le } si ce PC a déjà une licence en cours ; cle = licence livrée par ZTi, à valider comme une clé saisie.
// Mémoire « essai:<appareil> » : { depuis, vuLe, version, client?, whatsapp?, courriel?, livree? } ; « livraison:<appareil> » : la clé
// livrée. Effacées à l'activation d'une licence sur ce poste, ou après 120 jours sans nouvelles. La fiche est aussi
// dans les métadonnées, pour lister sans relire chaque fiche.
export const GARDE_ESSAI_S = 120 * 24 * 3600;
export const NOUVEAUX_ESSAIS_PAR_HEURE = 20; // par adresse Internet
const propre = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

async function garderEssai(env, appareil, f) {
  await env.LICENCES.put('essai:' + appareil, JSON.stringify(f), { expirationTtl: GARDE_ESSAI_S, metadata: f });
}
// « message-essai:<appareil> » (29/12/2026) : message de ZTi pour un poste en essai, rangé à part pour qu'une déclaration au même moment ne l'écrase pas.
const oublierEssai = (env, appareil) => Promise.all(['essai:', 'livraison:', 'message-essai:'].map(p => env.LICENCES.delete(p + appareil)));
// Compteur par adresse Internet dans le cache de Cloudflare : l'adresse n'est pas gardée dans la mémoire.
async function limiteurCache(requete, nom = 'essai', max = NOUVEAUX_ESSAIS_PAR_HEURE) {
  try {
    const cle = new Request('https://zti-sarl.pages.dev/licence/limite-' + nom + '/' + encodeURIComponent(requete.headers.get('cf-connecting-ip') || 'inconnue'));
    const r = await caches.default.match(cle), n = r ? Number(await r.text()) || 0 : 0;
    if (n >= max) return false;
    await caches.default.put(cle, new Response(String(n + 1), { headers: { 'cache-control': 'max-age=3600' } }));
  } catch (_) {}
  return true;
}

// « poste:<appareil> » (29/12/2026) : { n, f, depuis } = dernière licence active de ce PC et début de son premier essai.
// Un PC qui a une licence en cours ne reçoit plus d'essai ; licence finie : son ancien essai compte toujours, il n'en a pas un nouveau.
async function noterPoste(env, appareil, licence, maintenant) {
  const p = await env.LICENCES.get('poste:' + appareil, 'json');
  if (p?.n === licence.n && p.f === licence.f) return;
  const essai = await env.LICENCES.get('essai:' + appareil, 'json');
  const depuis = Math.min(...[p?.depuis, essai?.depuis, maintenant].filter(x => x > 0));
  await env.LICENCES.put('poste:' + appareil, JSON.stringify({ n: licence.n, f: licence.f, depuis }));
}
async function licenceEnCours(env, appareil, poste, options, maintenant) {
  if (!poste?.n) return false;
  const { fiche } = await lireFiche(env, poste.n);
  if (!fiche || fiche.revoquee || fiche.liberee || fiche.appareil !== appareil) return false;
  const fin = [poste.f, fiche.jusqua].filter(Boolean).sort().at(-1) || '';
  if (!(Date.parse(fin + 'T23:59:59Z') + 12 * 3600e3 >= maintenant)) return false;
  let revoquees = [];
  try { revoquees = await revocationsDuFichier(await (options.lireEtat ? options.lireEtat() : ''), options.clePublique || CLE_PUBLIQUE); } catch (_) {}
  return !revoquees.includes(poste.n);
}

export async function traiterEssai(requete, env, options = {}) {
  const maintenant = options.maintenant ?? Date.now();
  if (requete.method === 'OPTIONS') return new Response(null, { status: 204, headers: enTetesCourriel(requete) });
  if (requete.method !== 'POST') return jsonC(requete, { erreur: 'méthode non permise' }, 405);
  if (!secretServeur(env) || !env.LICENCES) return jsonC(requete, { erreur: 'Service pas encore configuré.' }, 503);
  let corps;
  try { corps = await requete.json(); } catch (_) { return jsonC(requete, { erreur: 'Demande illisible.' }, 400); }
  const appareil = String(corps?.appareil || '').trim().toUpperCase();
  if (!FORMAT_APPAREIL.test(appareil)) return jsonC(requete, { erreur: 'Code de l\'appareil invalide.' }, 400);
  const fiche = await env.LICENCES.get('essai:' + appareil, 'json');
  if (!fiche && !(await (options.limiteur || limiteurCache)(requete))) return jsonC(requete, { erreur: 'Trop de postes déclarés : réessayez plus tard.' }, 429);
  // 28/12/2026 (audit, point 14) : preuve du poste. Son premier passage donne un secret tiré au hasard ; on n'en garde que l'empreinte.
  // Ensuite, sans ce secret, rien n'est réécrit et la licence livrée n'est pas donnée : connaître le code d'un appareil ne suffit plus.
  // Programme réinstallé (secret perdu) : ZTi voit « autrePosteLe » et envoie la clé par WhatsApp, ou oublie le poste.
  const secret = typeof corps?.preuve === 'string' && /^[A-Za-z0-9_-]{20,100}$/.test(corps.preuve) ? corps.preuve : '';
  const preuve = secret ? enB64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('zti-essai|' + appareil + '|' + secret))) : '';
  const etranger = !!fiche?.preuve && !egal(fiche.preuve, preuve);
  const poste = await siPossible(() => env.LICENCES.get('poste:' + appareil, 'json'));
  const enCours = !!(await siPossible(() => licenceEnCours(env, appareil, poste, options, maintenant)));
  const annonce = Number(corps?.depuis);
  const debut = annonce > maintenant - 400 * UN_JOUR && annonce <= maintenant ? Math.floor(annonce) : maintenant;
  const courriel = propre(corps?.courriel, 120).toLowerCase(), whatsapp = String(corps?.whatsapp ?? '').replace(/\D/g, '').slice(0, 15);
  const infos = { version: propre(corps?.version, 20), client: propre(corps?.client, 80), whatsapp: whatsapp.length >= 8 ? whatsapp : '', courriel: courrielValide(courriel) ? courriel : '' };
  for (const k of Object.keys(infos)) if (!infos[k]) delete infos[k]; // un champ absent ne vide pas ce qui est connu
  if (preuve) infos.preuve = preuve;
  const depuis = etranger ? fiche.depuis : Math.min(fiche?.depuis || debut, debut, (!enCours && poste?.depuis) || debut); // réinstaller ne rajeunit pas l'essai
  if (enCours) infos.licenceEnCours = poste.n; // la Gestion voit « réinstallé, attend sa licence »
  const change = !!fiche && (Object.keys(infos).some(k => infos[k] !== fiche[k]) || depuis !== fiche.depuis);
  // Peu d'écritures : une par demi-journée ; un changement compte tout de suite si le client était inconnu, sinon après 1 h.
  // Licence livrée : rien n'est réécrit, car le poste l'active aussitôt et l'effacement qui suit pourrait se perdre.
  const cle = fiche && !etranger ? await env.LICENCES.get('livraison:' + appareil) : null;
  if (etranger) { // la dernière installation est notée à part ; elle ne reçoit une clé que si ZTi la choisit (livrer, derniere: true)
    const vu = maintenant - (fiche.autrePosteLe || 0), nouvelle = preuve && fiche.autre?.preuve !== preuve;
    if (vu >= UN_JOUR || (nouvelle && vu >= 60e3)) await siPossible(() => garderEssai(env, appareil, { ...fiche, autrePosteLe: maintenant, ...(preuve ? { autre: { preuve, client: infos.client || '' } } : {}) }));
  }
  else if (!cle && (!fiche || maintenant - fiche.vuLe >= PASSAGE_MS || (change && ((infos.client && !fiche.client) || (infos.preuve && !fiche.preuve) || maintenant - fiche.vuLe >= 3600e3))))
    await siPossible(() => garderEssai(env, appareil, { ...(fiche || {}), ...infos, depuis, vuLe: maintenant }));
  const message = fiche && !etranger && !cle && !enCours ? messageVivant(await siPossible(() => env.LICENCES.get('message-essai:' + appareil, 'json')), maintenant) : null;
  const reponse = texteB64u(JSON.stringify(enCours && !cle ? { appareil, statut: 'licence', le: maintenant }
    : { appareil, statut: 'essai', depuis, le: maintenant, ...(cle ? { cle } : {}), ...(message ? { message } : {}) }));
  let clePrivee;
  try { clePrivee = await clePriveeDepuis(secretServeur(env)); } catch (_) { return jsonC(requete, { erreur: 'Service mal configuré.' }, 503); }
  const signature = enB64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, clePrivee, new TextEncoder().encode(reponse)));
  return jsonC(requete, { reponse, signature });
}

export async function traiter(requete, env, action, options = {}) {
  const clePublique = options.clePublique || CLE_PUBLIQUE;
  const maintenant = options.maintenant ?? Date.now();
  if (action === 'admin') return traiterAdmin(requete, env, options);
  if (ACTIONS_COURRIEL.includes(action)) return traiterCourriel(requete, env, action, options);
  if (action === 'demande-licence') return traiterDemande(requete, env, options);
  if (action === 'essai') return traiterEssai(requete, env, options);
  if (requete.method === 'GET' && action === 'sante') {
    // État du service, sans rien révéler : le secret, la mémoire et l'envoi des e-mails sont-ils branchés ?
    return json({ service: 'licences ZTi Prospection', secret: !!secretServeur(env), moteur: VERSION_MOTEUR, cleAttendue: secretAttendu(env), clesSeparees: CLE_PUBLIQUE.x !== CLE_REPONSES.x, memoire: !!env.LICENCES, courriel: !!(env.BREVO_API_KEY && env.COURRIEL_EXPEDITEUR), le: maintenant });
  }
  if (!ACTIONS.includes(action)) return json({ erreur: 'action inconnue' }, 404);
  if (requete.method !== 'POST') return json({ erreur: 'méthode non permise' }, 405);
  if (!secretServeur(env) || !env.LICENCES) return json({ erreur: 'service pas encore configuré' }, 503);

  let corps;
  try { corps = await requete.json(); } catch (_) { return json({ erreur: 'demande illisible' }, 400); }
  const appareil = String(corps?.appareil || '').trim().toUpperCase();
  const version = String(corps?.version || '').slice(0, 20);
  if (!FORMAT_APPAREIL.test(appareil)) return json({ erreur: 'code de l\'appareil invalide' }, 400);

  const j = lireJeton(corps?.cle, 'ZTIP1');
  const valide = !!j && typeof j.contenu?.n === 'string' && (await licenceBonne(clePublique, j));
  let decision;
  // Clé fausse : « inconnue ». Le numéro renvoyé est celui annoncé, pour que l'extension lise la réponse.
  const numero = valide ? j.contenu.n : String(corps?.numero || j?.contenu?.n || '').slice(0, 60);
  if (!valide) decision = { statut: 'inconnue', message: 'Clé de licence inconnue de ZTi.', ecrire: null };
  else {
    const cleMemoire = 'licence:' + numero;
    const { passage, decision: dite, fiche } = await lireFiche(env, numero);
    let revoquees = [];
    try { revoquees = await revocationsDuFichier(await (options.lireEtat ? options.lireEtat() : ''), clePublique); } catch (_) {}
    decision = decider({ action, licence: j.contenu, appareil, fiche, revoquees, maintenant, version });
    if (decision.ecrire) {
      const noter = () => env.LICENCES.put(cleMemoire, JSON.stringify(passageSeul(decision.ecrire, passage, dite)));
      if (action === 'liberer') await env.LICENCES.put('liberation:' + numero, JSON.stringify({ libereeLe: maintenant })); // doit être notée pour être annoncée
      await siPossible(noter);
    }
    if (decision.statut === 'active') await siPossible(() => noterPoste(env, appareil, j.contenu, maintenant)); // avant l'oubli de l'essai : son début est gardé
    if (decision.statut === 'active') decision.places = await traiterPlaces(env, corps, j.contenu, fiche, maintenant);
    if (action === 'activer' && decision.statut === 'active') await siPossible(() => oublierEssai(env, appareil)); // le poste n'est plus en essai
  }

  const reponse = texteB64u(JSON.stringify({
    numero, appareil, statut: decision.statut, le: maintenant,
    ...(decision.jusqua ? { jusqua: decision.jusqua } : {}), message: decision.message || '',
    ...(decision.places || {})
  }));
  let clePrivee;
  try { clePrivee = await clePriveeDepuis(secretServeur(env)); } catch (_) { return json({ erreur: 'secret mal rempli' }, 503); }
  const signature = enB64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, clePrivee, new TextEncoder().encode(reponse)));
  return json({ reponse, signature });
}
