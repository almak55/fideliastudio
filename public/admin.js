// Écrans du tableau de bord administrateur.
const $ = id => document.getElementById(id);
function el(tag, props = {}, ...children) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children.filter(c => c !== null && c !== undefined && c !== false)); return e;
}
async function api(url, body) {
  const r = await fetch(url, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .catch(() => { throw new Error('Connexion au serveur perdue, réessayez.'); });
  if (r.status === 401) location.href = '/connexion';
  const data = await r.json().catch(() => { throw new Error(`Le serveur ne répond pas (code ${r.status}).`); });
  if (!r.ok) throw new Error(data.error);
  return data;
}
let timer;
function say(text) { const m = $('msg'); m.textContent = text; m.hidden = false; clearTimeout(timer); timer = setTimeout(() => { m.hidden = true; }, 6000); }
// référence unique : un double envoi n'est compté qu'une fois
const ref = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const number = n => Number(n).toLocaleString('fr-FR');
const date = d => d ? new Date(d).toLocaleDateString('fr-FR') : 'jamais';
const dollars = v => `${v.toFixed(2)} $`;

const button = (text, onclick, className = '') => el('button', { type: 'button', textContent: text, className, onclick });
// bouton d'action : désactivé pendant l'envoi, l'erreur s'affiche
const action = (text, work, className = '') => {
  const b = button(text, async () => { b.disabled = true; try { await work(); } catch (e) { say(e.message); } b.disabled = false; }, className);
  return b;
};
const card = (title, ...children) => el('section', {}, title ? el('h2', { textContent: title }) : null, ...children);
const muted = textContent => el('p', { className: 'muted', textContent });
const field = (label, input) => el('label', { className: 'field' }, label, input);
const tick = (label, checked, onchange) => { const i = el('input', { type: 'checkbox', checked, onchange }); return el('label', { className: 'tick' }, i, el('span', { textContent: label })); };
const select = (options, value) => { const s = el('select', {}, ...options.map(([v, t]) => el('option', { value: v, textContent: t }))); if (value !== undefined) s.value = value; return s; };
const input = (props = {}) => el('input', { type: 'text', ...props });
const tile = (value, label) => el('div', { className: 'tile' }, el('b', { textContent: value }), el('span', { textContent: label }));
const line = (left, right) => el('div', { className: 'line' }, el('span', { textContent: left }), el('b', { textContent: right }));

const NAMES = { video: 'Vidéos', photo: 'Photos', voix: 'Voix', musique: 'Chansons', montages: 'Films et clips', soustitres: 'Transcriptions', importes: 'Fichiers importés' };

// ---------- vue d'ensemble ----------
async function overview() {
  const d = await api('/api/admin/tableau'), c = d.comptes;
  const sold = Object.entries(d.ventes30).map(([devise, v]) => `${number(v)} ${devise === 'EUR' ? '€' : devise === 'USD' ? '$' : 'FCFA'}`).join(' · ') || '0 €';
  return [
    card('Clients', el('div', { className: 'tiles' }, tile(c.total, 'comptes'), tile(c.nouveaux7, 'nouveaux (7 j)'), tile(c.actifs1, 'actifs (24 h)'), tile(c.actifs7, 'actifs (7 j)'),
      tile(c.actifs30, 'actifs (30 j)'), tile(c.pro, 'abonnés Pro'), tile(c.suspendus, 'suspendus'), tile(number(c.credits), 'crédits non utilisés'))),
    card('Argent', el('div', { className: 'tiles' }, tile(sold, 'ventes saisies (30 j)'), tile(dollars(d.depenses.jour), 'dépense moteurs aujourd’hui'),
      tile(dollars(d.depenses.semaine), 'dépense (7 j)'), tile(dollars(d.depenses.mois), 'dépense (30 j)')), muted('La dépense comprend vos propres créations. Les factures de chaque fournisseur font foi.')),
    card('Créations sur 30 jours', ...(Object.keys(d.creations).length ? Object.entries(d.creations).map(([k, v]) => line(NAMES[k] || k, v)) : [muted('Aucune pour le moment.')])),
  ];
}

// ---------- comptes ----------
let opened = null;
async function accounts() {
  const [{ accounts: all }, settings] = await Promise.all([api('/api/admin/comptes'), api('/api/admin/reglages')]);
  const search = input({ type: 'search', placeholder: 'Rechercher une adresse e-mail', className: 'grow' });
  search.setAttribute('aria-label', 'Rechercher une adresse e-mail');
  const list = el('div');
  const draw = () => {
    const q = search.value.trim().toLowerCase(), found = all.filter(a => a.email.toLowerCase().includes(q));
    list.replaceChildren(...found.slice(0, 100).map(a => row(a, settings)), found.length > 100 ? muted('Affinez la recherche : seuls les 100 premiers sont affichés.') : '', found.length ? '' : muted('Aucun compte.'));
  };
  search.oninput = draw; draw();
  return [card(`Comptes (${all.length})`, el('div', { className: 'row' }, search), list)];
}
const isPro = a => a.pro_jusquau && Date.parse(a.pro_jusquau) > Date.now();
function row(a, settings) {
  const detail = el('div', { className: 'detail', hidden: true });
  const head = button('', async () => {
    detail.hidden = !detail.hidden; opened = detail.hidden ? null : a.id;
    if (!detail.hidden) await fill(detail, a, settings).catch(e => say(e.message));
  });
  head.append(el('span', {}, a.email, a.vous ? el('i', { className: 'badge', textContent: 'vous' }) : null, isPro(a) ? el('i', { className: 'badge', textContent: 'Pro' }) : null,
    a.bloque ? el('i', { className: 'badge', textContent: 'suspendu' }) : null), el('b', { textContent: a.vous ? '' : `${number(a.credits)} cr.` }));
  if (opened === a.id) { detail.hidden = false; fill(detail, a, settings).catch(e => say(e.message)); }
  return el('div', { className: 'account' }, head, detail);
}
async function fill(box, a, settings) {
  const info = muted(`Inscrit le ${date(a.cree_le)} · dernière visite : ${date(a.vu_le)} · ${a.creations} création(s) · nouveautés par e-mail : ${a.nouveautes ? 'oui' : 'non'}${isPro(a) ? ` · Pro jusqu’au ${date(a.pro_jusquau)}` : ''}`);
  if (a.vous) return box.replaceChildren(info, muted('Votre compte : accès complet, sans débit.'));
  const reload = async text => { say(text); await show('comptes'); };

  const amount = input({ type: 'number', inputMode: 'numeric', placeholder: '+100 ou -100' }), reason = input({ placeholder: 'Motif (facultatif)', className: 'grow' });
  const credits = field('Ajouter ou retirer des crédits', el('div', { className: 'row' }, amount, reason, action('Valider', async () => {
    const n = Number(amount.value);
    if (!Number.isInteger(n) || !n) throw new Error('Indiquez un nombre de crédits.');
    if (!confirm(`${n > 0 ? 'Ajouter' : 'Retirer'} ${Math.abs(n)} crédits ${n > 0 ? 'à' : 'de'} ${a.email} ?`)) return;
    await api('/api/admin/credits', { id: a.id, amount: n, reason: reason.value, ref: ref() }); await reload('Solde mis à jour.');
  }, 'gold')));

  const money = input({ type: 'number', inputMode: 'decimal', placeholder: 'Montant', step: 'any' }), currency = select([['EUR', '€'], ['XAF', 'FCFA'], ['USD', '$']]);
  const method = select(settings.methods.map(m => [m, m])), bought = input({ type: 'number', inputMode: 'numeric', placeholder: 'Crédits achetés' });
  const sale = field('Enregistrer un paiement reçu', el('div', { className: 'row' }, money, currency, method, bought, action('Enregistrer', async () => {
    const n = Number(bought.value), v = Number(money.value);
    if (!money.value || !Number.isInteger(n) || n < 0) throw new Error('Indiquez le montant et le nombre de crédits.');
    if (!confirm(`Paiement de ${v} ${currency.value} (${method.value}) par ${a.email} : ${n} crédits. Confirmer ?`)) return;
    await api('/api/admin/vente', { id: a.id, amount: v, currency: currency.value, method: method.value, credits: n, ref: ref() }); await reload('Paiement enregistré.');
  }, 'gold')));

  const actions = el('div', { className: 'row' },
    action(isPro(a) ? 'Prolonger Pro d’un mois' : 'Activer Pro (1 mois)', async () => {
      if (!confirm(`Activer un mois d’abonnement Pro pour ${a.email} ? (750 crédits, report plafonné à 1 500)`)) return;
      await api('/api/admin/abonnement', { id: a.id, action: 'activer', ref: ref() }); await reload('Abonnement activé.');
    }),
    isPro(a) ? action('Arrêter Pro', async () => { if (!confirm('Arrêter l’abonnement ? Les crédits déjà donnés restent.')) return; await api('/api/admin/abonnement', { id: a.id, action: 'arreter' }); await reload('Abonnement arrêté.'); }) : null,
    action(a.bloque ? 'Réactiver' : 'Suspendre', async () => {
      if (!a.bloque && !confirm(`Suspendre ${a.email} ?`)) return;
      await api('/api/admin/bloquer', { id: a.id, blocked: !a.bloque }); await reload(a.bloque ? 'Compte réactivé.' : 'Compte suspendu.');
    }, a.bloque ? '' : 'danger'),
    action('Supprimer', async () => {
      const word = prompt(`Suppression définitive de ${a.email} (compte, fichiers, crédits). Écrivez SUPPRIMER :`);
      if (word === null) return;
      await api('/api/admin/supprimer', { id: a.id, confirm: word.trim().toUpperCase() }); opened = null; await reload('Compte supprimé.');
    }, 'danger'));

  const past = el('div', {}, muted('Chargement de l’historique…'));
  box.replaceChildren(info, credits, sale, actions, past);
  const { movements } = await api('/api/admin/historique?id=' + a.id);
  past.replaceChildren(el('h2', { textContent: 'Historique' }), ...(movements.length ? movements.map(m => line(`${date(m.cree_le)} · ${m.motif}`, (m.montant > 0 ? '+' : '') + m.montant)) : [muted('Aucun mouvement.')]));
}

// ---------- ventes ----------
async function sales() {
  const [{ sales: all }, { accounts: people }, { withdrawals }] = await Promise.all([api('/api/admin/ventes'), api('/api/admin/comptes'), api('/api/admin/retractations')]);
  const money = (v, devise) => `${number(v)} ${devise === 'EUR' ? '€' : devise === 'USD' ? '$' : devise === 'XAF' || devise === 'XOF' ? 'FCFA' : devise}`;
  const email = new Map(people.map(a => [a.id, a.email]));
  return [card('Paiements enregistrés', ...(all.length ? all.map(v => line(`${date(v.cree_le)} · ${email.get(v.user_id) || 'compte supprimé'} · ${v.moyen} · ${v.credits} crédits`,
    money(v.montant, v.devise))) : [muted('Aucun paiement. Ouvrez un compte pour en enregistrer un.')])),
    card('Rétractations', muted('Remboursez chez le prestataire (Stripe, PayPal ou PawaPay), retirez les crédits non utilisés dans le compte, puis marquez la demande traitée.'),
      ...(withdrawals.length ? withdrawals.map(w => el('div', { className: 'account' },
        line(`${date(w.asked)} · ${w.email} · ${w.label} · ${w.moyen}`, money(w.amount, w.currency)), muted(`Référence : ${w.ref}`),
        w.done ? muted(`Traitée le ${date(w.done)}`) : action('Marquer traitée', async () => { await api('/api/admin/retractation', { ref: w.ref }); await show('ventes'); }))) : [muted('Aucune demande.')]))];
}

// ---------- messages ----------
async function messages() {
  const [data, settings] = await Promise.all([api('/api/admin/campagnes'), api('/api/admin/reglages')]);
  const banner = input({ value: settings.annonce, maxLength: 300, placeholder: 'Exemple : nouveau, le sous-titrage est disponible !' });
  banner.setAttribute('aria-label', 'Annonce dans l’application');
  const announce = card('Annonce dans l’application', muted('Affichée en haut de l’application pour tous. Laissez vide pour la retirer.'), el('div', { className: 'stack' }, banner,
    action('Publier l’annonce', async () => { await api('/api/admin/reglages', { annonce: banner.value }); say(banner.value.trim() ? 'Annonce affichée.' : 'Annonce retirée.'); }, 'gold')));

  const subject = input({ maxLength: 150 }), text = el('textarea', { maxLength: 5000 }), group = select(Object.entries(data.segments));
  let service = false;
  const count = muted('');
  const update = async () => { try { count.textContent = `${(await api('/api/admin/campagne/apercu', { segment: group.value, service })).count} destinataire(s)`; } catch (e) { count.textContent = e.message; } };
  group.onchange = update; update();
  const body = () => ({ subject: subject.value, text: text.value, segment: group.value, service });
  const mail = card('E-mail aux clients',
    data.ready ? muted(`Envoyés aujourd’hui : ${data.sentToday} / ${data.perDay}.`) : muted('Pas encore actif : ajoutez BREVO_API_KEY et MAIL_FROM dans Render.'),
    el('div', { className: 'stack' }, field('Objet', subject), field('Message', text), field('Destinataires', group),
      tick('Message de service (information importante, sans publicité) : envoyé même sans accord pour les nouveautés', false, e => { service = e.target.checked; update(); }), count,
      el('div', { className: 'row' }, action('M’envoyer un essai', async () => { await api('/api/admin/campagne/essai', body()); say('Essai envoyé à votre adresse.'); }),
        action('Envoyer', async () => {
          await update();
          if (!confirm(`Envoyer « ${subject.value} » à ${count.textContent} ?`)) return;
          await api('/api/admin/campagne', body()); say('Envoi lancé.'); await show('messages');
        }, 'gold'))));

  const step = (c, what) => async () => { await api('/api/admin/campagne/action', { id: c.id, action: what }); await show('messages'); };
  const past = card('Envois', ...(data.campaigns.length ? data.campaigns.map(c => el('div', { className: 'account' },
    line(`${date(c.created)} · ${c.subject}`, c.status),
    muted(`${data.segments[c.segment]} · ${c.sent} envoyé(s) sur ${c.total}${c.failed ? ` · ${c.failed} refusé(s)` : ''}${c.error ? ` · ${c.error}` : ''}`),
    ['en cours', 'en pause'].includes(c.status) ? el('div', { className: 'row' }, c.status === 'en cours' ? action('Pause', step(c, 'pause')) : action('Reprendre', step(c, 'reprendre')),
      action('Annuler', step(c, 'annuler'), 'danger')) : null)) : [muted('Aucun envoi.')]),
    button('Actualiser', () => show('messages')));
  return [announce, mail, past];
}

// ---------- réglages ----------
async function configuration() {
  const s = await api('/api/admin/reglages');
  const save = async (change, text) => { await api('/api/admin/reglages', change); say(text); };
  const message = input({ value: s.message, maxLength: 300, placeholder: 'Retour prévu à 18 h.' });
  const maintenance = card('Maintenance', muted(s.maintenance ? 'Activée : les clients voient la page de maintenance. Vous gardez l’accès.' : 'Désactivée : l’application est ouverte.'),
    el('div', { className: 'stack' }, field('Message affiché aux clients', message),
      action(s.maintenance ? 'Rouvrir l’application' : 'Mettre en maintenance', async () => {
        if (!s.maintenance && !confirm('Fermer l’application aux clients ?')) return;
        await save({ maintenance: !s.maintenance, message: message.value }, s.maintenance ? 'Application rouverte.' : 'Maintenance activée.'); await show('reglages');
      }, s.maintenance ? 'gold' : 'danger')));

  const open = new Set(Object.keys(s.features).filter(f => !s.fermees.includes(f)));
  const features = card('Fonctions ouvertes aux clients', ...Object.entries(s.features).map(([key, label]) => tick(label, open.has(key), async e => {
    e.target.checked ? open.add(key) : open.delete(key);
    try { await save({ fermees: Object.keys(s.features).filter(f => !open.has(f)) }, `${label} : ${e.target.checked ? 'ouvert' : 'fermé'}.`); } catch (err) { say(err.message); }
  })), tick('Nouvelles inscriptions', s.inscriptions, async e => { try { await save({ inscriptions: e.target.checked }, e.target.checked ? 'Inscriptions ouvertes.' : 'Inscriptions fermées.'); } catch (err) { say(err.message); } }));

  const num = v => input({ type: 'number', inputMode: 'decimal', min: 0, step: 'any', value: v ?? '', placeholder: 'Par défaut' });
  const welcome = num(s.bienvenue), cap = num(s.plafondJour), quota = num(s.quotaClientMo);
  const limits = card('Limites', el('div', { className: 'stack' }, field('Crédits offerts à l’inscription (par défaut : 0)', welcome),
    field('Plafond de dépense par jour, tous comptes, en $', cap), field('Espace d’import par client, en Mo (par défaut : 100)', quota),
    action('Enregistrer', () => save({ bienvenue: welcome.value, plafondJour: cap.value, quotaClientMo: quota.value }, 'Limites enregistrées.'), 'gold')));
  return [maintenance, features, limits];
}

// ---------- consommation par service d'IA ----------
const BILLING = { xai: 'https://console.x.ai', openai: 'https://platform.openai.com/settings/organization/billing', gemini: 'https://aistudio.google.com',
  elevenlabs: 'https://elevenlabs.io/app/subscription', ace: 'https://acemusic.ai', fal: 'https://fal.ai/dashboard/billing' };
const spend = v => `${dollars(v)} · ${number(Math.max(0, Math.ceil(v * 100 - 1e-6)))} cr.`;
async function consumption(data) {
  const d = data || await api('/api/admin/conso');
  const redraw = r => { $('view').replaceChildren(...render(r)); };
  const send = async (body, text) => { redraw(await api('/api/admin/conso', body)); say(text); };
  function service(s) {
    const amount = input({ inputMode: 'decimal', placeholder: 'Montant en $', className: 'grow' });
    amount.setAttribute('aria-label', `Montant en dollars pour ${s.nom}`);
    return card(s.nom,
      s.bas ? el('p', { className: 'alert', textContent: `⚠️ Solde bas : environ ${dollars(s.solde)}. Pensez à recharger.` }) : null,
      el('div', { className: 'tiles' }, tile(s.solde === null ? '—' : dollars(s.solde), s.solde === null ? 'solde non renseigné' : `solde estimé (noté le ${date(s.depuis)})`), tile(dollars(s.mois), 'dépense (30 j)')),
      line('Aujourd’hui', spend(s.jour)), line('7 jours', spend(s.semaine)), line('30 jours', spend(s.mois)),
      line('Appels (30 j)', `${number(s.appels)}${s.textes ? ` dont ${number(s.textes)} de texte` : ''}`), line('Appels refusés (30 j)', number(s.refus)),
      el('div', { className: 'row', style: 'margin-top:10px' }, amount,
        action('C’est mon solde', () => send({ service: s.id, mode: 'solde', montant: amount.value }, 'Solde noté.')),
        action('J’ai rechargé', () => send({ service: s.id, mode: 'recharge', montant: amount.value }, 'Recharge ajoutée.'), 'gold')),
      el('p', { className: 'muted' }, el('a', { href: BILLING[s.id], target: '_blank', rel: 'noopener', textContent: 'Voir le solde réel chez le fournisseur' })));
  }
  function quota(q) {
    if (q.absent) return null;
    if (q.erreur) return card('Abonnement ElevenLabs (chiffres réels)', muted(q.erreur));
    return card('Abonnement ElevenLabs (chiffres réels)', line('Offre', q.offre || '—'), line('Utilisés', `${number(q.utilises)} / ${number(q.limite)}`),
      line('Restants', number(Math.max(0, q.limite - q.utilises))), q.renouvellement ? line('Renouvellement', date(q.renouvellement)) : null);
  }
  function render(r) {
    const total = k => r.services.reduce((t, s) => t + s[k], 0);
    const threshold = input({ inputMode: 'decimal', value: r.seuil, className: 'grow' });
    threshold.setAttribute('aria-label', 'Seuil d’alerte en dollars');
    return [
      card('Tous les services', el('div', { className: 'tiles' }, tile(dollars(total('jour')), 'aujourd’hui'), tile(dollars(total('semaine')), '7 jours'), tile(dollars(total('mois')), '30 jours')),
        muted(`Montants calculés par l’application : la facture de chaque fournisseur fait foi. Les appels de texte (Agent, aides à la rédaction) sont comptés sans montant. ${r.depuis ? `Appels comptés depuis le ${date(r.depuis)}.` : 'Les appels sont comptés à partir d’aujourd’hui.'}`)),
      ...[...r.services].sort((a, b) => b.bas - a.bas || b.mois - a.mois).map(service),
      quota(r.elevenlabs),
      card('Alerte de solde bas', el('div', { className: 'row' }, threshold, action('Enregistrer le seuil ($)', () => send({ seuil: threshold.value }, 'Seuil enregistré.'), 'gold')),
        muted(r.alerteMail ? 'Vous recevez aussi un e-mail, une fois, quand un solde passe sous ce seuil.' : 'L’alerte s’affiche ici. Pour la recevoir par e-mail, configurez l’envoi d’e-mails (BREVO_API_KEY et MAIL_FROM).')),
    ].filter(Boolean);
  }
  return render(d);
}

const TABS = { apercu: ['Aperçu', overview], conso: ['Consommation', consumption], comptes: ['Comptes', accounts], ventes: ['Ventes', sales], messages: ['Messages', messages], reglages: ['Réglages', configuration] };
async function show(name) {
  if (!TABS[name]) name = 'apercu';
  history.replaceState(null, '', '#' + name);
  for (const b of $('tabs').children) b.setAttribute('aria-current', b.dataset.tab === name ? 'page' : 'false');
  const y = $('view').dataset.tab === name ? scrollY : 0;
  if ($('view').dataset.tab !== name) $('view').replaceChildren(muted('Chargement…'));
  $('view').dataset.tab = name;
  try {
    const content = await TABS[name][1]();
    if ($('view').dataset.tab === name) { $('view').replaceChildren(...content); scrollTo(0, y); }
  } catch (e) { $('view').replaceChildren(card('', muted(e.message), button('Réessayer', () => show(name)))); }
}
for (const [name, [label]] of Object.entries(TABS)) { const b = button(label, () => show(name)); b.dataset.tab = name; $('tabs').append(b); }
show(location.hash.slice(1));
