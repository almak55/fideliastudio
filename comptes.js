// Comptes utilisateurs et crédits (Supabase, appelé directement en HTTP).
// Actif seulement si SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY et SUPABASE_SECRET_KEY sont renseignées ;
// sinon l'application garde son mot de passe unique et rien ne change.
const crypto = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');

const CREDITS_PER_DOLLAR = 100; // 100 crédits = 1 $ de coût
const toCredits = dollars => Math.max(0, Math.ceil((dollars || 0) * CREDITS_PER_DOLLAR - 1e-6));
const SESSION_DAYS = 30;
const PASSWORD_MIN = 10;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

module.exports = ({ env, fail, page, purge, settings, closing }) => {
  const base = String(env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const publishable = String(env.SUPABASE_PUBLISHABLE_KEY || '').trim(), secret = String(env.SUPABASE_SECRET_KEY || '').trim();
  const enabled = !!(base && publishable && secret);
  if (!enabled && (base || publishable || secret)) console.warn('Comptes inactifs : il faut SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY et SUPABASE_SECRET_KEY.');

  const context = new AsyncLocalStorage(); // l'utilisateur de la demande, suivi jusque dans les travaux de fond
  const current = () => context.getStore() || null;
  const adminEmail = String(env.ADMIN_EMAIL || '').trim().toLowerCase();
  const site = String(env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || `http://localhost:${env.PORT || 3000}`).replace(/\/+$/, '');
  const welcome = () => settings().bienvenue ?? Math.max(0, Math.floor(Number(env.CREDITS_BIENVENUE) || 0));

  // ---------- appels à Supabase ----------
  async function call(route, { method = 'GET', body, key = secret, token, prefer } = {}) {
    const headers = { apikey: key, ...(body && { 'Content-Type': 'application/json' }), ...(prefer && { Prefer: prefer }) };
    // les anciennes clés (« eyJ… ») se passent aussi en Authorization ; les nouvelles « sb_ » uniquement en apikey
    if (token || key.startsWith('eyJ')) headers.Authorization = `Bearer ${token || key}`;
    let r, text;
    try {
      r = await fetch(base + route, { method, headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20000) });
      text = await r.text();
    } catch (e) { console.error('Supabase', route.split('?')[0], e.message); throw fail('Le service des comptes ne répond pas. Réessayez dans un instant.', 503); }
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* réponse illisible */ }
    if (!r.ok) {
      const code = data?.error_code || data?.code || data?.error || '';
      console.error('Supabase', route.split('?')[0], r.status, String(code));
      const e = fail('Le service des comptes a refusé la demande.', 502);
      e.upstream = r.status; e.code = String(code); throw e;
    }
    return data;
  }

  // ---------- profils (gardés 15 secondes en mémoire) ----------
  const profiles = new Map();
  const isAdmin = p => p.role === 'admin' || (!!adminEmail && String(p.email).toLowerCase() === adminEmail);
  async function profile(id, fresh) {
    let held = profiles.get(id);
    if (held && !fresh && Date.now() - held.at < 15000) return held.user;
    let rows;
    try { rows = await call(`/rest/v1/profils?id=eq.${id}&select=id,email,credits,role,bloque,jeton,vu_le,nouveautes,pro_jusquau`); }
    catch (e) { if (held) return held.user; throw e; }
    if (!rows?.length) { profiles.delete(id); return null; }
    held ||= { user: {} };
    Object.assign(held.user, rows[0]); // le même objet : les travaux en cours voient le solde à jour
    held.user.admin = isAdmin(held.user);
    held.at = Date.now(); profiles.set(id, held);
    return held.user;
  }

  const movement = async (user, amount, reason, reference) => {
    const balance = await call('/rest/v1/rpc/mouvement', { method: 'POST', body: { p_user: user, p_montant: amount, p_motif: reason, p_reference: reference } });
    const held = profiles.get(user);
    if (held && Number.isFinite(balance)) held.user.credits = balance;
    return balance;
  };

  // ---------- qui voit quoi, et qui paie ----------
  // un client voit ses éléments ; l'administrateur voit les siens et ceux créés avant les comptes
  const mine = item => { const u = current(); return !enabled || (!!u && (item.owner === u.id || (u.admin && !item.owner))); };
  // à poser sur tout élément créé : propriétaire, et compteur de crédits pour un client
  const mark = () => { const u = current(); return u ? { owner: u.id, ...(!u.admin && { due: 0 }) } : {}; };
  const paying = () => { const u = current(); return u && !u.admin ? u : null; };

  const lists = []; // [nom, () => liste, enregistrer]
  const track = (name, list, save) => lists.push([name, list, save]);
  // ce qu'il faut encore retirer au solde : coûts pas encore débités et travaux en cours réservés
  const owed = id => lists.reduce((sum, [, list]) => sum + list().reduce((s, x) => x.owner !== id || x.due === undefined ? s
    : s + Math.max(toCredits(x.cost), x.status === 'en cours' ? toCredits(x.hold) : 0) - x.due, 0), 0);
  const available = user => user.credits - owed(user.id);

  // avant une dépense : vérifie le solde ; avec 0, exige au moins un crédit (services offerts)
  function budget(dollars = 0) {
    const u = paying();
    if (!u) return;
    const need = Math.max(1, toCredits(dollars)), left = Math.max(0, available(u));
    if (left < need) throw fail(`Crédits insuffisants : il faut ${need} crédit${need > 1 ? 's' : ''}, il vous en reste ${left}.`, 402);
  }

  // à chaque enregistrement : porte au solde la différence entre le coût actuel et ce qui a déjà été débité
  const busy = new Set();
  function settle(name, list, save) {
    if (!enabled) return;
    for (const item of list) {
      if (item.due === undefined || !item.owner) continue;
      const want = toCredits(item.cost);
      if (!item.pending && want === item.due) continue;
      // noté avant l'envoi : un nouvel essai porte la même référence, rien n'est compté deux fois
      item.pending ||= { to: want, ref: `${name}:${item.id}:${item.moves || 0}` };
      const { to, ref } = item.pending, key = `${name}:${item.id}`;
      if (busy.has(key)) continue;
      busy.add(key);
      movement(item.owner, item.due - to, `${to > item.due ? 'Création' : 'Remboursement'} (${name})`, ref)
        .then(() => { item.due = to; item.moves = (item.moves || 0) + 1; delete item.pending; busy.delete(key); save(); })
        .catch(e => { busy.delete(key); console.error('Débit', key, e.message); });
    }
  }
  const sweep = () => { for (const [name, list, save] of lists) settle(name, list(), save); };
  if (enabled) { setTimeout(sweep, 2000).unref(); setInterval(sweep, 60000).unref(); }

  // ---------- session : cookie signé ; « jeton » change quand le mot de passe change ----------
  const key = crypto.createHash('sha256').update('compte:' + secret).digest();
  const sign = text => crypto.createHmac('sha256', key).update(text).digest('hex');
  const cookie = (value, maxAge) => `compte=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${env.RENDER ? '; Secure' : ''}`;
  const session = user => { const body = `${user.id}.${user.jeton}.${Date.now() + SESSION_DAYS * 86400e3}`; return cookie(`${body}.${sign(body)}`, SESSION_DAYS * 86400); };
  async function authenticate(req) {
    const m = String(req.headers.cookie || '').match(/(?:^|;\s*)compte=([0-9a-f-]{36})\.(\d+)\.(\d+)\.([a-f0-9]{64})/);
    if (!m || !UUID.test(m[1]) || Number(m[3]) < Date.now()) return null;
    if (!crypto.timingSafeEqual(Buffer.from(m[4], 'hex'), Buffer.from(sign(`${m[1]}.${m[2]}.${m[3]}`), 'hex'))) return null;
    const user = await profile(m[1]);
    if (!user || user.bloque || String(user.jeton) !== m[2]) return null;
    if (!user.vu_le || Date.now() - Date.parse(user.vu_le) > 3600e3) { // dernière visite, notée au plus une fois par heure
      user.vu_le = new Date().toISOString();
      call(`/rest/v1/profils?id=eq.${user.id}`, { method: 'PATCH', body: { vu_le: user.vu_le } }).catch(e => console.error('Visite', e.message));
    }
    return user;
  }

  // entrée dans l'application après une preuve d'identité donnée par Supabase
  async function enter(id) {
    const user = await profile(id, true);
    if (!user) throw fail('Compte introuvable : le script de base de données a-t-il été exécuté ?', 500);
    if (user.bloque) throw fail('Ce compte est suspendu. Contactez-nous.', 403);
    // première visite pendant que les inscriptions sont fermées (compte créé avec Google, par exemple)
    if (!user.vu_le && !user.admin && !settings().inscriptions) throw fail('Les inscriptions sont momentanément fermées.', 503);
    if (welcome() && !user.admin) await movement(id, welcome(), 'Crédits de bienvenue', `bienvenue:${id}`);
    return session(user);
  }

  // ---------- pages de connexion ----------
  const attempts = new Map();
  function limited(req, count = 1) {
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',').pop().trim();
    let a = attempts.get(ip);
    if (!a || Date.now() - a.since > 15 * 60e3) { a = { since: Date.now(), count: 0 }; attempts.set(ip, a); }
    if (a.count >= 10) return true;
    a.count += count; return false;
  }
  async function form(req, max = 4000) {
    let body = '';
    for await (const chunk of req) { body += chunk; if (body.length > max) throw fail('Requête trop longue.', 413); }
    return body;
  }
  const html = (res, status, view, message, ok, headers) => {
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', ...headers });
    res.end(page(view, { message, ok, min: PASSWORD_MIN, google }));
  };
  // le bouton Google apparaît dès que ce mode de connexion est activé dans Supabase
  let google = false, asked = 0;
  async function providers() {
    if (Date.now() - asked < 60000) return;
    asked = Date.now();
    try { google = !!(await call('/auth/v1/settings', { key: publishable }))?.external?.google; } catch { asked = 0; }
  }
  const redirect = (res, to, setCookie) => { res.writeHead(303, { Location: to, ...(setCookie && { 'Set-Cookie': setCookie }) }); res.end(); };
  const email = v => { const s = String(v || '').trim().toLowerCase(); return s.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : ''; };
  const goodPassword = v => typeof v === 'string' && v.length >= PASSWORD_MIN && v.length <= 72;
  const back = `?redirect_to=${encodeURIComponent(site + '/connexion')}`;

  const unsubscribeSign = id => sign('desinscription:' + id).slice(0, 32);
  const unsubscribeLink = id => `${site}/desinscription?u=${id}&s=${unsubscribeSign(id)}`;
  // un bouton à confirmer : les antivirus des messageries ouvrent les liens tout seuls
  async function unsubscribe(req, res) {
    const q = new URL(req.url, 'http://localhost').searchParams, id = q.get('u') || '', given = q.get('s') || '';
    const valid = UUID.test(id) && given.length === 32 && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(unsubscribeSign(id)));
    if (!valid) return html(res, 400, 'forgot', 'Ce lien n’est pas valable.');
    if (req.method !== 'POST') return html(res, 200, 'unsubscribe', '', false);
    await call(`/rest/v1/profils?id=eq.${id}`, { method: 'PATCH', body: { nouveautes: false } });
    profiles.delete(id);
    html(res, 200, 'login', 'C’est fait : vous ne recevrez plus les nouveautés.', true);
  }

  const VIEWS = { '/connexion': 'login', '/inscription': 'signup', '/oubli': 'forgot' };
  // pages accessibles sans session ; répond true si la demande est traitée
  async function route(req, res) {
    const path = req.url.split('?')[0];
    if (path === '/deconnexion' && req.method === 'POST') { redirect(res, '/connexion', cookie('', 0)); return true; }
    // retour d'un lien reçu par e-mail : la page lit le jeton placé après « # » et l'envoie ici
    if (path === '/auth/session' && req.method === 'POST') {
      const reply = (status, data, setCookie) => { res.writeHead(status, { 'Content-Type': 'application/json', ...(setCookie && { 'Set-Cookie': setCookie }) }); res.end(JSON.stringify(data)); };
      if (!String(req.headers['content-type']).startsWith('application/json')) { reply(415, { error: 'JSON attendu.' }); return true; }
      try {
        if (limited(req)) throw fail('Trop de tentatives. Réessayez dans 15 minutes.', 429);
        const { token, password } = JSON.parse(await form(req, 6000));
        if (typeof token !== 'string' || !/^[\w.-]{20,4000}$/.test(token)) throw fail('Lien non valable.');
        if (password !== undefined && !goodPassword(password)) throw fail(`Mot de passe : ${PASSWORD_MIN} à 72 caractères.`);
        const found = await call('/auth/v1/user', { key: publishable, token }).catch(e => { throw e.upstream ? fail('Ce lien a expiré : demandez-en un nouveau.', 401) : e; });
        if (!UUID.test(found?.id || '')) throw fail('Lien non valable.');
        if (password !== undefined) {
          await call('/auth/v1/user', { method: 'PUT', key: publishable, token, body: { password } })
            .catch(e => { throw e.upstream ? fail(e.code === 'same_password' ? 'Choisissez un mot de passe différent de l’ancien.' : 'Ce mot de passe est refusé : choisissez-en un autre.') : e; });
          const user = await profile(found.id, true);
          if (user) await call(`/rest/v1/profils?id=eq.${found.id}`, { method: 'PATCH', body: { jeton: user.jeton + 1 } }); // déconnecte les autres appareils
        }
        reply(200, { ok: true }, await enter(found.id));
      } catch (e) { reply(e.status || 500, { error: e.message }); }
      return true;
    }
    if (path === '/desinscription') { await unsubscribe(req, res); return true; }
    if (path === '/connexion/google' && req.method === 'GET') { redirect(res, `${base}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(site + '/connexion')}`); return true; }
    const view = VIEWS[path];
    if (!view) return false;
    await providers();
    if (req.method !== 'POST') { html(res, 200, view, ''); return true; }
    try {
      if (limited(req, 0)) throw fail('Trop de tentatives. Réessayez dans 15 minutes.', 429);
      const f = new URLSearchParams(await form(req));
      const address = email(f.get('email')), password = f.get('password') || '';
      if (!address) throw fail('Adresse e-mail non valable.');
      if (view === 'login') {
        let out;
        try { out = await call('/auth/v1/token?grant_type=password', { method: 'POST', key: publishable, body: { email: address, password } }); }
        catch (e) {
          if (!e.upstream || e.upstream >= 500) throw e;
          limited(req);
          throw fail(e.code === 'email_not_confirmed' ? 'Confirmez d’abord votre adresse avec le lien reçu par e-mail.' : 'E-mail ou mot de passe incorrect.', 401);
        }
        redirect(res, '/', await enter(out.user.id));
      } else if (view === 'signup') {
        limited(req);
        if (!settings().inscriptions || settings().maintenance) throw fail('Les inscriptions sont momentanément fermées.', 503);
        if (!goodPassword(password)) throw fail(`Mot de passe : ${PASSWORD_MIN} à 72 caractères.`);
        if (f.get('accord') !== 'oui') throw fail('Acceptez les conditions et confirmez que vous êtes majeur.');
        try { await call('/auth/v1/signup' + back, { method: 'POST', key: publishable, body: { email: address, password, data: { conditions_acceptees_le: new Date().toISOString(), nouveautes: f.get('nouveautes') === 'oui' ? 'oui' : 'non' } } }); }
        catch (e) {
          if (!e.upstream) throw e;
          if (e.upstream === 429) throw fail('Trop d’inscriptions pour le moment. Réessayez dans une heure.', 429);
          if (e.code === 'weak_password') throw fail('Ce mot de passe est trop facile à deviner.');
          if (!['user_already_exists', 'email_exists'].includes(e.code)) throw fail('Inscription impossible pour le moment. Réessayez plus tard.', 502);
        }
        // même réponse que l'adresse soit nouvelle ou déjà inscrite
        html(res, 200, 'login', 'Vérifiez vos e-mails : ouvrez le lien de confirmation, puis connectez-vous.', true);
      } else {
        limited(req);
        await call('/auth/v1/recover' + back, { method: 'POST', key: publishable, body: { email: address } }).catch(e => { if (!e.upstream || e.upstream >= 500) throw e; });
        html(res, 200, 'login', 'Si un compte existe à cette adresse, un lien vient d’être envoyé.', true);
      }
    } catch (e) { html(res, e.status || 500, view, e.message); }
    return true;
  }

  // ---------- « Mon compte » ----------
  const summary = () => { const u = current(); return { email: u.email, admin: u.admin, credits: Math.max(0, available(u)), nouveautes: !!u.nouveautes, pro: u.pro_jusquau && Date.parse(u.pro_jusquau) > Date.now() ? u.pro_jusquau : null }; };
  async function account() {
    const u = await profile(current().id, true);
    const movements = u.admin ? [] : await call(`/rest/v1/mouvements?user_id=eq.${u.id}&select=montant,motif,cree_le&order=id.desc&limit=40`);
    return { ...summary(), movements };
  }
  async function preferences({ nouveautes }) {
    const u = current();
    await call(`/rest/v1/profils?id=eq.${u.id}`, { method: 'PATCH', body: { nouveautes: !!nouveautes } });
    u.nouveautes = !!nouveautes;
    return { ok: true };
  }
  // suppression définitive : fichiers, puis compte
  async function erase(id) {
    if (lists.some(([, list]) => list().some(x => x.owner === id && x.status === 'en cours' && !x.deleted))) throw fail('Une création est en cours : attendez qu’elle se termine.');
    await closing?.(id); // abonnement arrêté avant tout
    purge(id);
    await call(`/auth/v1/admin/users/${id}`, { method: 'DELETE' });
    profiles.delete(id);
  }
  async function remove({ confirm }) {
    const u = current();
    if (confirm !== 'SUPPRIMER') throw fail('Écrivez SUPPRIMER pour confirmer.');
    if (u.admin) throw fail('Le compte administrateur ne se supprime pas depuis l’application.');
    await erase(u.id);
    return { ok: true };
  }

  return { enabled, site, UUID, run: (user, work) => context.run(user, work), current, paying, mine, mark, track, settle, budget, authenticate, session, route,
    summary, account, preferences, remove, erase, call, movement, forget: id => profiles.delete(id), unsubscribeLink, logout: () => cookie('', 0) };
};
module.exports.toCredits = toCredits;
