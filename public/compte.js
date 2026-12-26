// Écran « Mon compte » : solde, recharges, historique. La gestion des clients est dans le tableau de bord.
(() => {
  const box = $('account');
  const PACKS = [['5 €', 155], ['12 €', 400], ['22 €', 775], ['40 €', 1500]];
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
      draw(await api('/api/compte')); loaded = Date.now();
    } catch (e) { box.replaceChildren(panel(note(e.message), button('Réessayer', () => { loaded = 0; load(); }))); loaded = Date.now(); }
    busy = false;
  }

  function draw(me) {
    // le solde de l'en-tête suit celui qu'on vient de lire
    if (state?.account && state.account.credits !== me.credits) { state.account.credits = me.credits; render(); }
    const pro = me.pro ? ` · abonnement Pro jusqu’au ${new Date(me.pro).toLocaleDateString('fr-FR')}` : '';
    const head = panel(note(me.email + (me.admin ? ' · administrateur' : pro)),
      el('p', { textContent: me.admin ? 'Accès complet, sans débit de crédits.' : credits(me.credits), style: `font-size:${me.admin ? 18 : 34}px;font-weight:800;color:#f6c760;margin:6px 0` }),
      me.admin ? line(el('a', { href: '/admin', textContent: 'Ouvrir le tableau de bord', style: 'color:#f6c760;font-weight:800;min-height:44px;display:flex;align-items:center' })) : note('Le prix de chaque création est affiché en crédits avant de la lancer.'));
    if (me.admin) return box.replaceChildren(head);

    const buy = panel(title('Recharger'),
      ...PACKS.map(([price, n]) => line(el('span', { textContent: credits(n), style: 'flex:1' }), el('b', { textContent: price }))),
      line(el('span', { textContent: `Abonnement Pro : ${credits(750)} chaque mois`, style: 'flex:1' }), el('b', { textContent: '20 € / mois' })),
      note('Le paiement en ligne sera bientôt disponible.'));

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
    box.replaceChildren(head, buy, history, mails, remove);
  }

  // appelé à chaque rafraîchissement de l'écran : on ne recharge pas pendant une saisie
  window.renderAccount = () => {
    if (Date.now() - loaded > 30000 && !box.contains(document.activeElement)) load();
  };
})();
