// L'Agent : discussion, propositions à lancer et résultats dans le fil.
(() => {
  const log = $('agentLog'), input = $('agentInput'), status = $('agentStatus'), send = $('agentSend');
  let talk = null, owner, photo = null, sending = false; // photo : { full, small } du message en préparation
  let lastPhoto = null; // dernière photo envoyée, gardée en mémoire pour les créations qui s'en servent

  const storeKey = () => 'agent:' + (owner || 'local');
  function keep() { try { localStorage.setItem(storeKey(), JSON.stringify(talk.slice(-40))); } catch {} }
  function open() {
    if (!state) return;
    const who = state.account?.email || '';
    if (talk && who === owner) return;
    owner = who;
    try { talk = JSON.parse(localStorage.getItem(storeKey())) || []; } catch { talk = []; }
    draw();
  }

  async function resize(source, max, quality) {
    const img = await new Promise((done, fail) => { const i = new Image(); i.onload = () => done(i); i.onerror = () => fail(new Error('Cette image est illisible.')); i.src = source; });
    const k = Math.min(1, max / Math.max(img.width, img.height));
    const c = el('canvas', { width: Math.round(img.width * k), height: Math.round(img.height * k) });
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', quality);
  }
  const dataUrl = blob => new Promise((done, fail) => { const r = new FileReader(); r.onload = () => done(r.result); r.onerror = () => fail(new Error('Lecture impossible.')); r.readAsDataURL(blob); });
  async function attach(source) {
    photo = { full: await resize(source, 2048, 0.92), small: await resize(source, 768, 0.8) };
    $('agentThumb').src = photo.small; $('agentAttached').hidden = false;
  }
  function detach() { photo = null; $('agentAttached').hidden = true; $('agentFile').value = ''; }
  $('agentFile').onchange = async () => {
    const file = $('agentFile').files[0];
    if (!file) return;
    try { await attach(await dataUrl(file)); status.textContent = ''; } catch (e) { status.textContent = e.message; detach(); }
  };
  $('agentDetach').onclick = detach;

  // ---------- envoi ----------
  const summary = m => m.role === 'agent' && m.actions?.length
    ? `${m.text}\n[Proposé : ${m.actions.map(a => `${a.type} « ${a.titre} » : ${a.prompt || a.sujet || [a.vetements, a.decor, a.posture, a.libre].filter(Boolean).join(' ; ')}`).join(' | ').slice(0, 2500)}]`
    : m.text;
  async function ask(text) {
    text = text.trim() || (photo ? 'Que me proposez-vous avec cette photo ?' : '');
    if (!text || sending || !talk) return;
    sending = true; send.disabled = true; status.textContent = 'L’Agent réfléchit…';
    const attached = photo;
    if (attached) lastPhoto = attached;
    const message = { role: 'user', text, ...(attached && { photo: true }) };
    talk.push(message); input.value = ''; detach(); draw(attached);
    try {
      const out = await api('/api/agent', { messages: talk.map(m => ({ role: m.role, text: summary(m) })), ...(attached && { image: attached.small }) });
      talk.push({ role: 'agent', text: out.reply, actions: out.actions }); keep(); status.textContent = '';
    } catch (e) {
      talk.pop(); input.value = text; status.textContent = e.message;
      if (attached) { photo = attached; $('agentThumb').src = attached.small; $('agentAttached').hidden = false; }
    }
    sending = false; send.disabled = false; draw();
  }
  $('agentForm').onsubmit = e => { e.preventDefault(); ask(input.value); };
  input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && matchMedia('(pointer:fine)').matches) { e.preventDefault(); ask(input.value); } });
  $('agentNew').onclick = () => {
    if (talk?.length && !confirm('Effacer cette discussion ? Les créations restent dans « Mes photos » et « Mes projets ».')) return;
    talk = []; lastPhoto = null; keep(); detach(); status.textContent = ''; draw();
  };
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) $('agentMic').hidden = true;
  else $('agentMic').onclick = () => {
    const s = new Recognition(); s.lang = 'fr-FR';
    s.onresult = e => { input.value = (input.value + ' ' + e.results[0][0].transcript).trim(); };
    s.onerror = e => { status.textContent = 'Dictée impossible : ' + e.error; };
    s.onend = () => { $('agentMic').textContent = '🎤 Dicter'; };
    $('agentMic').textContent = 'Parlez…'; s.start();
  };

  // ---------- propositions ----------
  const cost = a => a.type === 'video' ? Math.round((a.duree * state.rates['720p'] + (a.depart === 'photo' ? state.imageFee : 0)) * 100) / 100
    : a.type === 'retouche' ? state.photoPrice2k : 0.2;
  const choose = (label, value, options, change) => {
    const s = el('select', { onchange: () => change(s.value) }, ...options.map(([v, t]) => el('option', { value: v, textContent: t })));
    s.value = value;
    return el('label', { className: 'agent-field' }, el('span', { textContent: label }), s);
  };

  function card(a) {
    const box = el('div', { className: 'agent-card' });
    const kinds = { image: 'Image', video: 'Vidéo', retouche: 'Retouche de votre photo', musique: 'Chanson', scenario: 'Scénario long' };
    box.append(el('b', { textContent: a.titre }), el('small', { textContent: kinds[a.type] }));
    const note = el('p', { className: 'msg' });
    note.setAttribute('role', 'status');

    if (a.type === 'musique' || a.type === 'scenario') {
      box.append(el('p', { textContent: a.sujet }), button(a.type === 'musique' ? 'Ouvrir dans Musique' : 'Ouvrir dans Scénario', () => {
        const field = $(a.type === 'musique' ? 'theme' : 'subject');
        go(a.type); field.value = a.sujet; field.dispatchEvent(new Event('input', { bubbles: true }));
      }, 'gold'));
      return box;
    }

    const usesPhoto = a.type === 'retouche' || a.depart === 'photo';
    const fields = a.type === 'retouche' ? [['vetements', 'Vêtements'], ['decor', 'Décor'], ['posture', 'Posture'], ['libre', 'Autres changements']].filter(([k]) => a[k]) : [['prompt', 'Prompt']];
    const editor = el('details', {}, el('summary', { textContent: 'Voir et modifier le texte' }));
    for (const [key, label] of fields) {
      const area = el('textarea', { rows: key === 'prompt' ? 8 : 3, value: a[key], oninput: () => { a[key] = area.value; keep(); } });
      area.setAttribute('aria-label', label);
      editor.append(el('label', { className: 'agent-field' }, el('span', { textContent: label }), area));
    }
    box.append(el('p', { className: 'agent-preview', textContent: a.type === 'retouche' ? fields.map(([k, l]) => `${l} : ${a[k]}`).join(' · ') : a.prompt }), editor);

    const price = el('button', { type: 'button', className: 'gold' });
    const relabel = () => { price.textContent = `${a.results?.length ? 'Créer à nouveau' : 'Créer'} · ${prix(cost(a), 2)}`; };
    const change = (key, number) => v => { a[key] = number ? Number(v) : v; keep(); relabel(); };
    if (a.type === 'video') box.append(el('div', { className: 'row' },
      choose('Durée', String(a.duree), [3, 6, 10, 15].map(n => [String(n), `${n} s`]), change('duree', true)),
      choose('Format', a.format, ['16:9', '9:16', '1:1', '4:5'].map(f => [f, f]), change('format'))));
    if (a.type === 'image') box.append(el('div', { className: 'row' }, choose('Format', a.format, ['1:1', '4:5', '3:4', '4:3', '16:9', '9:16'].map(f => [f, f]), change('format'))));
    const consent = el('input', { type: 'checkbox' });
    if (usesPhoto) box.append(el('label', { className: 'agent-consent' }, consent, el('span', { textContent: 'Les personnes sur la photo sont majeures et d’accord.' })));

    price.onclick = async () => {
      // photo venue de la discussion, ou image créée juste avant (« Animer en vidéo »)
      let source = a.source || lastPhoto?.full;
      if (usesPhoto && !source && !a.from) { note.textContent = 'Joignez à nouveau la photo, puis demandez une nouvelle proposition.'; return; }
      if (usesPhoto && !consent.checked) { note.textContent = 'Cochez la case sur l’accord des personnes.'; return; }
      price.disabled = true; note.textContent = 'Lancement…';
      try {
        if (usesPhoto && a.from) source = await resize(await dataUrl(await (await fetch(a.from)).blob()), 2048, 0.92);
        let job;
        if (a.type === 'image') job = await api('/api/image', { prompt: a.prompt, style: a.style, aspect: a.format, resolution: 'std' });
        else if (a.type === 'video') job = await api('/api/generer', { prompt: a.prompt, duration: a.duree, resolution: '720p', aspect: a.format, ...(usesPhoto && { image: source }) });
        else job = await api('/api/photo', { image: source, edit: { vetements: a.vetements, decor: a.decor, posture: a.posture, libre: a.libre }, consent: true, quality: '2k' });
        (a.results ||= []).push(job.id); keep(); note.textContent = ''; relabel();
        await load();
      } catch (e) { note.textContent = e.message; }
      price.disabled = false;
    };
    relabel();
    const results = el('div', { className: 'agent-results' });
    results.action = a;
    box.append(price, note, results);
    fill(results);
    return box;
  }

  // résultats : redessinés seulement quand leur état change, sans toucher au texte en cours de saisie
  function fill(box) {
    const a = box.action;
    const found = (a.results || []).map(id => (a.type === 'video' ? state.jobs : state.photos).find(x => x.id === id)).filter(Boolean);
    const signature = found.map(j => `${j.id}:${j.status}:${j.file || j.files?.length || ''}`).join('|');
    if (box.signature === signature) return;
    box.signature = signature;
    box.replaceChildren(...found.map(j => {
      if (j.status === 'en cours') return el('p', { className: 'agent-wait', textContent: a.type === 'video' ? 'Vidéo en cours : comptez une à quelques minutes.' : 'Image en cours…' });
      if (a.type === 'video') return j.file
        ? el('div', {}, el('video', { src: `/videos/${j.file}`, controls: true, playsInline: true, preload: 'metadata', poster: j.poster ? `/videos/${j.poster}` : '' }), link(`/videos/${j.file}`, j.file))
        : el('p', { className: 'msg', textContent: j.error || (j.status === 'simulé' ? 'Mode simulation : aucune vidéo créée.' : j.status) });
      const made = (j.files || []).map(f => f.file);
      const file = made.find(f => /^(modification|restauration|hd|naturel|fidele|edition)\./.test(f)) || (a.type === 'image' ? j.original : made[0]);
      if (j.status !== 'prêt' || !file) return el('p', { className: 'msg', textContent: j.error || j.status });
      const url = `/photos/${j.id}/${file}`;
      return el('div', {}, el('img', { src: url, alt: a.titre }), el('div', { className: 'row' }, link(url, `${j.id}-${file}`),
        button('Animer en vidéo', () => {
          talk.push({ role: 'agent', text: 'Voici comment animer cette image. Ajustez le texte si besoin.', actions: [{ type: 'video', titre: `Animation : ${a.titre}`.slice(0, 80), duree: 6,
            format: ['16:9', '9:16', '1:1', '4:5'].includes(a.format) ? a.format : '9:16', depart: 'photo', from: url,
            prompt: `SCÈNE : ${(a.prompt || a.decor || a.titre).slice(0, 800)}\nACTION : mouvement naturel et discret des personnes et du décor.\nCAMÉRA : lent travelling avant.\nLUMIÈRE ET COULEURS : chaudes, image nette.\nSON : ambiance naturelle.\nDIALOGUES : Aucun dialogue` }] });
          keep(); draw();
        })));
    }));
  }

  function draw(pending) {
    if (!talk) return;
    const items = talk.map(m => {
      if (m.role === 'user') return el('div', { className: 'agent-me' }, pending && m === talk[talk.length - 1] ? el('img', { src: pending.small, alt: 'Photo jointe' }) : m.photo ? el('small', { textContent: '📎 Photo jointe' }) : null, el('p', { textContent: m.text }));
      return el('div', { className: 'agent-bot' }, el('p', { textContent: m.text }), ...(m.actions || []).map(card));
    });
    if (!items.length) items.push(el('div', { className: 'agent-bot' },
      el('p', { textContent: 'Bonjour ! Dites-moi ce que vous voulez créer. J’écris le prompt avec vous et je vous propose la photo ou la vidéo.' }),
      el('div', { className: 'row' }, ...[['Une vidéo pour les réseaux', 'Je veux une courte vidéo verticale pour les réseaux sociaux sur '], ['Une image', 'Crée une image de '],
        ['Transformer ma photo', 'Avec ma photo, je voudrais '], ['Une chanson', 'Je voudrais une chanson pour ']].map(([label, start]) => button(label, () => { input.value = start; input.focus(); })))));
    log.replaceChildren(...items);
    // on montre le début de la dernière réponse, pas sa fin cachée derrière la zone de saisie
    if (talk.length) log.lastElementChild.scrollIntoView({ block: talk[talk.length - 1].role === 'agent' ? 'start' : 'center' });
  }

  window.renderAgent = () => {
    if (!talk || (state.account?.email || '') !== owner) return open();
    for (const box of log.querySelectorAll('.agent-results')) fill(box);
  };
  if (view === 'agent' && state) open();
})();
