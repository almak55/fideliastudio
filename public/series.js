// Écran « Films & Séries » : la fiche du projet et ses personnages, puis le script de chaque séquence ou épisode.
// Utilise $, el, button, api, load, state, run, gallery, videoItem, smallPhoto, prix, short et STYLES de index.html.
'use strict';
(() => {
  const VOICE_NAMES = { rex: 'Rex · homme, assuré', leo: 'Leo · homme, autoritaire', ara: 'Ara · femme, chaleureuse', eve: 'Eve · femme, énergique', sal: 'Sal · neutre, posée',
    zagan: 'Zagan · puissante, dramatique', orion: 'Orion · profonde, cinéma', atlas: 'Atlas · assurée, imposante', perseus: 'Perseus · forte, confiante', helix: 'Helix · vive, intense', sirius: 'Sirius · espiègle, malicieuse', cosmo: 'Cosmo · vive, curieuse', carina: 'Carina · douce, apaisante', luna: 'Luna · douce, patiente', iris: 'Iris · enjouée, charmante', helios: 'Helios · joyeuse, dynamique', zenith: 'Zenith · nette, déterminée', kepler: 'Kepler · charismatique', castor: 'Castor · décontractée', altair: 'Altair · élégante, raffinée', lux: 'Lux · calme, sage', naksh: 'Naksh · chaleureuse, accent indien', rigel: 'Rigel · posée, accent australien', celeste: 'Celeste · rassurante', ursa: 'Ursa · amicale, régulière', lumen: 'Lumen · chaleureuse, claire', aurora: 'Aurora · sereine, lumineuse', liora: 'Liora · calme, posée' };
  let current = '', draft = null, cast = new Set(), used = new Set(), script = null, scene = null, episodeFor = '';
  const KINDS = { lieu: '📍 Lieu', vehicule: '🚓 Véhicule', objet: '📦 Objet' };
  const EXAMPLES = { lieu: ['Ex. la maison de Kévin', 'Ex. villa blanche, portail noir, manguier dans la cour'],
    vehicule: ['Ex. le véhicule de police', 'Ex. pick-up bleu, gyrophare allumé'], objet: ['Ex. l’amulette', 'Ex. pierre noire gravée, cordon rouge'] };
  const emptyExtra = () => ({ kind: 'lieu', name: '', description: '', photo: '' });
  let extra = emptyExtra(), adding = false; // lieu, véhicule ou objet en cours d'ajout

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
          current = s.id; draft = null; script = null; episodeFor = ''; scene = null; used = new Set(); extra = { name: '', description: '', photo: '' };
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
  const price = () => Number(settings.duration) * state.seriesInfo.rates[settings.resolution] + (cast.size + used.size + (scene ? 1 : 0)) * state.seriesInfo.imageFee;

  function drawScript() {
    const box = $('scriptBox');
    if (!box) return;
    if (!script) return box.replaceChildren();
    const people = chosen().characters.filter(c => cast.has(c.id));
    if (!people.length) script.lines = [];
    const names = Object.fromEntries(people.map(c => [c.id, c.name]));
    const counter = el('small', { id: 'wordCount' });
    const count = () => {
      const total = script.lines.reduce((s, l) => s + wordCount(l.text), 0);
      counter.textContent = `${total} mots sur ${limit().words} au plus · ${script.lines.length} répliques sur ${limit().lines} au plus`;
      counter.className = total > limit().words || script.lines.length > limit().lines ? 'msg' : '';
    };
    const make = button(`2. Générer la vidéo · ${prix(price(), 2)}`, () => run(make, 'episodeMsg', async () => {
      await api('/api/series/episode', { id: current, cast: [...cast], elements: [...used], subject: settings.subject, duration: Number(settings.duration), resolution: settings.resolution, scene, ...script });
      await load();
      return 'Vidéo en cours de création : elle apparaîtra ci-dessous dans quelques minutes.';
    }), 'gold');
    make.id = 'makeEpisode';
    box.replaceChildren(
      el('b', { textContent: 'Le script (envoyé tel quel à la vidéo)' }),
      input(script, 'decor', 'Décor', { rows: 2, maxLength: 300 }),
      input(script, 'action', 'Actions et mimiques', { rows: 4, maxLength: 400 }),
      input(script, 'camera', 'Caméra', { maxLength: 200 }),
      ...(people.length ? script.lines : []).map((line, i) => {
        if (!names[line.who]) line.who = people[0]?.id;
        const text = el('textarea', { rows: 2, maxLength: 200, value: line.text, oninput: () => { line.text = text.value; count(); } });
        text.setAttribute('aria-label', `Réplique ${i + 1}`);
        return el('div', { className: 'singer' }, select(line, 'who', `Qui parle (${i + 1})`, names), text,
          button('Retirer cette réplique', () => { script.lines.splice(i, 1); drawScript(); }, 'danger'));
      }),
      people.length > 0 && script.lines.length < limit().lines && button('Ajouter une réplique', () => { script.lines.push({ who: people[0].id, text: '' }); drawScript(); }),
      counter, make);
    count();
  }

  function drawEpisode() {
    const box = $('episodeForm'), s = chosen();
    box.hidden = !s || !!draft;
    if (box.hidden) return box.replaceChildren();
    episodeFor = s.id;
    const write = button('1. Écrire le script', () => run(write, 'episodeMsg', async () => {
      script = await api('/api/series/dialogue', { id: current, cast: [...cast], elements: [...used], subject: settings.subject, duration: Number(settings.duration) });
      drawScript();
      return 'Relisez et corrigez le script, puis générez.';
    }), 'gold');
    const manual = button('Écrire le script moi-même', () => {
      const first = s.characters.find(c => cast.has(c.id));
      script = { decor: s.setting || '', action: settings.subject, camera: '', lines: first ? [{ who: first.id, text: '' }] : [] };
      drawScript();
    });
    const subject = input(settings, 'subject', 'Ce qui se passe (actions et dialogue)', { rows: 4, maxLength: 1500,
      placeholder: 'Ex. Paul sort de chez lui, monte dans la voiture et démarre. Ou : Paul invite Vanessa à dîner, elle hésite puis accepte.' });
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
      referencePhotos(s),
      photoInput('Photo de départ de la vidéo (facultative)', data => { scene = data; preview.src = data; preview.hidden = false; drawScript(); }, 'episodeMsg'),
      preview,
      subject,
      el('div', { className: 'fields' },
        select(settings, 'duration', 'Durée', { 15: '15 secondes', 10: '10 secondes' }, drawScript),
        select(settings, 'resolution', 'Qualité', { '720p': '720p (HD)', '480p': '480p (essai moins cher)' }, drawScript)),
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

  // voiture, maison, objet… : importés ou créés par l'IA, gardés dans le projet
  function referencePhotos(s) {
    const list = el('div', { className: 'chips' }, ...(s.elements || []).map(e => {
      const tick = el('input', { type: 'checkbox', checked: used.has(e.id) });
      tick.onchange = () => {
        if (tick.checked && used.size >= 4) { tick.checked = false; $('elementMsg').textContent = 'Quatre au plus par vidéo.'; return; }
        used[tick.checked ? 'add' : 'delete'](e.id); drawScript();
      };
      const remove = button('✕', async () => {
        if (!confirm(`Retirer la photo « ${e.name} » du projet ?`)) return;
        try { await api('/api/series/element/supprimer', { id: s.id, element: e.id }); used.delete(e.id); await load(); drawEpisode(); }
        catch (err) { $('elementMsg').textContent = err.message; }
      }, 'danger');
      remove.setAttribute('aria-label', `Retirer ${e.name}`);
      return el('span', { className: 'chip element' }, el('label', { className: 'check' }, tick, el('img', { alt: '', src: `/series/${s.id}/${e.photo}`, className: 'face' }), el('span', { textContent: `${KINDS[e.kind || 'objet'].split(' ')[0]} ${e.name}` })), remove);
    }));
    const preview = el('img', { alt: '', src: extra.photo });
    preview.hidden = !extra.photo;
    const show = data => { extra.photo = data; preview.src = data; preview.hidden = false; };
    const create = state.imagePrice > 0 && button(`✨ Créer l’image par IA · ${prix(state.imagePrice, 2)}`, () => run(create, 'elementMsg', async () => {
      const text = [extra.name, extra.description].filter(Boolean).join(' : ');
      if (!text) return 'Donnez d’abord un nom et une description.';
      const made = await api('/api/image-video', { prompt: `${text}. ${extra.kind === 'lieu' ? 'Vue d’ensemble du lieu' : 'Vu en entier'}, sans personne.`, aspect: s.aspect, look: s.look });
      show(await smallPhoto(await (await fetch(made.url)).blob()));
      return 'Image créée. Enregistrez-la si elle vous convient.';
    }));
    const add = button('Enregistrer dans le projet', () => run(add, 'elementMsg', async () => {
      const made = await api('/api/series/element', { id: s.id, ...extra }), ticked = used.size < 4;
      if (ticked) used.add(made.id);
      extra = { ...emptyExtra(), kind: extra.kind }; adding = false;
      await load(); drawEpisode(); // l'écran est redessiné : le message va dans le nouveau bloc
      $('elementMsg').textContent = `« ${made.name} » est enregistré dans le projet${ticked ? ' et coché pour cette vidéo' : ''}.`;
    }), 'gold');
    const name = input(extra, 'name', 'Nom', { maxLength: 40 }), description = input(extra, 'description', 'Description (facultative)', { maxLength: 150 });
    const hint = () => { [name.querySelector('input').placeholder, description.querySelector('input').placeholder] = EXAMPLES[extra.kind]; };
    hint();
    const form = el('div', { className: 'box tool' },
      select(extra, 'kind', 'Type', KINDS, hint), name, description, photoInput('Importer la photo', show, 'elementMsg'), create, preview, add);
    form.hidden = !adding;
    const open = button('+ Ajouter un lieu, un véhicule, un objet', () => { adding = !adding; form.hidden = !adding; open.setAttribute('aria-expanded', adding); });
    open.setAttribute('aria-expanded', adding);
    return el('div', { className: 'tool' },
      el('span', { textContent: 'Lieux, véhicules et objets du projet (cochez ceux de cette vidéo, 4 au plus)' }),
      (s.elements || []).length ? list : el('small', { textContent: 'Aucun pour le moment. Vous pouvez en ajouter à tout moment.' }),
      open, form, el('p', { className: 'msg', id: 'elementMsg' }));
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
    used = new Set((job.script.elements || []).filter(id => (s.elements || []).some(e => e.id === id)));
    Object.assign(settings, { subject: job.script.subject, duration: String(job.duration), resolution: job.resolution });
    script = { decor: job.script.decor, action: job.script.action, camera: job.script.camera, lines: job.script.lines.map(l => ({ ...l })) };
    episodeFor = '';
    go('series'); drawForm(); drawEpisode(); drawChips(); drawEpisodes();
    $('episodeForm').scrollIntoView({ block: 'start' });
  };
})();
