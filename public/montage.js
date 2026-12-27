// Montage intelligent : import depuis l'appareil, réglages par plan, transitions, textes, superpositions et pistes audio.
// Utilise $, el, button, api, load, state, open, remove, run et short de index.html.
'use strict';

const edit = { clips: [], texts: [], overlays: [], tracks: [] };
const sameClip = a => b => a.kind === b.kind && a.id === b.id && a.name === b.name;
let available = [], sounds = []; // plans et sons qu'on peut choisir

const TRANSITION_NAMES = { coupe: 'Coupe franche', fondu: 'Fondu enchaîné', noir: 'Fondu au noir', blanc: 'Fondu au blanc', flou: 'Flou', glisse: 'Glissement', volet: 'Volet', cercle: 'Ouverture en cercle', dissolution: 'Dissolution', zoom: 'Zoom' };
const FILTER_NAMES = { '': 'Aucun', cinema: 'Cinéma', noir: 'Noir et blanc', chaud: 'Chaud', froid: 'Froid', vif: 'Couleurs vives', vintage: 'Vintage' };
const POSITIONS = { 'bas-droite': 'Incrustation en bas à droite', 'bas-gauche': 'Incrustation en bas à gauche', 'haut-droite': 'Incrustation en haut à droite', 'haut-gauche': 'Incrustation en haut à gauche', centre: 'Au centre',
  gauche: 'Écran partagé : à gauche', droite: 'Écran partagé : à droite', haut: 'Écran partagé : en haut', bas: 'Écran partagé : en bas', fondu: 'Surimpression (les deux mêlées)' };

// ---------- petits réglages liés à un objet ----------
const option = (value, textContent) => el('option', { value, textContent });
function choice(label, target, key, choices, after) {
  const node = el('select', {}, ...Object.entries(choices).map(([v, t]) => option(v, t)));
  node.value = target[key] ?? Object.keys(choices)[0];
  node.onchange = () => { target[key] = node.value; after?.(); };
  return el('label', { className: 'f' }, el('span', { textContent: label }), node);
}
function number(label, target, key, placeholder = '0', after) {
  const node = el('input', { type: 'number', min: 0, step: 0.5, inputMode: 'decimal', placeholder, value: target[key] ?? '' });
  node.dataset.key = key;
  node.oninput = () => { target[key] = node.value; after?.(); };
  return el('label', { className: 'f' }, el('span', { textContent: label }), node);
}
function level(label, target, key, max) {
  const out = el('output', { textContent: `${target[key] ?? 100} %` });
  const node = el('input', { type: 'range', min: 0, max, step: 10, value: target[key] ?? 100, oninput: () => { target[key] = node.value; out.textContent = `${node.value} %`; } });
  return el('label', { className: 'vol' }, label, node, out);
}
function check(label, target, key) {
  const node = el('input', { type: 'checkbox', checked: !!target[key], onchange: () => { target[key] = node.checked; } });
  node.dataset.key = key;
  return el('label', { className: 'tickbox' }, node, label);
}
const group = (...content) => el('div', { className: 'fields' }, ...content);

// ---------- durées ----------
const clipSeconds = c => {
  if (c.type === 'image') return Number(c.opts.length) || Number($('photoSeconds').value);
  const full = c.duration || 0, start = Number(c.opts.start) || 0, end = Number(c.opts.end) > start ? Math.min(Number(c.opts.end), full || Number(c.opts.end)) : full;
  return Math.max(0, end - start) / (Number(c.opts.speed) || 1);
};
function filmSeconds() {
  let total = 0;
  edit.clips.forEach((c, i) => {
    total += clipSeconds(c);
    if (i < edit.clips.length - 1 && (c.opts.transition || $('filmTransition').value) !== 'coupe') total -= Math.min(Number($('transitionSeconds').value), clipSeconds(c) / 2, clipSeconds(edit.clips[i + 1]) / 2);
  });
  return total;
}
const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
function showLength() { $('filmLength').textContent = edit.clips.length ? `Durée estimée : ${clock(filmSeconds())} (10 minutes au plus)` : ''; }

// ---------- plans disponibles ----------
// les plans choisis sont cochés et portent leur place dans le film
function renderSources() {
  $('sources').replaceChildren(...available.map(c => {
    const place = edit.clips.findIndex(sameClip(c));
    const card = el('button', { type: 'button', className: place < 0 ? 'card pick' : 'card pick on', onclick: () => {
      const i = edit.clips.findIndex(sameClip(c));
      if (i < 0) edit.clips.push({ ...c, opts: {} }); else edit.clips.splice(i, 1);
      renderTimeline();
    } }, c.thumb(), el('span', {}, el('small', { textContent: c.label })));
    card.setAttribute('aria-pressed', place >= 0);
    if (place >= 0) card.append(el('i', { className: 'badge', textContent: `✓ ${place + 1}` }));
    return card;
  }));
  if (!available.length) $('sources').append(el('span', { className: 'empty', textContent: 'Importez des vidéos ou créez-en dans l’application.' }));
}

// ---------- réglages d'un plan ----------
function clipSettings(c) {
  const o = c.opts, body = el('div', { className: 'settings' });
  if (c.type === 'video') {
    const player = el('video', { controls: true, playsInline: true, preload: 'none', poster: c.poster || '' });
    const from = number('Début (s)', o, 'start', '0', showLength), to = number('Fin (s)', o, 'end', 'fin', showLength);
    const here = (field, key) => () => { o[key] = Math.round(player.currentTime * 10) / 10; field.querySelector('input').value = o[key]; showLength(); };
    body.append(player, el('div', { className: 'row' }, button('Début ici', here(from, 'start')), button('Fin ici', here(to, 'end'))),
      group(from, to, choice('Vitesse', o, 'speed', { 1: 'Normale', 0.5: 'Ralenti x0,5', 0.75: 'Ralenti x0,75', 1.5: 'Accéléré x1,5', 2: 'Accéléré x2', 4: 'Accéléré x4' }, showLength)));
    body.open = () => { if (!player.getAttribute('src')) player.src = c.url; };
  } else body.append(group(number('Durée (s)', o, 'length', $('photoSeconds').value, showLength)));
  body.append(
    group(choice('Cadrage', o, 'fit', { fill: 'Remplir l’écran', blur: 'Entier, fond flouté', bars: 'Entier, bandes noires' }), choice('Filtre', o, 'filter', FILTER_NAMES),
      choice('Rotation', o, 'rotate', { 0: 'Aucune', 90: '90° à droite', 180: '180°', 270: '90° à gauche' })),
    group(check('Effet miroir', o, 'mirror'), check('Améliorer l’image', o, 'enhance'), ...(c.type === 'video' ? [check('Stabiliser', o, 'stabilize'), check('Zoom lent', o, 'zoom')] : [])),
  );
  if (c.type === 'video') body.append(el('b', { textContent: 'Son de ce plan' }), level('Volume', o, 'volume', 300),
    group(check('Couper le son', o, 'mute'), check('Réduire le bruit', o, 'denoise'), check('Clarifier la voix', o, 'clarity'), check('Supprimer les silences', o, 'silences')),
    group(number('Fondu d’entrée (s)', o, 'fadeIn'), number('Fondu de sortie (s)', o, 'fadeOut')));
  return body;
}

function renderTimeline() {
  const move = (i, d) => { [edit.clips[i], edit.clips[i + d]] = [edit.clips[i + d], edit.clips[i]]; renderTimeline(); };
  $('timeline').replaceChildren(...edit.clips.map((c, i) => {
    const up = button('Monter', () => move(i, -1)), down = button('Descendre', () => move(i, 1));
    up.disabled = !i; down.disabled = i === edit.clips.length - 1;
    const settings = clipSettings(c), panel = el('details', { open: !!c.shown }, el('summary', { textContent: 'Réglages du plan' }), settings);
    panel.ontoggle = () => { c.shown = panel.open; if (panel.open) settings.open?.(); };
    if (c.shown) settings.open?.();
    const next = i < edit.clips.length - 1 && choice('Vers le plan suivant', c.opts, 'transition', { '': 'Comme le film', ...TRANSITION_NAMES }, showLength);
    return el('div', { className: 'shotline' },
      el('div', { className: 'row' }, el('span', { className: 'mini' }, c.thumb()), el('span', { textContent: `${i + 1}. ${c.label}`, style: 'flex:1 1 160px' })),
      el('div', { className: 'row' }, up, down, button('Dupliquer', () => { edit.clips.splice(i + 1, 0, { ...c, opts: { ...c.opts }, shown: false }); renderTimeline(); }),
        button('Retirer', () => { edit.clips.splice(i, 1); renderTimeline(); }, 'danger')),
      panel, next || '');
  }));
  if (!edit.clips.length) $('timeline').append(el('span', { className: 'empty', textContent: 'Aucun plan pour le moment.' }));
  showLength();
  renderSources();
}

// ---------- textes ----------
const TEXT_STYLES = { titre: 'Grand titre', soustitre: 'Sous-titre', bandeau: 'Bandeau (nom, lieu)', simple: 'Texte simple' };
const TEXT_PLACES = { centre: 'Au centre', haut: 'En haut', bas: 'En bas' };
const COLORS = { '#ffffff': 'Blanc', '#f6c760': 'Or', '#ff4d4f': 'Rouge', '#7fd4ff': 'Bleu clair', '#111111': 'Noir' };
const usualPlace = style => (style === 'soustitre' || style === 'bandeau' ? 'bas' : 'centre');
function outputSize() {
  const [w, h] = { '16:9': [1280, 720], '9:16': [720, 1280], '1:1': [720, 720], '4:5': [720, 900] }[$('filmAspect').value], k = $('filmQuality').value === '1080' ? 1.5 : 1;
  return [w * k, h * k];
}
// le texte est dessiné ici, sur une image transparente à la taille du film : accents et aperçu exacts
function textImage(t, width, height) {
  const cv = el('canvas', { width, height }), c = cv.getContext('2d'), unit = Math.min(width, height);
  const style = t.style || 'titre', size = unit * ({ titre: 0.1, soustitre: 0.055, bandeau: 0.052, simple: 0.06 })[style] * ({ petit: 0.75, moyen: 1, grand: 1.4 })[t.size || 'moyen'];
  c.font = `${style === 'titre' ? 800 : 600} ${size}px system-ui, sans-serif`;
  c.textBaseline = 'middle';
  const max = width * (style === 'bandeau' ? 0.7 : 0.88), lines = [];
  for (const paragraph of String(t.text || '').split('\n')) {
    let line = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      if (line && c.measureText(`${line} ${word}`).width > max) { lines.push(line); line = word; } else line = line ? `${line} ${word}` : word;
    }
    if (line) lines.push(line);
  }
  const step = size * 1.25, block = lines.length * step, color = t.color || '#ffffff';
  const place = t.place || usualPlace(style);
  const top = place === 'haut' ? height * 0.07 : place === 'bas' ? height * 0.93 - block : (height - block) / 2;
  if (style === 'bandeau') {
    const wide = Math.max(...lines.map(l => c.measureText(l).width), 0) + size * 1.4, x = width * 0.05;
    c.fillStyle = 'rgba(10,12,20,.78)'; c.fillRect(x, top - size * 0.25, wide, block + size * 0.5);
    c.fillStyle = '#f6c760'; c.fillRect(x, top - size * 0.25, size * 0.22, block + size * 0.5);
    c.textAlign = 'left'; c.fillStyle = color;
    lines.forEach((l, i) => c.fillText(l, x + size * 0.75, top + step * (i + 0.5)));
  } else {
    c.textAlign = 'center'; c.lineJoin = 'round'; c.lineWidth = size * 0.14; c.strokeStyle = color === '#111111' ? 'rgba(255,255,255,.85)' : 'rgba(0,0,0,.8)';
    c.fillStyle = color;
    lines.forEach((l, i) => { const y = top + step * (i + 0.5); c.strokeText(l, width / 2, y); c.fillText(l, width / 2, y); });
  }
  return cv;
}
function renderTexts() {
  $('textList').replaceChildren(...edit.texts.map((t, i) => {
    const preview = el('div', { className: 'textview' });
    const draw = () => { const [w, h] = outputSize(); preview.replaceChildren(textImage(t, Math.round(w / 3), Math.round(h / 3))); };
    const text = el('textarea', { rows: 2, maxLength: 200, value: t.text || '', placeholder: 'Votre texte', ariaLabel: 'Texte', oninput: () => { t.text = text.value; draw(); } });
    draw();
    return el('div', { className: 'item' }, preview, text,
      group(choice('Style', t, 'style', TEXT_STYLES, () => renderTexts()), choice('Place', { place: t.place || usualPlace(t.style) }, 'place', TEXT_PLACES), choice('Couleur', t, 'color', COLORS, draw), choice('Taille', t, 'size', { moyen: 'Moyenne', petit: 'Petite', grand: 'Grande' }, draw)),
      group(number('Apparaît à (s)', t, 'at'), number('Durée (s)', t, 'duration', '4')),
      button('Retirer ce texte', () => { edit.texts.splice(i, 1); renderTexts(); }, 'danger'));
  }));
  $('textList').querySelectorAll('.item').forEach((node, i) => {
    const t = edit.texts[i], place = node.querySelectorAll('select')[1];
    place.onchange = () => { t.place = place.value; const [w, h] = outputSize(); node.querySelector('.textview').replaceChildren(textImage(t, Math.round(w / 3), Math.round(h / 3))); };
  });
}

// ---------- superpositions et pistes audio ----------
function sourcePicker(label, items, target) {
  const node = el('select', {}, ...items.map((s, i) => option(String(i), s.label)));
  const found = items.findIndex(s => target.ref && sameClip(target.ref)(s));
  node.value = String(Math.max(0, found));
  target.ref = items[Math.max(0, found)];
  node.onchange = () => { target.ref = items[Number(node.value)]; };
  return el('label', { className: 'f wide' }, el('span', { textContent: label }), node);
}
function renderOverlays() {
  $('overlayList').replaceChildren(...edit.overlays.map((v, i) => el('div', { className: 'item' },
    sourcePicker('Vidéo ou image par-dessus', available, v),
    group(choice('Disposition', v, 'position', POSITIONS), choice('Taille de l’incrustation', v, 'size', { moyen: 'Moyenne', petit: 'Petite', grand: 'Grande' })),
    group(number('Apparaît à (s)', v, 'at'), number('Durée (s)', v, 'duration', '5'), number('Début dans la vidéo (s)', v, 'from')),
    group(check('Garder son son', v, 'sound'), check('Retirer le fond vert', v, 'chroma')),
    button('Retirer', () => { edit.overlays.splice(i, 1); renderOverlays(); }, 'danger'))));
}
function renderTracks() {
  $('trackList').replaceChildren(...edit.tracks.map((t, i) => el('div', { className: 'item' },
    sourcePicker('Son', sounds, t),
    level('Volume', t, 'volume', 300),
    group(number('Commence à (s)', t, 'at'), number('Début dans le son (s)', t, 'from'), number('Fondu d’entrée (s)', t, 'fadeIn'), number('Fondu de sortie (s)', t, 'fadeOut')),
    group(check('Répéter en boucle', t, 'loop'), check('Baisser sous les voix', t, 'duck'), check('Réduire le bruit', t, 'denoise'), check('Niveau normalisé', t, 'normalize'), check('Clarifier la voix', t, 'clarity'), check('Écho', t, 'echo')),
    el('div', { className: 'row' }, button('Dupliquer la piste', () => { edit.tracks.splice(i + 1, 0, { ...t }); renderTracks(); }), button('Retirer', () => { edit.tracks.splice(i, 1); renderTracks(); }, 'danger')))));
}
$('addText').onclick = () => { edit.texts.push({ text: '', style: 'titre', at: '', duration: '' }); renderTexts(); };
$('addOverlay').onclick = () => {
  if (!available.length) return void ($('overlayMsg').textContent = 'Importez d’abord une vidéo ou une image.');
  if (edit.overlays.length >= 4) return void ($('overlayMsg').textContent = '4 superpositions au plus.');
  $('overlayMsg').textContent = ''; edit.overlays.push({ ref: available[0] }); renderOverlays();
};
$('addTrack').onclick = () => {
  if (!sounds.length) return void ($('trackMsg').textContent = 'Importez d’abord un fichier audio.');
  if (edit.tracks.length >= 6) return void ($('trackMsg').textContent = '6 pistes au plus.');
  $('trackMsg').textContent = ''; edit.tracks.push({ ref: sounds[0] }); renderTracks();
};
for (const id of ['filmTransition', 'transitionSeconds', 'photoSeconds']) $(id).addEventListener('change', showLength);
for (const id of ['filmAspect', 'filmQuality']) $(id).addEventListener('change', renderTexts);
for (const id of ['volVoice', 'volMusic', 'volClips']) $(id).oninput = () => { $(id).nextElementSibling.textContent = `${$(id).value} %`; };

// ---------- import depuis l'appareil ----------
function send(file, kind, progress) {
  return new Promise((ok, fail) => {
    const r = new XMLHttpRequest();
    r.open('POST', '/api/media/importer');
    r.setRequestHeader('Content-Type', 'application/octet-stream');
    r.setRequestHeader('X-Media-Type', kind);
    r.setRequestHeader('X-Nom', encodeURIComponent(file.name.replace(/\.[^.]+$/, '')));
    r.upload.onprogress = e => { if (e.lengthComputable) progress(Math.round(100 * e.loaded / e.total)); };
    r.onload = () => { let d; try { d = JSON.parse(r.responseText); } catch { return fail(new Error(`Le serveur ne répond pas (code ${r.status}).`)); } r.status < 300 ? ok(d) : fail(new Error(d.error)); };
    r.onerror = () => fail(new Error('Envoi interrompu : vérifiez la connexion.'));
    r.send(file);
  });
}
for (const input of document.querySelectorAll('[data-import]')) input.onchange = async () => {
  const files = [...input.files]; input.value = '';
  const message = input.closest('section').querySelector('[data-importmsg]');
  const errors = [];
  for (const [i, file] of files.entries()) {
    try {
      if (file.size > 250e6) throw new Error('fichier trop gros (250 Mo au plus).');
      const sent = await send(file, input.dataset.import, p => { message.textContent = `Envoi ${i + 1} sur ${files.length} : ${p} %`; });
      // dans le sous-titrage, la vidéo importée devient la vidéo choisie
      if (input.closest('[data-view="soustitres"]')) window.chooseForSubtitles?.(sent.id);
      if (input.closest('[data-view="transformer"]')) window.chooseForTransform?.(sent.id);
    } catch (e) { errors.push(`${file.name} : ${e.message}`); }
  }
  await load();
  message.textContent = errors.join(' ') || 'Fichiers reçus. Ils sont prêts après une courte préparation.';
};

function renderImports() {
  const items = state.media || [];
  $('importCount').textContent = `Mes imports (${items.length}) · ${Math.round((state.mediaUsage?.used || 0) / 1e6)} Mo sur ${Math.round((state.mediaUsage?.max || 0) / 1e6)}`;
  const signature = JSON.stringify(items.map(m => [m.id, m.status]));
  if ($('importList').dataset.signature === signature) return; // ne coupe pas une écoute en cours
  $('importList').dataset.signature = signature;
  $('importList').replaceChildren(...items.map(m => el('div', { className: 'item' },
    el('div', { className: 'row' }, el('span', { textContent: `${m.name}${m.duration ? ` · ${clock(m.duration)}` : ''}`, style: 'flex:1 1 160px' }),
      button('Supprimer', () => { $('importList').dataset.signature = ''; remove('/api/media/supprimer', m.id, 'ce fichier importé'); }, 'danger')),
    m.status === 'en cours' ? el('p', { className: 'msg', textContent: 'Préparation en cours…' }) : m.error ? el('p', { className: 'msg', textContent: m.error })
      : m.kind === 'audio' ? el('audio', { controls: true, preload: 'none', src: `/importes/${m.file}` }) : '')));
  if (!items.length) $('importList').append(el('span', { className: 'empty', textContent: 'Aucun fichier importé.' }));
}

function renderMontage() {
  const ready = (state.media || []).filter(m => m.status === 'prêt');
  const thumb = (src, text) => () => src ? el('img', { src, alt: '', loading: 'lazy' }) : el('span', { className: 'thumb', textContent: text });
  available = [
    ...ready.filter(m => m.kind !== 'audio').map(m => ({ kind: 'import', id: m.id, name: m.file, type: m.kind, label: `Import : ${m.name}`, duration: m.duration, url: `/importes/${m.file}`,
      poster: m.poster && `/importes/${m.poster}`, thumb: thumb(m.kind === 'image' ? `/importes/${m.file}` : m.poster && `/importes/${m.poster}`, '▶ Vidéo') })),
    ...state.jobs.filter(j => j.file).map(j => ({ kind: 'video', id: j.id, type: 'video', label: videoName(j), duration: Number(j.duration) || 0, url: `/videos/${j.file}`, poster: j.poster && `/videos/${j.poster}`, thumb: thumb(j.poster && `/videos/${j.poster}`, '▶ Vidéo') })),
    ...state.photos.flatMap(p => [p.original, ...p.files.map(f => f.file)].filter(Boolean).map(name => ({ kind: 'photo', id: p.id, name, type: 'image', label: `Photo ${p.day} (${name.split('.')[0]})`, thumb: thumb(`/photos/${p.id}/${name}`) })))];
  sounds = [
    ...ready.filter(m => m.kind === 'audio').map(m => ({ kind: 'import', id: m.id, label: `Import : ${m.name}` })),
    ...state.songs.filter(m => m.file).map(m => ({ kind: 'song', id: m.id, label: `Musique : ${m.title}` })),
    ...state.voices.filter(v => v.file).map(v => ({ kind: 'voice', id: v.id, label: `Narration : ${short(v.text, 40)}` }))];
  // un élément supprimé quitte le montage
  const known = a => available.some(sameClip(a));
  edit.clips = edit.clips.filter(known);
  edit.overlays = edit.overlays.filter(v => known(v.ref));
  edit.tracks = edit.tracks.filter(t => sounds.some(sameClip(t.ref)));
  for (const [id, items, none] of [['filmVoice', state.voices.filter(v => v.file).map(v => [v.id, short(v.text, 45)]), 'Sans narration'], ['filmMusic', state.songs.filter(m => m.file).map(m => [m.id, m.title]), 'Sans musique']]) {
    const chosen = $(id).value;
    $(id).replaceChildren(option('', none), ...items.map(([v, t]) => option(v, t)));
    $(id).value = items.some(i => i[0] === chosen) ? chosen : '';
  }
  renderImports();
  // on ne redessine pas pendant une saisie ou une lecture
  const busy = id => $(id).contains(document.activeElement) || [...$(id).querySelectorAll('video')].some(v => !v.paused);
  if (busy('timeline')) renderSources(); else renderTimeline();
  if (!busy('overlayList')) renderOverlays();
  if (!busy('trackList')) renderTracks();
  if (!state.montageReady) $('filmMsg').textContent = 'Outil de montage (ffmpeg) absent du serveur.';
}

// les vidéos d'un scénario, placées dans l'ordre sur l'écran de montage
function assembleVideos(ids, title, aspect) {
  $('filmTitle').value = String(title || '').slice(0, 80);
  $('filmAspect').value = [...$('filmAspect').options].some(o => o.value === aspect) ? aspect : '16:9';
  $('filmAspect').dispatchEvent(new Event('change'));
  go('montage'); // prépare la liste des plans disponibles
  edit.clips = ids.map(id => available.find(c => c.kind === 'video' && c.id === id)).filter(Boolean).map(c => ({ ...c, opts: {} }));
  renderTimeline();
  $('filmMsg').textContent = `${edit.clips.length} plan(s) placés dans l’ordre. Vérifiez, puis touchez « Assembler le film ».`;
  $('assemble').scrollIntoView({ block: 'center' });
}

// ---------- envoi ----------
function request() {
  const [width, height] = outputSize();
  const ref = s => ({ kind: s.kind, id: s.id, name: s.name });
  return { title: $('filmTitle').value,
    clips: edit.clips.map(c => ({ ...ref(c), ...c.opts, transition: c.opts.transition || null })),
    transition: { type: $('filmTransition').value, duration: $('transitionSeconds').value }, fadeStart: $('fadeStart').checked, fadeEnd: $('fadeEnd').checked,
    voice: $('filmVoice').value, music: $('filmMusic').value, aspect: $('filmAspect').value, quality: $('filmQuality').value, seconds: $('photoSeconds').value,
    ambiance: $('ambiance').checked, normalize: $('normalize').checked, duck: $('duck').checked, musicFade: { in: $('musicIn').value, out: $('musicOut').value },
    volumes: { voice: $('volVoice').value, music: $('volMusic').value, clips: $('volClips').value },
    texts: edit.texts.filter(t => (t.text || '').trim()).map(t => ({ image: textImage(t, width, height).toDataURL('image/png'), at: t.at, duration: t.duration })),
    overlays: edit.overlays.map(({ ref: s, ...v }) => ({ ...v, ...ref(s) })),
    tracks: edit.tracks.map(({ ref: s, ...t }) => ({ ...t, ...ref(s) })) };
}
$('assemble').onclick = () => run($('assemble'), 'filmMsg', async () => {
  if (!edit.clips.length) return 'Choisissez au moins un plan.';
  await api('/api/montage', request());
  await load(); return 'Montage en cours. Le film apparaîtra dans « Mes films ».';
});
if (state) renderMontage();
