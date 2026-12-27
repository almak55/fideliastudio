// Tableau de bord administrateur : vue d'ensemble, comptes, crédits, abonnements, ventes,
// messages aux clients, maintenance et réglages. Toutes les routes sont réservées à l'administrateur.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PRO = { credits: 750, plafond: 1500, jours: 30 };
const FEATURES = { video: 'Vidéo', photo: 'Studio Photo', voix: 'Voix', musique: 'Musique', clip: 'Clip musical', montage: 'Montage', soustitres: 'Sous-titrage' };
const METHODS = ['Mobile Money', 'Espèces', 'Virement', 'Carte bancaire', 'PayPal', 'Autre'];
const SEGMENTS = {
  tous: ['Tous', () => true],
  nouveaux: ['Inscrits depuis 7 jours', (a, x) => x.since(a.cree_le) <= 7],
  jamais: ['N’ont encore rien créé', (a, x) => !x.created.get(a.id)],
  actifs: ['Actifs ces 7 derniers jours', (a, x) => x.since(a.vu_le) <= 7],
  inactifs: ['Absents depuis 14 jours', (a, x) => x.since(a.vu_le || a.cree_le) > 14],
  vides: ['Sans crédit', a => a.credits <= 0],
  pro: ['Abonnés Pro', a => !!a.pro_jusquau && Date.parse(a.pro_jusquau) > Date.now()],
};
const DEFAULTS = { maintenance: false, message: '', annonce: '', inscriptions: true, fermees: [], bienvenue: null, plafondJour: null, quotaClientMo: null };

module.exports = ({ env, data, comptes, fail, clean, items, conso, purge, onSettings }) => {
  const file = name => path.join(data, name);
  const read = (name, fallback) => { try { return JSON.parse(fs.readFileSync(file(name), 'utf8')); } catch { return fallback; } };
  const write = (name, value) => fs.writeFileSync(file(name), JSON.stringify(value, null, 2));

  // ---------- réglages ----------
  const settings = { ...DEFAULTS, ...read('reglages.json', {}) };
  onSettings(settings);
  function saveSettings(body) {
    const number = (v, max) => v === null || v === '' || v === undefined ? null : Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= max ? Number(v) : (() => { throw fail('Nombre non valable.'); })();
    if ('maintenance' in body) settings.maintenance = !!body.maintenance;
    if ('inscriptions' in body) settings.inscriptions = !!body.inscriptions;
    if ('message' in body) settings.message = clean(body.message, 300);
    if ('annonce' in body) settings.annonce = clean(body.annonce, 300);
    if ('fermees' in body) settings.fermees = (Array.isArray(body.fermees) ? body.fermees : []).filter(f => Object.hasOwn(FEATURES, f));
    if ('bienvenue' in body) { const v = number(body.bienvenue, 10000); settings.bienvenue = v === null ? null : Math.floor(v); }
    if ('plafondJour' in body) settings.plafondJour = number(body.plafondJour, 1000);
    if ('quotaClientMo' in body) settings.quotaClientMo = number(body.quotaClientMo, 1000);
    write('reglages.json', settings); onSettings(settings);
    return settings;
  }

  // ---------- comptes ----------
  async function profiles() {
    const all = [];
    for (let offset = 0; offset < 100000; offset += 1000) {
      const rows = await comptes.call(`/rest/v1/profils?select=id,email,credits,credits_pro,bloque,cree_le,vu_le,nouveautes,pro_jusquau&order=cree_le.desc&limit=1000&offset=${offset}`);
      all.push(...rows);
      if (rows.length < 1000) break;
    }
    return all;
  }
  const since = date => date ? (Date.now() - Date.parse(date)) / 86400e3 : Infinity;
  const createdBy = () => {
    const count = new Map();
    for (const [, list] of items()) for (const x of list) if (x.owner) count.set(x.owner, (count.get(x.owner) || 0) + 1);
    return count;
  };

  async function accounts() {
    const created = createdBy(), me = comptes.current().id;
    return { accounts: (await profiles()).map(a => ({ ...a, creations: created.get(a.id) || 0, vous: a.id === me })) };
  }
  const checkId = id => { if (!comptes.UUID.test(id || '')) throw fail('Compte inconnu.', 404); return id; };
  const checkRef = ref => { if (!/^[a-z0-9]{6,40}$/.test(ref || '')) throw fail('Requête invalide.'); return ref; };
  const amountOf = v => { const n = Number(v); if (!Number.isInteger(n) || Math.abs(n) > 100000) throw fail('Nombre de crédits non valable.'); return n; };

  async function history(id) {
    return { movements: await comptes.call(`/rest/v1/mouvements?user_id=eq.${checkId(id)}&select=montant,motif,cree_le&order=id.desc&limit=50`) };
  }
  async function grant({ id, amount, reason, ref }) {
    checkId(id); amount = amountOf(amount);
    if (!amount) throw fail('Indiquez un nombre de crédits.');
    return { credits: await comptes.movement(id, amount, clean(reason, 120) || 'Ajout par l’administrateur', `admin:${checkRef(ref)}`) };
  }
  async function block({ id, blocked }) {
    if (checkId(id) === comptes.current().id) throw fail('Action impossible sur votre propre compte.');
    await comptes.call(`/rest/v1/profils?id=eq.${id}`, { method: 'PATCH', body: { bloque: !!blocked } });
    comptes.forget(id);
    return { ok: true };
  }
  async function subscribe({ id, action, ref }) {
    checkId(id);
    if (action === 'arreter') await comptes.call(`/rest/v1/profils?id=eq.${id}`, { method: 'PATCH', body: { pro_jusquau: null } });
    else if (action === 'activer') await comptes.call('/rest/v1/rpc/abonnement', { method: 'POST', body: { p_user: id, p_credits: PRO.credits, p_plafond: PRO.plafond, p_jours: PRO.jours, p_reference: `pro:${checkRef(ref)}` } });
    else throw fail('Action inconnue.');
    comptes.forget(id);
    return { ok: true };
  }
  // paiement reçu en dehors de l'application (Mobile Money, espèces, virement…)
  async function sale({ id, amount, currency, method, credits, note, ref }) {
    checkId(id);
    const money = Math.round(Number(amount) * 100) / 100;
    if (!Number.isFinite(money) || money < 0 || money > 10000000) throw fail('Montant non valable.');
    if (!['EUR', 'USD', 'XAF'].includes(currency)) throw fail('Devise inconnue.');
    if (!METHODS.includes(method)) throw fail('Moyen de paiement inconnu.');
    const n = amountOf(credits);
    if (n < 0) throw fail('Nombre de crédits non valable.');
    const account = (await comptes.call(`/rest/v1/profils?id=eq.${id}&select=id`)) || [];
    if (!account.length) throw fail('Compte inconnu.', 404);
    await comptes.call('/rest/v1/rpc/vente', { method: 'POST', body: { p_user: id, p_montant: money, p_devise: currency, p_moyen: method, p_credits: n, p_note: clean(note, 200), p_reference: `vente:${checkRef(ref)}` } });
    comptes.forget(id);
    return { ok: true };
  }
  async function sales() {
    return { sales: await comptes.call('/rest/v1/ventes?select=user_id,montant,devise,moyen,credits,note,cree_le&order=id.desc&limit=200') };
  }
  async function removeAccount({ id, confirm }) {
    if (checkId(id) === comptes.current().id) throw fail('Action impossible sur votre propre compte.');
    if (confirm !== 'SUPPRIMER') throw fail('Écrivez SUPPRIMER pour confirmer.');
    await comptes.erase(id);
    return { ok: true };
  }

  // ---------- vue d'ensemble ----------
  async function overview() {
    const people = (await profiles()).filter(a => a.id !== comptes.current().id);
    const count = test => people.filter(test).length;
    const day = n => new Date(Date.now() - n * 86400e3).toLocaleDateString('fr-CA');
    const spend = { jour: 0, semaine: 0, mois: 0 }, creations = {};
    const jours = new Map(Array.from({ length: 30 }, (_, i) => [day(29 - i), 0]));
    for (const [name, list] of items()) {
      for (const x of list) {
        if (jours.has(x.day)) jours.set(x.day, jours.get(x.day) + (x.cost || 0));
        if (x.day >= day(0)) spend.jour += x.cost || 0;
        if (x.day >= day(6)) spend.semaine += x.cost || 0;
        if (x.day >= day(29)) { spend.mois += x.cost || 0; creations[name] = (creations[name] || 0) + 1; }
      }
    }
    const { sales: recent } = await sales();
    const revenue = {};
    for (const v of recent) if (since(v.cree_le) <= 30) revenue[v.devise] = Math.round(((revenue[v.devise] || 0) + Number(v.montant)) * 100) / 100;
    return {
      comptes: { total: people.length, nouveaux7: count(a => since(a.cree_le) <= 7), actifs1: count(a => since(a.vu_le) <= 1), actifs7: count(a => since(a.vu_le) <= 7),
        actifs30: count(a => since(a.vu_le) <= 30), pro: count(a => SEGMENTS.pro[1](a)), suspendus: count(a => a.bloque), credits: people.reduce((s, a) => s + Math.max(0, a.credits), 0) },
      depenses: spend, creations, ventes30: revenue,
      jours: [...jours].map(([jour, cout]) => ({ jour, cout: Math.round(cout * 10000) / 10000 })),
      plafond: settings.plafondJour ?? (Number(env.PLAFOND_JOUR_USD) || 21),
      etat: { maintenance: settings.maintenance, inscriptions: settings.inscriptions, annonce: !!settings.annonce },
      services: conso().summary().services, seuil: conso().summary().seuil,
    };
  }

  // ---------- e-mails (Brevo) ----------
  const mailKey = String(env.BREVO_API_KEY || '').trim(), mailFrom = String(env.MAIL_FROM || '').trim();
  const mailReady = !!(mailKey && mailFrom);
  const mailUrl = env.BREVO_BASE_URL || 'https://api.brevo.com';
  const perDay = Math.max(1, Number(env.MAIL_PAR_JOUR) || 300); // limite de l'offre gratuite
  const pace = Number(env.MAIL_PAUSE_MS) || 1200;
  const escape = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

  async function sendMail(to, subject, text, unsubscribe) {
    const body = escape(text).split(/\n{2,}/).map(p => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('');
    const footer = `<hr><p style="font-size:12px;color:#666">FideliA Studio AI · <a href="${comptes.site}">${comptes.site}</a>${unsubscribe ? ` · <a href="${unsubscribe}">Ne plus recevoir les nouveautés</a>` : ''}</p>`;
    const r = await fetch(mailUrl + '/v3/smtp/email', { method: 'POST', headers: { 'api-key': mailKey, 'Content-Type': 'application/json', accept: 'application/json' }, signal: AbortSignal.timeout(20000),
      body: JSON.stringify({ sender: { name: 'FideliA Studio AI', email: mailFrom }, to: [{ email: to }], subject, htmlContent: `<html><body style="font-family:sans-serif;line-height:1.5">${body}${footer}</body></html>`,
        textContent: `${text}\n\n--\nFideliA Studio AI ${comptes.site}${unsubscribe ? `\nNe plus recevoir les nouveautés : ${unsubscribe}` : ''}`,
        ...(unsubscribe && { headers: { 'List-Unsubscribe': `<${unsubscribe}>` } }) }) });
    if (!r.ok) { const e = new Error(`Service d’e-mail : envoi refusé (code ${r.status}).`); e.status = r.status; console.error('Brevo', r.status, (await r.text()).slice(0, 200)); throw e; }
  }

  const campaigns = read('campagnes.json', []);
  const saveCampaigns = () => write('campagnes.json', campaigns);
  const today = () => new Date().toLocaleDateString('fr-CA');
  const sentToday = () => campaigns.reduce((s, c) => s + (c.day === today() ? c.today || 0 : 0), 0);
  const view = c => ({ id: c.id, subject: c.subject, segment: c.segment, service: c.service, status: c.status, total: c.total, sent: c.sent, failed: c.failed, error: c.error, created: c.created });

  let sending = false;
  async function tick() {
    if (sending || !mailReady) return;
    const c = [...campaigns].reverse().find(x => x.status === 'en cours');
    if (!c || sentToday() >= perDay) return;
    sending = true;
    try {
      const to = c.queue[0];
      if (to) {
        try {
          await sendMail(to.email, c.subject, c.text, c.service ? '' : comptes.unsubscribeLink(to.id));
          c.sent++; delete c.error;
        } catch (e) {
          // clé refusée ou service saturé : on met en pause sans perdre le destinataire
          if (!e.status || [401, 402, 403, 429].includes(e.status) || e.status >= 500) { c.status = 'en pause'; c.error = e.message; return saveCampaigns(); }
          c.failed++;
        }
        const i = c.queue.indexOf(to); // la liste a pu changer pendant l'envoi (compte supprimé)
        if (i >= 0) c.queue.splice(i, 1);
        if (c.day !== today()) { c.day = today(); c.today = 0; }
        c.today++;
      }
      if (!c.queue.length) c.status = 'terminée';
      saveCampaigns();
    } finally { sending = false; }
  }
  setInterval(() => { tick().catch(e => console.error('E-mail', e.message)); }, pace).unref();

  async function recipients(segment, service) {
    if (!Object.hasOwn(SEGMENTS, segment)) throw fail('Groupe inconnu.');
    const me = comptes.current().id, created = createdBy();
    return (await profiles()).filter(a => a.id !== me && !a.bloque && (service || a.nouveautes) && SEGMENTS[segment][1](a, { since, created }))
      .map(a => ({ id: a.id, email: a.email }));
  }
  const message = ({ subject, text }) => {
    subject = clean(subject, 150); text = String(text || '').trim().slice(0, 5000);
    if (!subject || !text) throw fail('Écrivez un objet et un message.');
    if (!mailReady) throw fail('Envoi d’e-mails non configuré : ajoutez BREVO_API_KEY et MAIL_FROM dans Render.');
    return { subject, text };
  };
  async function preview({ segment, service }) { return { count: (await recipients(segment, !!service)).length }; }
  async function testMail(body) {
    const m = message(body), me = comptes.current();
    try { await sendMail(me.email, `[Essai] ${m.subject}`, m.text, body.service ? '' : comptes.unsubscribeLink(me.id)); }
    catch (e) { throw fail(e.message, 502); }
    return { ok: true };
  }
  async function newCampaign(body) {
    const m = message(body), queue = await recipients(body.segment, !!body.service);
    if (!queue.length) throw fail('Personne à qui écrire dans ce groupe.');
    const c = { id: Date.now().toString(36), created: today(), ...m, segment: body.segment, service: !!body.service, status: 'en cours', total: queue.length, sent: 0, failed: 0, queue };
    campaigns.unshift(c); campaigns.splice(50); saveCampaigns();
    return view(c);
  }
  function campaignAction({ id, action }) {
    const c = campaigns.find(x => x.id === id);
    if (!c || !['en cours', 'en pause'].includes(c.status)) throw fail('Envoi introuvable ou déjà terminé.', 404);
    if (action === 'pause') c.status = 'en pause';
    else if (action === 'reprendre') { c.status = 'en cours'; delete c.error; }
    else if (action === 'annuler') { c.status = 'annulée'; c.queue = []; }
    else throw fail('Action inconnue.');
    saveCampaigns();
    return view(c);
  }
  // compte supprimé : son adresse quitte aussi les envois en attente
  function forgetRecipient(userId) {
    let changed = false;
    for (const c of campaigns) { const n = c.queue.length; c.queue = c.queue.filter(x => x.id !== userId); changed ||= n !== c.queue.length; }
    if (changed) saveCampaigns();
  }

  // ---------- routes ----------
  const GET = {
    '/api/admin/tableau': () => overview(),
    '/api/admin/conso': () => conso().report(),
    '/api/admin/comptes': () => accounts(),
    '/api/admin/historique': url => history(url.searchParams.get('id')),
    '/api/admin/ventes': () => sales(),
    '/api/admin/campagnes': () => ({ campaigns: campaigns.map(view), ready: mailReady, perDay, sentToday: sentToday(), segments: Object.fromEntries(Object.entries(SEGMENTS).map(([k, v]) => [k, v[0]])) }),
    '/api/admin/reglages': () => ({ ...settings, features: FEATURES, methods: METHODS }),
  };
  const POST = {
    '/api/admin/conso': body => conso().setBalance(body),
    '/api/admin/credits': grant, '/api/admin/bloquer': block, '/api/admin/abonnement': subscribe, '/api/admin/vente': sale,
    '/api/admin/supprimer': removeAccount, '/api/admin/reglages': saveSettings,
    '/api/admin/campagne': newCampaign, '/api/admin/campagne/apercu': preview, '/api/admin/campagne/essai': testMail, '/api/admin/campagne/action': campaignAction,
  };
  async function handle(method, url, body) {
    if (!comptes.current()?.admin) throw fail('Réservé à l’administrateur.', 403);
    const route = (method === 'POST' ? POST : GET)[url.pathname];
    if (!route) throw fail('Introuvable.', 404);
    return route(method === 'POST' ? body || {} : url);
  }

  return { settings, handle, forgetRecipient, mail: { ready: () => mailReady, send: sendMail } };
};
