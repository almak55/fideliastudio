// Écran « Mon compte » : solde, recharges, historique. La gestion des clients est dans le tableau de bord.
(() => {
  const box = $('account');
  const choice = { pack: 'p12', moyen: '', pays: 'COG', operateur: '', telephone: '', accord: false };
  const NAMES = { stripe: 'Carte bancaire', paypal: 'PayPal', pawapay: 'Mobile Money' };
  let notice = '';
  const credits = n => `${n.toLocaleString('fr-FR')} crédit${Math.abs(n) > 1 ? 's' : ''}`;
  const panel = (...children) => el('div', { className: 'panel' }, ...children);
  const line = (...children) => el('div', { className: 'row', style: 'display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:8px 0;border-bottom:1px solid #262d40' }, ...children);
  const note = textContent => el('p', { textContent, style: 'color:#aab1c3;font-size:14px' });
  const title = textContent => el('h2', { textContent, style: 'font-size:17px;margin:0 0 8px' });
  let loaded = 0, busy = false;

  async function load() {
    if (busy) return;
    busy = true;
    try {
      const [me, offer] = await Promise.all([api('/api/compte'), api('/api/paiement')]);
      draw(me, offer); loaded = Date.now();
    } catch (e) { box.replaceChildren(panel(note(e.message), button('Réessayer', () => { loaded = 0; load(); }))); loaded = Date.now(); }
    busy = false;
  }

  const reload = () => { loaded = 0; busy = false; load(); };
  const say = text => { notice = text; reload(); };
  const pick = (label, selected, onclick, sub) => {
    const b = el('button', { type: 'button', onclick, style: `min-height:56px;flex:1 1 130px;border-radius:12px;padding:8px 10px;font:inherit;cursor:pointer;color:#f2f3f7;background:${selected ? '#2a2413' : '#141928'};border:2px solid ${selected ? '#f6c760' : '#2b3247'}` },
      el('b', { textContent: label, style: 'display:block' }), ...(sub ? [el('span', { textContent: sub, style: 'font-size:13px;color:#aab1c3' })] : []));
    b.setAttribute('aria-pressed', selected);
    return b;
  };
  const group = (...children) => el('div', { style: 'display:flex;flex-wrap:wrap;gap:8px;margin:6px 0 12px' }, ...children);
  const field = (label, input) => el('label', { style: 'display:block;margin:0 0 10px' }, el('span', { textContent: label, style: 'display:block;font-size:14px;color:#aab1c3;margin-bottom:4px' }), input);
  const select = (options, value, onchange) => {
    const s = el('select', { onchange: () => onchange(s.value), style: 'width:100%' }, ...options.map(([v, t]) => el('option', { value: v, textContent: t })));
    s.value = value; return s;
  };

  // après un paiement : on attend la confirmation du prestataire
  async function confirmPayment(ref, tries) {
    for (let i = 0; i < tries; i++) {
      try {
        const { statut } = await api('/api/paiement/verifier', { ref });
        if (statut === 'payé') return say('✅ Paiement confirmé : vos crédits sont ajoutés.');
        if (statut === 'échoué') return say('Le paiement n’a pas abouti. Vous n’avez pas été crédité.');
      } catch (e) { return say(e.message); }
      await new Promise(done => setTimeout(done, 4000));
    }
    say('Paiement pas encore confirmé. S’il est validé, les crédits arriveront automatiquement.');
  }

  const amountText = (v, currency) => `${Number(v).toLocaleString('fr-FR')} ${currency === 'EUR' ? '€' : ['XAF', 'XOF'].includes(currency) ? 'FCFA' : currency}`;

  function shop(offer) {
    if (!offer.methods.length) return panel(title('Recharger'), note('Le paiement en ligne sera bientôt disponible.'));
    const pro = choice.pack === 'pro';
    const methods = offer.methods.filter(m => !pro || m === 'stripe');
    if (!methods.includes(choice.moyen)) choice.moyen = methods[0] || '';
    const price = p => `${p.eur} €`;
    const packs = group(...Object.entries(offer.packs).map(([key, p]) => pick(credits(p.credits), choice.pack === key, () => { choice.pack = key; redraw(); }, price(p))),
      ...(offer.methods.includes('stripe') && !offer.abonnement ? [pick('Abonnement Pro', pro, () => { choice.pack = 'pro'; redraw(); }, `${credits(offer.pro.credits)} chaque mois · ${offer.pro.eur} € / mois`)] : []));
    const parts = [title('Recharger'), ...(offer.ouvert ? [] : [note('Ventes fermées : ces boutons ne sont visibles que par vous (administrateur).')]),
      ...(offer.test.length ? [note(`Mode essai, aucun argent réel : ${offer.test.map(m => NAMES[m]).join(', ')}.`)] : []), packs,
      group(...methods.map(m => pick(NAMES[m], choice.moyen === m, () => { choice.moyen = m; redraw(); })))];

    let total = price(pro ? offer.pro : offer.packs[choice.pack]) + (pro ? ' / mois' : '');
    if (choice.moyen === 'pawapay' && offer.countries.length) {
      const country = offer.countries.find(c => c.code === choice.pays) || offer.countries[0];
      choice.pays = country.code;
      if (!country.operators[choice.operateur]) choice.operateur = Object.keys(country.operators)[0];
      total = amountText(country.prices[choice.pack], country.currency);
      const phone = el('input', { type: 'tel', inputMode: 'numeric', value: choice.telephone, placeholder: 'Numéro sans l’indicatif', autocomplete: 'tel-national', oninput: () => { choice.telephone = phone.value; }, style: 'width:100%' });
      parts.push(field('Pays', select(offer.countries.map(c => [c.code, c.name]), choice.pays, v => { choice.pays = v; redraw(); })),
        field('Opérateur', select(Object.entries(country.operators), choice.operateur, v => { choice.operateur = v; })),
        field(`Numéro Mobile Money (indicatif +${country.prefix})`, phone));
    }
    const accept = el('input', { type: 'checkbox', checked: choice.accord, onchange: () => { choice.accord = accept.checked; }, style: 'width:22px;height:22px;flex:none' });
    parts.push(el('label', { style: 'display:flex;gap:10px;align-items:flex-start;font-size:14px;margin:4px 0 12px' }, accept,
      el('span', {}, 'J’accepte les ', el('a', { href: '/cgv', target: '_blank', textContent: 'conditions générales de vente', style: 'color:#f6c760' }),
        ' et je demande à utiliser le service immédiatement : les créations livrées ne sont plus remboursables.')));
    const pay = el('button', { type: 'button', textContent: `${pro ? 'S’abonner' : 'Payer'} ${total}`, style: 'width:100%;min-height:52px;border:0;border-radius:12px;font:inherit;font-weight:800;background:#f6c760;color:#1b1503;cursor:pointer' });
    const status = note('');
    status.setAttribute('role', 'status');
    pay.onclick = async () => {
      if (!choice.accord) { status.textContent = 'Cochez la case d’acceptation des conditions de vente.'; return; }
      pay.disabled = true; notice = ''; status.textContent = 'Ouverture du paiement…';
      try {
        const out = await api('/api/paiement/commander', { moyen: choice.moyen, pack: choice.pack, accord: true, pays: choice.pays, operateur: choice.operateur, telephone: choice.telephone });
        if (out.url) { location.href = out.url; return; }
        status.textContent = `📱 Validez le paiement de ${out.montant} ${out.devise} avec votre code, sur votre téléphone.`;
        await confirmPayment(out.ref, 45);
      } catch (e) { status.textContent = e.message; pay.disabled = false; }
    };
    parts.push(pay, status);
    return panel(...parts);
  }

  function purchases(offer) {
    const items = [];
    if (offer.abonnement) items.push(line(el('span', { textContent: offer.abonnement.resilie ? 'Abonnement Pro résilié : il s’arrête à la fin du mois payé.' : 'Abonnement Pro : renouvelé chaque mois.', style: 'flex:1;min-width:0' }),
      ...(offer.abonnement.resilie ? [] : [button('Résilier', async () => {
        if (!confirm('Résilier l’abonnement Pro à la fin du mois payé ?')) return;
        try { await api('/api/paiement/resilier', {}); say('Résiliation enregistrée.'); } catch (e) { alert(e.message); }
      }, 'danger')])));
    for (const a of offer.achats) items.push(line(el('span', { textContent: `${new Date(a.date).toLocaleDateString('fr-FR')} · ${a.label} · ${amountText(a.amount, a.currency)}`, style: 'flex:1;min-width:0' }),
      a.demande ? el('span', { textContent: 'Rétractation demandée', style: 'color:#aab1c3;font-size:14px' }) : button('Me rétracter', async () => {
        if (!confirm(`Vous rétracter de l’achat « ${a.label} » ? Les crédits non utilisés seront remboursés.`)) return;
        try { await api('/api/paiement/retracter', { ref: a.ref }); say('Demande de rétractation enregistrée. Remboursement sous 14 jours au plus.'); } catch (e) { alert(e.message); }
      })));
    return items.length ? panel(title('Mes achats récents'), note('Vous avez 14 jours pour vous rétracter.'), ...items) : null;
  }

  let last = null;
  const redraw = () => { if (last) draw(...last); };

  function draw(me, offer) {
    last = [me, offer];
    // le solde de l'en-tête suit celui qu'on vient de lire
    if (state?.account && state.account.credits !== me.credits) { state.account.credits = me.credits; render(); }
    const pro = me.pro ? ` · abonnement Pro jusqu’au ${new Date(me.pro).toLocaleDateString('fr-FR')}` : '';
    const head = panel(note(me.email + (me.admin ? ' · administrateur' : pro)),
      el('p', { textContent: me.admin ? 'Accès complet, sans débit de crédits.' : credits(me.credits), style: `font-size:${me.admin ? 18 : 34}px;font-weight:800;color:#f6c760;margin:6px 0` }),
      me.admin ? line(el('a', { href: '/admin', textContent: 'Ouvrir le tableau de bord', style: 'color:#f6c760;font-weight:800;min-height:44px;display:flex;align-items:center' })) : note('Le prix de chaque création est affiché en crédits avant de la lancer.'));
    const message = notice ? [panel(el('p', { textContent: notice, style: 'margin:0' }))] : [];
    if (me.admin) return box.replaceChildren(head, ...message, ...(offer.methods.length ? [shop(offer), purchases(offer)].filter(Boolean) : []));

    const buy = shop(offer), bought = purchases(offer);
    const history = panel(title('Historique'),
      ...(me.movements.length ? me.movements.map(m => line(
        el('span', { textContent: `${new Date(m.cree_le).toLocaleDateString('fr-FR')} · ${m.motif}`, style: 'flex:1;min-width:0' }),
        el('b', { textContent: (m.montant > 0 ? '+' : '') + m.montant, style: `color:${m.montant > 0 ? '#7ee2a8' : '#f2f3f7'}` }))) : [note('Aucun mouvement pour le moment.')]));

    const news = el('input', { type: 'checkbox', checked: me.nouveautes, style: 'width:22px;height:22px;flex:none' });
    news.onchange = () => api('/api/compte/preferences', { nouveautes: news.checked }).catch(e => { news.checked = !news.checked; alert(e.message); });
    const mails = panel(title('E-mails'), el('label', { style: 'display:flex;gap:10px;align-items:center' }, news, el('span', { textContent: 'Recevoir les nouveautés et les offres' })));

    const word = el('input', { type: 'text', autocapitalize: 'characters', placeholder: 'SUPPRIMER', style: 'max-width:180px' });
    word.setAttribute('aria-label', 'Écrivez SUPPRIMER pour confirmer');
    const remove = panel(title('Supprimer mon compte'), note('Vos créations, vos fichiers et vos crédits restants sont effacés définitivement. Écrivez SUPPRIMER puis validez.'),
      line(word, button('Supprimer', async () => {
        if (!confirm('Supprimer définitivement votre compte ?')) return;
        try { await api('/api/compte/supprimer', { confirm: word.value.trim().toUpperCase() }); location.href = '/connexion'; } catch (e) { alert(e.message); }
      }, 'danger')));
    box.replaceChildren(head, ...message, buy, ...(bought ? [bought] : []), history, mails, remove);
  }

  // appelé à chaque rafraîchissement de l'écran : on ne recharge pas pendant une saisie
  window.renderAccount = () => {
    if (Date.now() - loaded > 30000 && !box.contains(document.activeElement)) load();
  };

  // retour de Stripe ou de PayPal
  const back = new URLSearchParams(location.search), from = back.get('paiement');
  if (from) window.addEventListener('load', () => {
    const ref = from === 'paypal' ? back.get('token') : back.get('ref');
    history.replaceState(null, '', location.pathname);
    go('abonnement');
    if (from === 'annule') say('Paiement annulé : rien n’a été prélevé.');
    else if (ref) { say('Confirmation du paiement en cours…'); confirmPayment(ref, 15); }
  });
})();
