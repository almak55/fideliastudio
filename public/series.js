// Écran « Films & Séries » : la fiche du projet et ses personnages, puis le script de chaque séquence ou épisode.
// Utilise $, el, button, api, load, state, run, gallery, videoItem, smallPhoto, prix, short et STYLES de index.html.
'use strict';
(() => {
  const VOICE_NAMES = { rex: 'Rex · homme, assuré', leo: 'Leo · homme, autoritaire', ara: 'Ara · femme, chaleureuse', eve: 'Eve · femme, énergique', sal: 'Sal · neutre, posée' };
  let current = '', draft = null, cast = new Set(), script = null, scene = null, episodeFor = '';

  const series = () => state?.series || [];
  const chosen = () => series().find(s => s.id === current);
  const wordCount = t => t.split(/\s+/).filter(w => /[\p{L}\p{N}]/u.test(w)).length;
  const field = (label, node) => el('label', { className: 'field' }, el('span', { textContent: label }), node);
  function input(target, key, label, props = {}) {
    const node = el(props.rows ? 'textarea' : 'input', { ...props, value: target[key] ?? '' });
    node.dataset.key = key;
    node.setAttribute('aria-label', label);
    node.oninput = () => { target[key] = node.value; };
    return field(label, node);
  }
  function select(target, key, label, choices, after) {
    const node = el('select', {}, ...Object.entries(choices).map(([value, textContent]) => el('option', { value, textContent })));
    node.dataset.key = key;
    node.setAttribute('aria-label', label);
    node.value = target[key];
    node.onchange = () => { target[key] = node.value; after?.(); };
    return field(label, node);
  }
  function photoInput(label, onphoto, msg) {
    const node = el('input', { type: 'file', accept: 'image/*' });
    node.setAttribute('aria-label', label);
    node.onchange = async () => {
      if (!node.files[0]) return;
      try { onphoto(await smallPhoto(node.files[0])); $(msg).textContent = ''; } catch { $(msg).textContent = 'Cette photo n’a pas pu être lue.'; }
    };
    return field(label, node);
  }

  // ---------- la série ----------
  const newCharacter = gender => ({ name: '', gender, age: 30, role: '', appearance: '', clothes: '', manners: '', voice: gender === 'femme' ? 'ara' : 'rex' });

  function edit(source) {
    draft = source
      ? { ...source, characters: source.characters.map(c => ({ ...c, saved: c.photo, photo: '' })), consent: false }
      : { kind: 'serie', title: '', synopsis: '', look: 'chaud', aspect: '16:9', setting: '', tone: '', guidelines: '', consent: false, characters: [newCharacter('homme'), newCharacter('femme')] };
    drawForm(); drawChips(); $('episodeForm').hidden = true;
    $('serieForm').scrollIntoView({ block: 'start' });
  }

  function characterCard(c, i) {
    const preview = el('img', { alt: '', src: c.photo || (c.saved ? `/series/${draft.id}/${c.saved}` : '') });
    preview.hidden = !preview.getAttribute('src');
    const listen = button('▶ Écouter la voix', async () => {
      listen.disabled = true; $('serieMsg').textContent = 'Préparation de la voix…';
      try {
        const { audio } = await api('/api/series/voix', { voice: c.voice });
        player.src = audio; player.hidden = false; player.play().catch(() => {});
        $('serieMsg').textContent = '';
      } catch (e) { $('serieMsg').textContent = e.message; }
      listen.disabled = false;
    });
    const player = el('audio', { controls: true, hidden: true });
    return el('div', { className: 'singer actor' },
      el('h3', {}, el('span', { textContent: `Personnage ${i + 1}` }),
        draft.characters.length > 1 && button('Retirer', () => { draft.characters.splice(i, 1); drawForm(); }, 'danger')),
      preview, photoInput('Photo (visage net, une seule personne)', data => { c.photo = data; preview.src = data; preview.hidden = false; }, 'serieMsg'),
      input(c, 'name', 'Prénom', { maxLength: 30 }),
      el('div', { className: 'fields' },
        select(c, 'gender', 'Genre', { homme: 'Homme', femme: 'Femme' }),
        input(c, 'age', 'Âge', { type: 'number', min: 18, max: 99, inputMode: 'numeric' })),
      input(c, 'role', 'Type de personnage', { maxLength: 80, placeholder: 'Ex. charmeur, sûr de lui' }),
      input(c, 'appearance', 'Physique', { maxLength: 150, placeholder: 'Ex. grand, barbe courte, cheveux ras' }),
      input(c, 'clothes', 'Vêtements', { maxLength: 150, placeholder: 'Ex. chemise blanche, veste bleu nuit' }),
      input(c, 'manners', 'Mimiques et attitude', { maxLength: 150, placeholder: 'Ex. sourit du coin des lèvres, penche la tête' }),
      select(c, 'voice', 'Voix (la même dans tous les épisodes)', VOICE_NAMES, () => { player.hidden = true; }),
      listen, player);
  }

  function drawForm() {
    const box = $('serieForm');
    box.hidden = !draft;
    if (!draft) return box.replaceChildren();
    const consent = el('input', { type: 'checkbox', id: 'serieConsent', checked: draft.consent, onchange: () => { draft.consent = consent.checked; } });
    const save = button('Enregistrer le projet', () => run(save, 'serieMsg', async () => {
      const characters = draft.characters.map(({ saved, ...c }) => ({ ...c, photo: c.photo || undefined }));
      const { kind, title, synopsis, look, aspect, setting, tone, guidelines, consent } = draft;
      const done = await api('/api/series/enregistrer', { id: draft.id, kind, title, synopsis, look, aspect, setting, tone, guidelines, consent, characters });
      current = done.id; draft = null; cast = new Set(done.characters.slice(0, 3).map(c => c.id)); script = null; episodeFor = '';
      await load(); drawForm(); drawEpisode();
      return '';
    }), 'gold');
    const looks = Object.fromEntries(STYLES.map(([id, name]) => [id, name]));
    box.replaceChildren(
      el('b', { textContent: draft.id ? 'Fiche du projet' : 'Nouveau projet' }),
      select(draft, 'kind', 'Type de projet', { serie: 'Série (épisodes)', film: 'Film (séquences)' }),
      input(draft, 'title', 'Titre', { maxLength: 80, id: 'serieTitle' }),
      input(draft, 'synopsis', 'L’histoire', { rows: 4, maxLength: 1500, placeholder: 'Ex. À Brazzaville, Paul retrouve Vanessa, qu’il n’a pas vue depuis dix ans…' }),
      el('div', { className: 'fields' },
        select(draft, 'look', 'Ambiance', looks),
        select(draft, 'aspect', 'Format', { '16:9': 'Horizontal (16:9)', '9:16': 'Vertical (9:16)', '1:1': 'Carré (1:1)' })),
      input(draft, 'setting', 'Lieux et décors', { rows: 2, maxLength: 500, placeholder: 'Ex. terrasse d’un café à Paris, fin d’après-midi' }),
      input(draft, 'tone', 'Ton', { maxLength: 150, placeholder: 'Ex. romantique et drôle' }),
      input(draft, 'guidelines', 'Consignes à respecter à chaque vidéo', { rows: 3, maxLength: 400, placeholder: 'Ex. ils se vouvoient ; jamais d’alcool à l’image' }),
      el('b', { textContent: 'Les personnages' }),
      ...draft.characters.map(characterCard),
      draft.characters.length < 6 && button('Ajouter un personnage', () => { draft.characters.push(newCharacter('femme')); drawForm(); }),
      el('label', { className: 'check' }, consent, el('span', { textContent: 'Les personnes photographiées sont majeures et m’ont donné leur accord.' })),
      save,
      button('Annuler', () => { draft = null; drawForm(); drawEpisode(); drawChips(); }),
      el('p', { className: 'msg', id: 'serieMsg' }));
  }

  function drawChips() {
    $('serieList').replaceChildren(
      ...series().map(s => {
        const b = button(s.title, () => {
          current = s.id; draft = null; script = null; episodeFor = ''; scene = null;
          cast = new Set(s.characters.slice(0, 3).map(c => c.id));
          drawForm(); drawEpisode(); drawChips(); drawEpisodes();
        }, `chip${s.id === current && !draft ? ' gold' : ''}`);
        b.setAttribute('aria-pressed', s.id === current);
        return b;
      }),
      button('+ Nouveau projet', () => edit(), 'chip'));
  }

  // ---------- l'épisode ----------
  const settings = { duration: '15', resolution: '720p', subject: '' };
  const limit = () => state.seriesInfo.limits[settings.duration];
  const unit = () => (chosen()?.kind === 'film' ? 'séquence' : 'épisode');
  const price = () => Number(settings.duration) * state.seriesInfo.rates[settings.resolution] + (cast.size + (scene ? 1 : 0)) * state.seriesInfo.imageFee;

  function drawScript() {
    const box = $('scriptBox');
    if (!box) return;
    if (!script) return box.replaceChildren();
    const people = chosen().characters.filter(c => cast.has(c.id));
    const names = Object.fromEntries(people.map(c => [c.id, c.name]));
    const counter = el('small', { id: 'wordCount' });
    const count = () => {
      const total = script.lines.reduce((s, l) => s + wordCount(l.text), 0);
      counter.textContent = `${total} mots sur ${limit().words} au plus · ${script.lines.length} répliques sur ${limit().lines} au plus`;
      counter.className = total > limit().words || script.lines.length > limit().lines ? 'msg' : '';
    };
    const make = button(`2. Générer la vidéo · ${prix(price(), 2)}`, () => run(make, 'episodeMsg', async () => {
      await api('/api/series/episode', { id: current, cast: [...cast], subject: settings.subject, duration: Number(settings.duration), resolution: settings.resolution, scene, ...script });
      await load();
      return 'Vidéo en cours de création : elle apparaîtra ci-dessous dans quelques minutes.';
    }), 'gold');
    make.id = 'makeEpisode';
    box.replaceChildren(
      el('b', { textContent: 'Le script (envoyé tel quel à la vidéo)' }),
      input(script, 'decor', 'Décor', { rows: 2, maxLength: 300 }),
      input(script, 'action', 'Actions et mimiques', { rows: 4, maxLength: 400 }),
      input(script, 'camera', 'Caméra', { maxLength: 200 }),
      ...script.lines.map((line, i) => {
        if (!names[line.who]) line.who = people[0].id;
        const text = el('textarea', { rows: 2, maxLength: 200, value: line.text, oninput: () => { line.text = text.value; count(); } });
        text.setAttribute('aria-label', `Réplique ${i + 1}`);
        return el('div', { className: 'singer' }, select(line, 'who', `Qui parle (${i + 1})`, names), text,
          button('Retirer cette réplique', () => { script.lines.splice(i, 1); drawScript(); }, 'danger'));
      }),
      script.lines.length < limit().lines && button('Ajouter une réplique', () => { script.lines.push({ who: people[0].id, text: '' }); drawScript(); }),
      counter, make);
    count();
  }

  function drawEpisode() {
    const box = $('episodeForm'), s = chosen();
    box.hidden = !s || !!draft;
    if (box.hidden) return box.replaceChildren();
    episodeFor = s.id;
    const write = button('1. Écrire le dialogue', () => run(write, 'episodeMsg', async () => {
      script = await api('/api/series/dialogue', { id: current, cast: [...cast], subject: settings.subject, duration: Number(settings.duration) });
      drawScript();
      return 'Relisez et corrigez le script, puis générez.';
    }), 'gold');
    const manual = button('Écrire moi-même les répliques', () => {
      const first = s.characters.find(c => cast.has(c.id));
      if (!first) return void ($('episodeMsg').textContent = 'Choisissez d’abord les personnages.');
      script = { decor: s.setting || '', action: '', camera: '', lines: [{ who: first.id, text: '' }] };
      drawScript();
    });
    const subject = input(settings, 'subject', 'Sujet du dialogue', { rows: 4, maxLength: 1500,
      placeholder: 'Ex. Paul invite Vanessa à dîner au restaurant. Vanessa hésite, mais l’insistance de Paul finit par payer : elle accepte.' });
    const preview = el('img', { alt: '', src: scene || '' });
    preview.hidden = !scene;
    box.replaceChildren(
      el('b', { textContent: `${s.kind === 'film' ? 'Nouvelle séquence' : 'Nouvel épisode'} · ${s.title}` }),
      button('Fiche du projet et personnages', () => edit(s)),
      el('span', { textContent: `Personnages de cette ${unit() === 'épisode' ? 'vidéo' : 'séquence'} (3 au plus)` }),
      el('div', { className: 'chips' }, ...s.characters.map(c => {
        const tick = el('input', { type: 'checkbox', checked: cast.has(c.id) });
        tick.onchange = () => {
          if (tick.checked && cast.size >= 3) { tick.checked = false; $('episodeMsg').textContent = 'Trois personnages au plus par épisode.'; return; }
          cast[tick.checked ? 'add' : 'delete'](c.id); script = null; drawScript();
        };
        return el('label', { className: 'chip' }, tick, el('img', { alt: '', src: `/series/${s.id}/${c.photo}`, className: 'face' }), el('span', { textContent: c.name }));
      })),
      subject,
      el('div', { className: 'fields' },
        select(settings, 'duration', 'Durée', { 15: '15 secondes', 10: '10 secondes' }, drawScript),
        select(settings, 'resolution', 'Qualité', { '720p': '720p (HD)', '480p': '480p (essai moins cher)' }, drawScript)),
      photoInput('Photo de départ de la vidéo (facultative)', data => { scene = data; preview.src = data; preview.hidden = false; drawScript(); }, 'episodeMsg'),
      preview,
      write, manual,
      el('div', { id: 'scriptBox', className: 'tool' }),
      el('p', { className: 'msg', id: 'episodeMsg' }),
      button('Supprimer le projet', async () => {
        if (!confirm(`Supprimer le projet « ${s.title} » et ses personnages ? Les vidéos déjà créées sont gardées.`)) return;
        try { await api('/api/series/supprimer', { id: s.id }); current = ''; script = null; await load(); drawEpisode(); drawChips(); drawEpisodes(); }
        catch (e) { $('episodeMsg').textContent = e.message; }
      }, 'danger'));
    drawScript();
  }

  function drawEpisodes() {
    const mine = (state?.jobs || []).filter(j => j.serieId && j.serieId === current);
    $('episodesTitle').hidden = !current;
    $('episodes').hidden = !current;
    if (current) gallery('episodes', mine.map(videoItem));
  }

  // appelé à chaque rafraîchissement : les formulaires ouverts ne sont pas reconstruits (la saisie est gardée)
  window.renderSeries = () => {
    if (!state) return;
    if (current && !chosen()) current = '';
    if (!current && !draft && series().length) { current = series()[0].id; cast = new Set(chosen().characters.slice(0, 3).map(c => c.id)); }
    if (!series().length && !draft) edit(); else drawChips();
    if (!draft && episodeFor !== current) drawEpisode();
    drawEpisodes();
  };

  // repart du script d'un épisode existant
  window.reuseEpisode = job => {
    const s = series().find(x => x.id === job.serieId);
    if (!s) return alert('Ce projet a été supprimé.');
    current = s.id; draft = null; scene = null;
    cast = new Set(job.script.cast.filter(id => s.characters.some(c => c.id === id)));
    Object.assign(settings, { subject: job.script.subject, duration: String(job.duration), resolution: job.resolution });
    script = { decor: job.script.decor, action: job.script.action, camera: job.script.camera, lines: job.script.lines.map(l => ({ ...l })) };
    episodeFor = '';
    go('series'); drawForm(); drawEpisode(); drawChips(); drawEpisodes();
    $('episodeForm').scrollIntoView({ block: 'start' });
  };
})();
