// Service de licences de l'extension « ZTi Prospection » (19/12/2026).
// Appelé par l'extension : POST /licence/activer, /licence/verifier (une fois par jour), /licence/liberer,
// corps { cle, appareil, version, numero }. Réponse { reponse, signature } : « reponse » = JSON en base64url signé
// ECDSA P-256 / SHA-256 avec la clé privée des licences (secret Cloudflare CLE_PRIVEE_LICENCE, jamais dans le dépôt).
// Contrat complet : docs/serveur-licence.md de l'extension.
//
// Ce que le serveur garde (mémoire Cloudflare KV « LICENCES », clé « licence:<numéro> ») :
//   { appareil, activeLe, vuLe, version, liberee?, libereeLe?, revoquee?, jusqua?, message? }
// Les révocations viennent du fichier signé /etat-licences.txt (fabriqué par le générateur de ZTi) ; une révocation
// peut aussi être notée à la main dans la mémoire (revoquee: true).

export const CLE_PUBLIQUE = { kty: 'EC', crv: 'P-256', x: 'wUDy_SVe8RhmD6FcqsOqmk5ToII51bQ3ZS2e7oSlOCY', y: 'L2QV7N_mazh1f_Ja_oMwnEKYeatHIXC_TcuaHS71HX4' };
export const ACTIONS = ['activer', 'verifier', 'liberer'];
const FORMAT_APPAREIL = /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/;
const UN_JOUR = 24 * 3600e3;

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

// La clé privée est lue depuis le secret (texte JSON du fichier JWK) ; seuls les champs utiles sont gardés.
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

// Décide le statut. Renvoie { statut, jusqua, message, ecrire } ; ecrire = nouvelle fiche à garder (ou null).
export function decider({ action, licence, appareil, fiche, revoquees, maintenant, version }) {
  const n = licence.n;
  if (fiche?.revoquee || revoquees.includes(n)) return { statut: 'revoquee', message: fiche?.message || '', ecrire: null };
  if (fiche?.liberee) return { statut: 'liberee', message: 'Licence libérée : demandez une nouvelle clé à ZTi.', ecrire: null };
  if (licence.a !== appareil || (fiche?.appareil && fiche.appareil !== appareil)) return { statut: 'appareil-different', message: '', ecrire: null };
  if (action === 'liberer') return { statut: 'liberee', message: '', ecrire: { ...(fiche || {}), appareil, liberee: true, libereeLe: maintenant } };
  const aEcrire = !fiche || !fiche.vuLe || maintenant - fiche.vuLe >= UN_JOUR / 2 || fiche.version !== version;
  return {
    statut: 'active', jusqua: fiche?.jusqua || null, message: fiche?.message || '',
    ecrire: aEcrire ? { ...(fiche || {}), appareil, activeLe: fiche?.activeLe || maintenant, vuLe: maintenant, version } : null
  };
}

// ---------------------------------------------------------------- administration (19/12/2026)
// POST /licence/admin, corps { jeton: "ZTIA1.<{ t:'admin', op, le, numero?, jusqua?, message?, revoquee? }>.<signature> }".
// Seul le détenteur de la clé privée (le générateur de licences de ZTi) peut signer : pas de mot de passe.
// Jeton valable 2 minutes (une demande captée ne peut pas être rejouée plus tard).
// op : liste | prolonger | message | revoquer | delier.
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
    const fiches = [];
    let curseur;
    do {
      const page = await env.LICENCES.list({ prefix: 'licence:', cursor: curseur });
      // La liste de Cloudflare suit les effacements avec environ une minute de retard : une fiche vide est ignorée.
      for (const k of page.keys) { const f = await env.LICENCES.get(k.name, 'json'); if (f) fiches.push({ numero: k.name.slice(8), ...f }); }
      curseur = page.list_complete ? null : page.cursor;
    } while (curseur);
    let revoquees = [];
    try { revoquees = await revocationsDuFichier(await (options.lireEtat ? options.lireEtat() : ''), clePublique); } catch (_) {}
    return jsonCors({ fiches, revoqueesFichier: revoquees, le: maintenant });
  }

  const numero = String(c.numero || '').trim().toUpperCase();
  if (!FORMAT_NUMERO.test(numero)) return jsonCors({ erreur: 'numéro de licence invalide' }, 400);
  const cle = 'licence:' + numero;
  const fiche = (await env.LICENCES.get(cle, 'json')) || {};
  const garder = async f => { await env.LICENCES.put(cle, JSON.stringify(f)); return jsonCors({ ok: true, fiche: { numero, ...f } }); };
  switch (c.op) {
    case 'prolonger': {
      if (c.jusqua === null || c.jusqua === '') { const f = { ...fiche }; delete f.jusqua; return garder(f); }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(c.jusqua))) return jsonCors({ erreur: 'date invalide (AAAA-MM-JJ)' }, 400);
      return garder({ ...fiche, jusqua: c.jusqua });
    }
    case 'message': {
      const m = String(c.message || '').slice(0, 200);
      const f = { ...fiche, message: m }; if (!m) delete f.message;
      return garder(f);
    }
    case 'revoquer': {
      const f = { ...fiche, revoquee: !!c.revoquee }; if (!c.revoquee) delete f.revoquee;
      return garder(f);
    }
    case 'delier': // efface la fiche : la licence peut être réactivée (libération annulée, poste oublié)
      await env.LICENCES.delete(cle);
      return jsonCors({ ok: true, efface: numero });
    default:
      return jsonCors({ erreur: 'opération inconnue' }, 400);
  }
}

// Traitement complet d'une demande. env : { CLE_PRIVEE_LICENCE (secret), LICENCES (KV) } ;
// options : { clePublique, lireEtat: () => texte du fichier d'état, maintenant }.
export async function traiter(requete, env, action, options = {}) {
  const clePublique = options.clePublique || CLE_PUBLIQUE;
  const maintenant = options.maintenant ?? Date.now();
  if (action === 'admin') return traiterAdmin(requete, env, options);
  if (requete.method === 'GET' && action === 'sante') {
    // État du service, sans rien révéler : le secret et la mémoire sont-ils branchés ?
    return json({ service: 'licences ZTi Prospection', secret: !!env.CLE_PRIVEE_LICENCE, memoire: !!env.LICENCES, le: maintenant });
  }
  if (!ACTIONS.includes(action)) return json({ erreur: 'action inconnue' }, 404);
  if (requete.method !== 'POST') return json({ erreur: 'méthode non permise' }, 405);
  if (!env.CLE_PRIVEE_LICENCE || !env.LICENCES) return json({ erreur: 'service pas encore configuré' }, 503);

  let corps;
  try { corps = await requete.json(); } catch (_) { return json({ erreur: 'demande illisible' }, 400); }
  const appareil = String(corps?.appareil || '').trim().toUpperCase();
  const version = String(corps?.version || '').slice(0, 20);
  if (!FORMAT_APPAREIL.test(appareil)) return json({ erreur: 'code de l\'appareil invalide' }, 400);

  const j = lireJeton(corps?.cle, 'ZTIP1');
  const valide = !!j && typeof j.contenu?.n === 'string' && (await verifier(clePublique, j.donnees, j.signature));
  let decision;
  // Clé fausse : « inconnue ». Le numéro renvoyé est celui annoncé, pour que l'extension lise la réponse.
  const numero = valide ? j.contenu.n : String(corps?.numero || j?.contenu?.n || '').slice(0, 60);
  if (!valide) decision = { statut: 'inconnue', message: 'Clé de licence inconnue de ZTi.', ecrire: null };
  else {
    const cleMemoire = 'licence:' + numero;
    const fiche = await env.LICENCES.get(cleMemoire, 'json');
    let revoquees = [];
    try { revoquees = await revocationsDuFichier(await (options.lireEtat ? options.lireEtat() : ''), clePublique); } catch (_) {}
    decision = decider({ action, licence: j.contenu, appareil, fiche, revoquees, maintenant, version });
    if (decision.ecrire) await env.LICENCES.put(cleMemoire, JSON.stringify(decision.ecrire));
  }

  const reponse = texteB64u(JSON.stringify({
    numero, appareil, statut: decision.statut, le: maintenant,
    ...(decision.jusqua ? { jusqua: decision.jusqua } : {}), message: decision.message || ''
  }));
  let clePrivee;
  try { clePrivee = await clePriveeDepuis(env.CLE_PRIVEE_LICENCE); } catch (_) { return json({ erreur: 'secret mal rempli' }, 503); }
  const signature = enB64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, clePrivee, new TextEncoder().encode(reponse)));
  return json({ reponse, signature });
}
