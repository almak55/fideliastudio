// Achat de crédits : carte (Stripe), PayPal, Mobile Money (PawaPay) et abonnement Pro.
// Règles : le serveur fixe les prix ; un paiement n'est crédité qu'après vérification chez le
// prestataire ; la base refuse de créditer deux fois la même référence.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PACKS = { p5: { eur: 5, credits: 155 }, p12: { eur: 12, credits: 400 }, p22: { eur: 22, credits: 775 }, p40: { eur: 40, credits: 1500 } };
const PRO = { eur: 20, credits: 750, plafond: 1500, jours: 31 };
const EUR_CFA = 655.957; // parité fixe du franc CFA
// pays : [nom, devise, indicatif, opérateurs]
const COUNTRIES = {
  COG: ['Congo-Brazzaville', 'XAF', '242', { AIRTEL_COG: 'Airtel Money', MTN_MOMO_COG: 'MTN Mobile Money' }],
  CMR: ['Cameroun', 'XAF', '237', { MTN_MOMO_CMR: 'MTN Mobile Money', ORANGE_CMR: 'Orange Money' }],
  GAB: ['Gabon', 'XAF', '241', { AIRTEL_GAB: 'Airtel Money' }],
  CIV: ['Côte d’Ivoire', 'XOF', '225', { MTN_MOMO_CIV: 'MTN Mobile Money', ORANGE_CIV: 'Orange Money' }],
  SEN: ['Sénégal', 'XOF', '221', { ORANGE_SEN: 'Orange Money', FREE_SEN: 'Free Money' }],
  BEN: ['Bénin', 'XOF', '229', { MTN_MOMO_BEN: 'MTN Mobile Money', MOOV_BEN: 'Moov Money' }],
  BFA: ['Burkina Faso', 'XOF', '226', { ORANGE_BFA: 'Orange Money', MOOV_BFA: 'Moov Money' }],
  // devises flottantes : proposées seulement si leur taux est donné dans MOBILE_TAUX
  COD: ['RD Congo', 'USD', '243', { AIRTEL_COD: 'Airtel Money', ORANGE_COD: 'Orange Money', VODACOM_MPESA_COD: 'Vodacom M-Pesa' }],
  NGA: ['Nigeria', 'NGN', '234', { AIRTEL_NGA: 'Airtel Money', MTN_MOMO_NGA: 'MTN Mobile Money' }],
  KEN: ['Kenya', 'KES', '254', { MPESA_KEN: 'M-Pesa' }],
  GHA: ['Ghana', 'GHS', '233', { MTN_MOMO_GHA: 'MTN Mobile Money', AIRTELTIGO_GHA: 'AirtelTigo', VODAFONE_GHA: 'Vodafone Cash' }],
  TZA: ['Tanzanie', 'TZS', '255', { AIRTEL_TZA: 'Airtel Money', VODACOM_TZA: 'Vodacom M-Pesa', TIGO_TZA: 'Tigo Pesa', HALOTEL_TZA: 'Halotel' }],
  UGA: ['Ouganda', 'UGX', '256', { AIRTEL_OAPI_UGA: 'Airtel Money', MTN_MOMO_UGA: 'MTN Mobile Money' }],
  ZMB: ['Zambie', 'ZMW', '260', { AIRTEL_OAPI_ZMB: 'Airtel Money', MTN_MOMO_ZMB: 'MTN Mobile Money', ZAMTEL_ZMB: 'Zamtel Kwacha' }],
};
const METHOD = { stripe: 'Carte bancaire', paypal: 'PayPal', pawapay: 'Mobile Money' };
const WITHDRAW_DAYS = 14;

module.exports = ({ env, data, comptes, fail, mail }) => {
  const clean = v => String(v || '').trim();
  const stripeKey = clean(env.STRIPE_SECRET_KEY), stripeHook = clean(env.STRIPE_WEBHOOK_SECRET);
  const stripeBase = env.STRIPE_BASE_URL || 'https://api.stripe.com';
  const paypalId = clean(env.PAYPAL_CLIENT_ID), paypalSecret = clean(env.PAYPAL_SECRET);
  const paypalBase = clean(env.PAYPAL_BASE_URL).replace(/\/+$/, '') || 'https://api-m.paypal.com';
  const pawaToken = clean(env.PAWAPAY_API_TOKEN);
  const pawaBase = clean(env.PAWAPAY_BASE_URL).replace(/\/+$/, '') || 'https://api.pawapay.io';
  const rates = Object.fromEntries(clean(env.MOBILE_TAUX).split(',').map(p => p.split('=').map(s => s.trim())).filter(([c, r]) => c && Number(r) > 0).map(([c, r]) => [c, Number(r)]));

  const enabled = { stripe: !!(stripeKey && stripeHook), paypal: !!(paypalId && paypalSecret), pawapay: !!pawaToken };
  // argent fictif : un moyen en mode test n'est proposé qu'à l'administrateur
  const test = { stripe: /^(sk|rk)_test_/.test(stripeKey), paypal: /sandbox/i.test(paypalBase), pawapay: /sandbox/i.test(pawaBase) };
  // tant que VENTES_OUVERTES ne vaut pas « oui », seul l'administrateur peut payer (essais)
  const open = /^(oui|1|true)$/i.test(clean(env.VENTES_OUVERTES));
  const usable = name => comptes.enabled && enabled[name] && (!!comptes.current()?.admin || (open && !test[name]));

  // ---------- journal local : commandes, abonnements, rétractations ----------
  const file = path.join(data, 'paiements.json');
  let db = { orders: [], subs: {}, withdrawals: [] };
  try { db = { ...db, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { /* premier démarrage */ }
  const save = () => { fs.writeFileSync(file + '.tmp', JSON.stringify(db)); fs.renameSync(file + '.tmp', file); };

  const money = (eur, currency) => currency === 'EUR' ? eur
    : ['XAF', 'XOF'].includes(currency) ? Math.round(eur * EUR_CFA / 5) * 5
    : rates[currency] ? (currency === 'USD' ? Math.ceil(eur * rates[currency] * 100) / 100 : Math.ceil(eur * rates[currency])) : null;
  const asText = (amount, currency) => currency === 'USD' || currency === 'EUR' ? amount.toFixed(2) : String(amount);

  async function call(url, options, label) {
    let r, body;
    try { r = await fetch(url, { ...options, signal: AbortSignal.timeout(25000) }); body = await r.json().catch(() => null); }
    catch (e) { console.error(label, e.message); throw fail('Le service de paiement ne répond pas. Réessayez dans un instant.', 503); }
    if (!r.ok) {
      console.error(label, r.status, String(body?.error?.code || body?.name || body?.errorMessage || ''));
      const e = fail('Le service de paiement a refusé la demande.', 502); e.upstream = r.status; throw e;
    }
    return body;
  }

  // Stripe attend des champs de formulaire : a[b][0]=c
  const encode = (value, key, out = new URLSearchParams()) => {
    if (value === undefined || value === null) return out;
    if (typeof value === 'object') for (const [k, v] of Object.entries(value)) encode(v, key ? `${key}[${k}]` : k, out);
    else out.append(key, value);
    return out;
  };
  const stripe = (route, body) => call(stripeBase + route, { method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${stripeKey}`, ...(body && { 'Content-Type': 'application/x-www-form-urlencoded' }) },
    ...(body && { body: encode(body).toString() }) }, 'Stripe');

  async function paypal(route, options = {}) {
    const auth = await call(paypalBase + '/v1/oauth2/token', { method: 'POST', body: 'grant_type=client_credentials',
      headers: { Authorization: 'Basic ' + Buffer.from(`${paypalId}:${paypalSecret}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' } }, 'PayPal');
    return call(paypalBase + route, { ...options, headers: { Authorization: `Bearer ${auth.access_token}`, 'Content-Type': 'application/json', ...options.headers } }, 'PayPal');
  }

  const pawapay = (route, body) => call(pawaBase + route, { method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${pawaToken}`, ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { body: JSON.stringify(body) }) }, 'PawaPay');

  // ---------- créditer ----------
  const receipt = (email, o) => {
    if (!email || !mail.ready()) return;
    mail.send(email, 'Votre achat sur FideliA Studio AI',
      `Merci pour votre achat.\n\n${o.label}\nMontant : ${asText(o.amount, o.currency)} ${o.currency}\nMoyen : ${METHOD[o.moyen]}\nRéférence : ${o.ref}\nTVA non applicable.\n\nVous pouvez vous rétracter pendant ${WITHDRAW_DAYS} jours depuis « Mon compte ».`)
      .catch(e => console.error('Reçu', e.message));
  };
  async function emailOf(userId) {
    const rows = await comptes.call(`/rest/v1/profils?id=eq.${userId}&select=email`);
    return rows?.[0]?.email;
  }
  // la référence est unique dans la base : rejouer un même paiement ne change rien
  async function credit(o) {
    const reference = `${o.moyen}:${o.ref}`;
    if (o.pack === 'pro') {
      const balance = await comptes.call('/rest/v1/rpc/abonnement', { method: 'POST', body: { p_user: o.user, p_credits: PRO.credits, p_plafond: PRO.plafond, p_jours: PRO.jours, p_reference: reference } });
      if (balance === null) return console.error('Abonnement payé pour un compte introuvable', o.ref);
    }
    await comptes.call('/rest/v1/rpc/vente', { method: 'POST', body: { p_user: o.user, p_montant: o.amount, p_devise: o.currency, p_moyen: METHOD[o.moyen], p_credits: o.pack === 'pro' ? 0 : PACKS[o.pack].credits, p_note: o.label, p_reference: reference } });
    comptes.forget(o.user);
    let entry = db.orders.find(x => x.moyen === o.moyen && x.ref === o.ref);
    if (!entry) db.orders.push(entry = o);
    if (entry.status === 'payé') return;
    Object.assign(entry, o, { status: 'payé', paid: new Date().toISOString() });
    save();
    receipt(await emailOf(o.user).catch(() => null), entry);
  }

  // ---------- commander ----------
  const recent = new Map();
  function throttle(key, max) {
    const now = Date.now(), list = (recent.get(key) || []).filter(t => now - t < 15 * 60e3);
    if (list.length >= max) throw fail('Trop de demandes de paiement. Réessayez dans 15 minutes.', 429);
    list.push(now); recent.set(key, list);
  }

  async function order({ moyen, pack, accord, pays, operateur, telephone }) {
    const u = comptes.current();
    if (!u) throw fail('Connectez-vous pour acheter.', 401);
    if (!Object.hasOwn(METHOD, moyen) || !usable(moyen)) throw fail('Ce moyen de paiement n’est pas disponible.');
    if (accord !== true) throw fail('Cochez la case d’acceptation des conditions de vente.');
    const pro = pack === 'pro';
    if (!pro && !Object.hasOwn(PACKS, pack)) throw fail('Pack inconnu.');
    if (pro && moyen !== 'stripe') throw fail('L’abonnement Pro se paie par carte bancaire.');
    if (pro && db.subs[u.id] && !db.subs[u.id].ended) throw fail('Vous avez déjà un abonnement Pro.');
    throttle(`${u.id}:${moyen}`, moyen === 'pawapay' ? 5 : 15);

    const eur = pro ? PRO.eur : PACKS[pack].eur, credits = pro ? PRO.credits : PACKS[pack].credits;
    const label = pro ? `Abonnement Pro : ${credits} crédits par mois` : `Pack de ${credits} crédits`;
    const base = { moyen, pack, label, user: u.id, amount: eur, currency: 'EUR', status: 'en attente', created: new Date().toISOString(), accord: new Date().toISOString() };
    const remember = o => {
      // les commandes abandonnées depuis plus de 30 jours sont oubliées
      db.orders = db.orders.filter(x => x.status === 'payé' || Date.now() - Date.parse(x.created) < 30 * 86400e3);
      db.orders.push(o); save();
    };

    if (moyen === 'stripe') {
      const meta = { fidelia_user: u.id, fidelia_pack: pack };
      const session = await stripe('/v1/checkout/sessions', {
        mode: pro ? 'subscription' : 'payment', customer_email: u.email, client_reference_id: u.id, metadata: meta,
        ...(pro ? { subscription_data: { metadata: meta } } : { payment_intent_data: { metadata: meta } }),
        line_items: { 0: { quantity: 1, price_data: { currency: 'eur', unit_amount: eur * 100, product_data: { name: `FideliA Studio AI · ${label}` }, ...(pro && { recurring: { interval: 'month' } }) } } },
        success_url: `${comptes.site}/?paiement=stripe&ref={CHECKOUT_SESSION_ID}`, cancel_url: `${comptes.site}/?paiement=annule`,
      });
      if (!pro) remember({ ...base, ref: session.id });
      return { url: session.url };
    }
    if (moyen === 'paypal') {
      const created = await paypal('/v2/checkout/orders', { method: 'POST', body: JSON.stringify({ intent: 'CAPTURE',
        purchase_units: [{ custom_id: `fidelia:${u.id}`, description: `FideliA Studio AI - ${credits} crédits`, amount: { currency_code: 'EUR', value: eur.toFixed(2) } }],
        payment_source: { paypal: { experience_context: { brand_name: 'FideliA Studio AI', user_action: 'PAY_NOW', shipping_preference: 'NO_SHIPPING', return_url: `${comptes.site}/?paiement=paypal`, cancel_url: `${comptes.site}/?paiement=annule` } } } }) });
      const url = created.links?.find(l => l.rel === 'payer-action' || l.rel === 'approve')?.href;
      if (!created.id || !url) throw fail('PayPal n’a pas ouvert le paiement.', 502);
      remember({ ...base, ref: created.id });
      return { url };
    }
    // Mobile Money : le client valide avec son code sur son téléphone
    const country = Object.hasOwn(COUNTRIES, pays) ? COUNTRIES[pays] : null;
    const currency = country?.[1], amount = country && money(eur, currency);
    if (!amount) throw fail('Pays non pris en charge.');
    if (!Object.hasOwn(country[3], operateur)) throw fail('Choisissez votre opérateur.');
    let phone = String(telephone || '').replace(/[\s.()+-]/g, '').replace(/^00/, '');
    if (!phone.startsWith(country[2])) phone = country[2] + phone;
    if (!/^\d{10,15}$/.test(phone)) throw fail('Numéro de téléphone non valable.');
    const ref = crypto.randomUUID();
    const o = { ...base, ref, amount, currency };
    remember(o); // noté avant l'envoi : une réponse perdue reste vérifiable
    const out = await pawapay('/deposits', { depositId: ref, amount: asText(amount, currency), currency, correspondent: operateur, country: pays,
      payer: { type: 'MSISDN', address: { value: phone } }, customerTimestamp: new Date().toISOString(), statementDescription: 'FideliA credits' });
    if (out?.status !== 'ACCEPTED') {
      o.status = 'échoué'; save();
      throw fail(out?.rejectionReason?.rejectionMessage ? `Paiement refusé : ${String(out.rejectionReason.rejectionMessage).slice(0, 120)}` : 'Paiement refusé par l’opérateur.');
    }
    return { ref, attente: true, montant: asText(amount, currency), devise: currency };
  }

  // ---------- vérifier chez le prestataire ----------
  async function checkStripe(sessionId) {
    const s = await stripe(`/v1/checkout/sessions/${sessionId}`);
    const user = s.metadata?.fidelia_user, pack = s.metadata?.fidelia_pack;
    if (!comptes.UUID.test(user || '')) return null; // paiement d'un autre produit du même compte Stripe
    if (s.mode === 'subscription') {
      if (s.status !== 'complete' || !s.subscription) return { user, status: 'en attente' };
      const sub = await stripe(`/v1/subscriptions/${s.subscription}`);
      if (sub.latest_invoice) await invoicePaid(await stripe(`/v1/invoices/${typeof sub.latest_invoice === 'string' ? sub.latest_invoice : sub.latest_invoice.id}`));
      return { user, status: 'payé' };
    }
    if (s.payment_status !== 'paid') return { user, status: 'en attente' };
    if (!Object.hasOwn(PACKS, pack) || s.currency !== 'eur' || s.amount_total !== PACKS[pack].eur * 100) { console.error('Stripe : montant incohérent', sessionId); return { user, status: 'échoué' }; }
    await credit({ moyen: 'stripe', ref: s.id, user, pack, label: `Pack de ${PACKS[pack].credits} crédits`, amount: PACKS[pack].eur, currency: 'EUR', intent: s.payment_intent });
    return { user, status: 'payé' };
  }

  async function invoicePaid(invoice) {
    const details = invoice.parent?.subscription_details || invoice.subscription_details;
    const subId = invoice.subscription || details?.subscription;
    if (!subId || invoice.status !== 'paid') return;
    const sub = await stripe(`/v1/subscriptions/${typeof subId === 'string' ? subId : subId.id}`);
    const user = sub.metadata?.fidelia_user;
    if (!comptes.UUID.test(user || '') || sub.metadata?.fidelia_pack !== 'pro') return;
    if (invoice.currency !== 'eur' || invoice.amount_paid < PRO.eur * 100) return console.error('Stripe : facture incohérente', invoice.id);
    db.subs[user] = { id: sub.id, ending: !!sub.cancel_at_period_end }; save();
    await credit({ moyen: 'stripe', ref: invoice.id, user, pack: 'pro', label: `Abonnement Pro : ${PRO.credits} crédits`, amount: PRO.eur, currency: 'EUR', created: new Date().toISOString() });
  }

  async function checkPaypal(o) {
    let result;
    try {
      result = await paypal(`/v2/checkout/orders/${o.ref}`);
      if (result.status === 'APPROVED') {
        const unit = result.purchase_units?.[0];
        if (unit?.amount?.value !== PACKS[o.pack].eur.toFixed(2) || unit.amount.currency_code !== 'EUR') return 'échoué';
        result = await paypal(`/v2/checkout/orders/${o.ref}/capture`, { method: 'POST', body: '{}', headers: { 'PayPal-Request-Id': o.ref } });
        if (result.status === 'COMPLETED') result = await paypal(`/v2/checkout/orders/${o.ref}`);
      }
    } catch (e) { if (e.upstream === 422) return 'échoué'; throw e; }
    if (result.status !== 'COMPLETED') return 'en attente';
    const capture = result.purchase_units?.[0]?.payments?.captures?.[0];
    if (capture?.status !== 'COMPLETED') return capture?.status === 'DECLINED' ? 'échoué' : 'en attente';
    if (capture.amount?.currency_code !== 'EUR' || capture.amount.value !== PACKS[o.pack].eur.toFixed(2)) { console.error('PayPal : montant incohérent', o.ref); return 'échoué'; }
    await credit({ ...o, capture: capture.id });
    return 'payé';
  }

  async function checkPawapay(o) {
    const list = await pawapay(`/deposits/${o.ref}`);
    const d = Array.isArray(list) ? list.find(x => x.depositId === o.ref) : null;
    if (!d) return 'en attente';
    if (d.status === 'FAILED') return 'échoué';
    if (d.status !== 'COMPLETED') return 'en attente';
    if (d.currency !== o.currency || !(Number(d.depositedAmount || d.requestedAmount) >= o.amount)) { console.error('PawaPay : montant incohérent', o.ref); return 'échoué'; }
    await credit(o);
    return 'payé';
  }

  const running = new Map(); // une seule vérification à la fois par commande
  function check(o) {
    if (o.status !== 'en attente') return Promise.resolve(o.status);
    let job = running.get(o.ref);
    if (!job) {
      job = (async () => {
        const status = o.moyen === 'paypal' ? await checkPaypal(o) : o.moyen === 'pawapay' ? await checkPawapay(o) : (await checkStripe(o.ref))?.status || 'en attente';
        if (status === 'échoué') { o.status = status; save(); }
        return status;
      })().finally(() => running.delete(o.ref));
      running.set(o.ref, job);
    }
    return job;
  }

  async function verify({ ref }) {
    const u = comptes.current();
    ref = String(ref || '');
    const o = db.orders.find(x => x.ref === ref);
    if (o) {
      if (!u || o.user !== u.id) throw fail('Paiement inconnu.', 404);
      return { statut: await check(o) };
    }
    // abonnement : la commande n'est connue que de Stripe
    if (u && enabled.stripe && /^cs_[A-Za-z0-9_]{10,200}$/.test(ref)) {
      const out = await checkStripe(ref);
      if (out?.user === u.id) return { statut: out.status };
    }
    throw fail('Paiement inconnu.', 404);
  }

  // Application fermée avant la confirmation (Mobile Money, ou retour de PayPal perdu) : rattrapé ici
  const HOURS = { pawapay: 48, paypal: 3 };
  if ((enabled.pawapay || enabled.paypal) && comptes.enabled) setInterval(async () => {
    for (const o of db.orders.filter(x => enabled[x.moyen] && x.status === 'en attente' && Date.now() - Date.parse(x.created) < (HOURS[x.moyen] || 0) * 3600e3)) {
      try { await check(o); } catch (e) { console.error(METHOD[o.moyen], e.message); }
    }
  }, 60000).unref();

  // ---------- annonces de Stripe (signées) ----------
  async function webhook(req, res) {
    const reply = (status, text) => { res.writeHead(status, { 'Content-Type': 'text/plain' }); res.end(text); };
    if (!enabled.stripe || !comptes.enabled) return reply(404, 'Introuvable');
    const chunks = []; let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > 1e6) return reply(413, 'Trop long'); chunks.push(chunk); }
    const raw = Buffer.concat(chunks).toString('utf8');
    const parts = String(req.headers['stripe-signature'] || '').split(',').map(p => p.split('='));
    const time = parts.find(([k]) => k === 't')?.[1];
    const expected = crypto.createHmac('sha256', stripeHook).update(`${time}.${raw}`).digest();
    const valid = time && Math.abs(Date.now() / 1000 - Number(time)) < 300 && parts.some(([k, v]) => {
      const given = k === 'v1' ? Buffer.from(v || '', 'hex') : null;
      return given && given.length === expected.length && crypto.timingSafeEqual(given, expected);
    });
    if (!valid) return reply(400, 'Signature refusée');
    try {
      const event = JSON.parse(raw), object = event.data?.object || {};
      if (['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type) && object.metadata?.fidelia_user && object.mode === 'payment') await checkStripe(object.id);
      else if (event.type === 'invoice.paid') await invoicePaid(object);
      else if (['customer.subscription.updated', 'customer.subscription.deleted'].includes(event.type)) {
        const user = object.metadata?.fidelia_user;
        if (db.subs[user]?.id === object.id) {
          Object.assign(db.subs[user], { ending: !!object.cancel_at_period_end, ended: event.type.endsWith('deleted') });
          save();
        }
      }
      reply(200, 'ok');
    } catch (e) { console.error('Annonce Stripe', e.message); reply(500, 'à renvoyer'); }
  }

  // ---------- abonnement et rétractation ----------
  async function cancel() {
    const u = comptes.current(), sub = u && db.subs[u.id];
    if (!sub || sub.ended) throw fail('Aucun abonnement en cours.');
    await stripe(`/v1/subscriptions/${sub.id}`, { cancel_at_period_end: true });
    sub.ending = true; save();
    return { ok: true };
  }
  // compte supprimé : plus aucun prélèvement
  async function closeAccount(userId) {
    const sub = db.subs[userId];
    if (!sub || sub.ended || !enabled.stripe) return;
    try { await call(`${stripeBase}/v1/subscriptions/${sub.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${stripeKey}` } }, 'Stripe'); }
    catch (e) { if (e.upstream !== 404) throw fail('L’abonnement n’a pas pu être arrêté. Réessayez dans un instant.', 503); }
    sub.ended = true; save();
  }

  const mineRecent = userId => db.orders.filter(o => o.user === userId && o.status === 'payé' && Date.now() - Date.parse(o.paid) < WITHDRAW_DAYS * 86400e3);
  async function withdraw({ ref }) {
    const u = comptes.current();
    const o = u && mineRecent(u.id).find(x => x.ref === ref);
    if (!o) throw fail('Achat introuvable ou délai de 14 jours dépassé.', 404);
    if (db.withdrawals.some(w => w.ref === o.ref)) throw fail('Votre demande est déjà enregistrée.');
    db.withdrawals.push({ ref: o.ref, user: u.id, email: u.email, label: o.label, amount: o.amount, currency: o.currency, moyen: METHOD[o.moyen], bought: o.paid, asked: new Date().toISOString(), done: null });
    save();
    if (o.pack === 'pro' && db.subs[u.id] && !db.subs[u.id].ended) await cancel().catch(e => console.error('Résiliation', e.message));
    if (mail.ready()) {
      const text = `Demande de rétractation enregistrée.\n\n${o.label}, ${asText(o.amount, o.currency)} ${o.currency}, acheté le ${new Date(o.paid).toLocaleDateString('fr-FR')}.\nRéférence : ${o.ref}\nLe remboursement intervient au plus tard sous 14 jours.`;
      mail.send(u.email, 'Votre demande de rétractation', text).catch(e => console.error('E-mail', e.message));
      if (env.ADMIN_EMAIL) mail.send(env.ADMIN_EMAIL, 'Rétractation à rembourser', `${u.email}\n${text}`).catch(e => console.error('E-mail', e.message));
    }
    return { ok: true };
  }
  function withdrawalDone({ ref }) {
    const w = db.withdrawals.find(x => x.ref === ref);
    if (!w) throw fail('Demande introuvable.', 404);
    w.done = new Date().toISOString(); save();
    return { ok: true };
  }

  // ce que l'écran « Mon compte » affiche
  function offer() {
    const u = comptes.current();
    const methods = Object.keys(METHOD).filter(usable);
    const countries = !usable('pawapay') ? [] : Object.entries(COUNTRIES).filter(([, c]) => money(5, c[1])).map(([code, [name, currency, prefix, operators]]) => ({
      code, name, currency, prefix, operators, prices: Object.fromEntries(Object.entries(PACKS).map(([k, p]) => [k, asText(money(p.eur, currency), currency)])) }));
    const sub = db.subs[u.id];
    return { methods, ouvert: open, test: methods.filter(m => test[m]), packs: PACKS, pro: PRO, countries,
      abonnement: sub && !sub.ended ? { resilie: !!sub.ending } : null,
      achats: mineRecent(u.id).map(o => ({ ref: o.ref, label: o.label, amount: asText(o.amount, o.currency), currency: o.currency, date: o.paid, demande: db.withdrawals.some(w => w.ref === o.ref) })) };
  }

  return { enabled, salesOpen: () => open && Object.values(enabled).some(Boolean), offer, order, verify, webhook, cancel, closeAccount, withdraw, withdrawalDone, withdrawals: () => ({ withdrawals: [...db.withdrawals].reverse() }) };
};
module.exports.PACKS = PACKS;
module.exports.PRO = PRO;
