// Écran « Transformer une vidéo » : choisir une vidéo, un extrait, puis ce qu'il faut changer.
(() => {
  const STYLES = [['dessin', '🖍️ Dessin animé'], ['manga', '🌸 Animation japonaise'], ['peinture', '🎨 Peinture'], ['cinema', '🎬 Cinéma'], ['noir', '🕶️ Film noir'], ['nuit', '🌙 De nuit'], ['neige', '❄️ Neige']];
  const MAX = 8;
  let style = '', chosen = '', listed = '', polling = false, wanted = '';

  const stamp = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const videos = () => [
    ...(state.media || []).filter(m => m.kind === 'video' && m.status === 'prêt').map(m => ({ key: `import:${m.id}`, label: `Import : ${m.name}`, url: `/importes/${m.file}` })),
    ...state.jobs.filter(j => j.file).map(j => ({ key: `video:${j.id}`, label: `Séquence : ${short(j.prompt.replace(/^\s*SCÈNE\s*:?\s*/, ''), 40)}`, url: `/videos/${j.file}` })),
    ...state.films.filter(f => f.file).map(f => ({ key: `film:${f.id}`, label: `Film : ${short(f.title || 'sans titre', 40)}`, url: `/montages/${f.file}` })),
  ];
  const length = () => { const d = $('tPreview').duration; return Number.isFinite(d) ? Math.min(MAX, d - Number($('tFrom').value)) : 0; };

  function cut() {
    const from = Number($('tFrom').value), d = length();
    $('tRange').textContent = d ? `Extrait transformé : de ${stamp(from)} à ${stamp(from + d)} (${Math.round(d)} s, ${MAX} s au plus)` : '';
    price();
  }
  function price() {
    const d = length();
    $('tPrice').textContent = d && state.transformRates ? `Environ ${prix(d * state.transformRates[$('tQuality').value], 2)}` : '';
  }
  function choose(key) {
    const v = videos().find(x => x.key === key);
    chosen = v ? key : '';
    $('tSource').value = chosen;
    $('tPreview').hidden = $('tCut').hidden = !v;
    $('tFrom').value = 0;
    if (v) $('tPreview').src = v.url; else $('tPreview').removeAttribute('src');
    cut();
  }

  function fill() {
    const list = videos(), signature = list.map(v => v.key).join();
    if (signature !== listed) {
      listed = signature;
      $('tSource').replaceChildren(el('option', { value: '', textContent: list.length ? 'Ou choisir une de mes vidéos…' : 'Aucune vidéo : importez-en une.' }),
        ...list.map(v => el('option', { value: v.key, textContent: v.label })));
      $('tSource').value = chosen;
    }
    if (wanted && list.some(v => v.key === wanted)) { choose(wanted); wanted = ''; }
    else if (chosen && !list.some(v => v.key === chosen)) choose('');
  }

  function results() {
    const mine = state.jobs.filter(j => j.transform).slice(0, 4);
    const signature = mine.map(j => j.id + j.status + (j.file || '')).join();
    if ($('tResults').dataset.signature === signature) return; // ne coupe pas une lecture
    $('tResults').dataset.signature = signature;
    $('tResults').replaceChildren(...mine.map(j => el('div', {},
      el('b', { textContent: j.prompt }),
      j.status === 'en cours' ? el('p', { className: 'msg', textContent: 'Transformation en cours… Cela peut prendre plusieurs minutes.' })
        : j.status === 'échec' ? el('p', { className: 'msg', textContent: j.error || 'La transformation a échoué.' })
        : j.file ? el('video', { src: `/videos/${j.file}`, poster: j.poster ? `/videos/${j.poster}` : '', controls: true, playsInline: true, preload: 'metadata' }) : el('p', { textContent: j.status }),
      j.file && j.error && el('p', { className: 'msg', textContent: j.error }),
      j.file && el('div', { className: 'row' }, link(`/videos/${j.file}`, j.file), button('Supprimer', () => remove('/api/sequence/supprimer', j.id, 'cette vidéo'), 'danger')))));
  }

  async function poll() {
    if (polling) return;
    polling = true;
    try {
      while (view === 'transformer' && state.jobs.some(j => j.transform && j.status === 'en cours')) {
        await new Promise(r => setTimeout(r, 6000));
        for (const j of state.jobs.filter(x => x.transform && x.status === 'en cours')) { try { await api('/api/sequence/' + j.id); } catch {} }
        try { await load(); } catch {}
      }
    } finally { polling = false; }
  }

  // appelé à chaque affichage : la liste des vidéos et les résultats suivent l'état
  window.renderTransform = () => { fill(); results(); price(); poll(); };
  window.chooseForTransform = id => { wanted = `import:${id}`; };
  window.reuseTransform = job => { style = job.style || ''; $('tPrompt').value = job.asked || ''; paint(); go('transformer'); };

  const paint = () => { for (const b of $('tStyles').children) b.classList.toggle('on', b.dataset.id === style); };
  for (const [id, label] of STYLES) {
    const b = button(label, () => { style = style === id ? '' : id; paint(); });
    b.dataset.id = id;
    $('tStyles').append(b);
  }
  $('tSource').onchange = () => choose($('tSource').value);
  $('tPreview').onloadedmetadata = () => {
    const d = $('tPreview').duration;
    $('tFrom').max = Math.max(0, Math.floor((d - MAX) * 2) / 2);
    $('tFrom').hidden = !(d > MAX);
    cut();
  };
  $('tFrom').oninput = () => { $('tPreview').currentTime = Number($('tFrom').value); cut(); };
  $('tQuality').onchange = price;
  $('tGo').onclick = () => run($('tGo'), 'tMsg', async () => {
    if (!chosen) return 'Importez ou choisissez une vidéo.';
    if (!style && !$('tPrompt').value.trim()) return 'Choisissez un style ou écrivez ce qu’il faut changer.';
    if (!$('tConsent').checked) return 'Cochez la case d’autorisation.';
    if (!confirm(`Transformer cet extrait ? ${$('tPrice').textContent}.`)) return '';
    const [kind, id] = chosen.split(':');
    await api('/api/transformer', { source: { kind, id }, from: Number($('tFrom').value), prompt: $('tPrompt').value, style, quality: $('tQuality').value, keepSound: $('tSound').checked, consent: true });
    await load();
    return 'C’est parti. La vidéo apparaît ci-dessous et dans « Exports ».';
  });
  if (view === 'transformer' && state) window.renderTransform();
})();
