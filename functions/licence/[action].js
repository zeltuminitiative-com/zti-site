// Service de licences de l'extension « ZTi Prospection » : https://zti-sarl.pages.dev/licence/<action>
// Toute la logique est dans licence-serveur/moteur.js. Réglages Cloudflare du projet (jamais dans le dépôt) :
// secret CLE_PRIVEE_LICENCE (texte du fichier JWK de la clé privée) et mémoire KV reliée sous le nom LICENCES.
import { traiter } from '../../licence-serveur/moteur.js';

export async function onRequest({ request, env, params }) {
  const lireEtat = async () => {
    const r = await env.ASSETS.fetch(new URL('/etat-licences.txt', request.url));
    return r.ok ? r.text() : '';
  };
  try {
    return await traiter(request, env, String(params.action || ''), { lireEtat });
  } catch (e) {
    return new Response(JSON.stringify({ erreur: 'erreur du service' }), { status: 500, headers: { 'content-type': 'application/json; charset=utf-8' } });
  }
}
