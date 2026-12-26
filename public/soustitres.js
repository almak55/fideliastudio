// Sous-titrage : transcription, écriture ou import des lignes, traduction, styles, aperçu en direct et incrustation.
// Utilise $, el, button, api, load, state, run et short de index.html, videoName et les outils de montage.js.
'use strict';

const subs = { key: '', video: null, cues: [], pending: '', videos: [], wanted: '' };
window.chooseForSubtitles = id => { subs.wanted = `import:${id}`; };
const style = { preset: 'classique', place: 'bas', size: 'moyen', color: '#ffffff', highlight: '#f6c531', upper: false, bilingual: false, length: 'normal' };
const PRESETS = {
  classique: { label: 'Classique', weight: 700 },
  cinema: { label: 'Cinéma (jaune)', weight: 600, color: '#ffe14d' },
  bandeau: { label: 'Bandeau noir', weight: 600, box: true },
  karaoke: { label: 'Karaoké (les mots s’allument)', weight: 800, words: 'progressive' },
  motamot: { label: 'Mot à mot (un grand mot)', weight: 900, words: 'single' },
  reseaux: { label: 'Réseaux sociaux (TikTok, Reels)', weight: 900, words: 'highlight', upper: true },
};
const AUDIO_LANGUAGES = { '': 'Détection automatique', fra: 'Français', eng: 'Anglais', lin: 'Lingala', swa: 'Swahili', spa: 'Espagnol', por: 'Portugais', ita: 'Italien', deu: 'Allemand', ara: 'Arabe' };
const TRANSLATIONS = { fr: 'Français', en: 'Anglais', ln: 'Lingala', sw: 'Swahili', ht: 'Créole haïtien', es: 'Espagnol', pt: 'Portugais', it: 'Italien', de: 'Allemand', ar: 'Arabe' };

// ---------- des mots aux lignes ----------
function groupWords(words) {
  const short = style.length === 'court', max = short ? 24 : 70, longest = short ? 2.5 : 5;
  const cues = [];
  let now = null;
  for (const [text, start, end] of words) {
    if (now && (start - now.end > 0.6 || /[.?!…]$/.test(now.text) || now.text.length + text.length + 1 > max || end - now.start > longest)) now = null;
    if (!now) cues.push(now = { start, end, text, words: [[text, start, end]] });
    else { now.text += ` ${text}`; now.end = end; now.words.push([text, start, end]); }
  }
  return cues;
}
// minutage de chaque mot : celui entendu, sinon réparti selon la longueur des mots (texte écrit, corrigé ou traduit)
function timedWords(cue, text) {
  const list = text.split(/\s+/).filter(Boolean);
  if (cue.words && cue.words.map(w => w[0]).join(' ') === list.join(' ')) return cue.words;
  const total = list.reduce((s, w) => s + w.length + 1, 0);
  let at = cue.start;
  return list.map(w => { const from = at; at += (cue.end - cue.start) * (w.length + 1) / total; return [w, from, at]; });
}
const shownText = cue => (cue.tr && !style.bilingual ? cue.tr : cue.text || '').trim();
const secondText = cue => (cue.tr && style.bilingual ? cue.tr.trim() : '');
const validCues = () => subs.cues.filter(c => shownText(c) && Number(c.end) > Number(c.start)).map(c => ({ ...c, start: Number(c.start), end: Number(c.end) })).sort((a, b) => a.start - b.start);

// ---------- ce qui est affiché à chaque instant : une « vue » par état du texte ----------
function views() {
  const preset = PRESETS[style.preset], out = [], cues = validCues();
  cues.forEach((cue, i) => {
    const end = Math.min(cue.end, cues[i + 1]?.start ?? cue.end);
    if (end <= cue.start) return;
    const second = secondText(cue);
    if (!preset.words) return out.push({ start: cue.start, end, words: shownText(cue).split(/\s+/), active: -1, second });
    const words = timedWords(cue, shownText(cue)), size = preset.words === 'highlight' ? 3 : words.length;
    words.forEach((w, n) => {
      const from = n ? Math.max(cue.start, w[1]) : cue.start, to = n === words.length - 1 ? end : Math.min(end, Math.max(cue.start, words[n + 1][1]));
      if (to <= from) return;
      const first = preset.words === 'single' ? n : n - n % size;
      out.push({ start: from, end: to, words: (preset.words === 'single' ? [w] : words.slice(first, first + size)).map(x => x[0]), active: n - first, second: preset.words === 'single' ? '' : second });
    });
  });
  return out;
}

// ---------- dessin ----------
function videoSize() {
  const p = $('subPlayer');
  return p.videoWidth ? [p.videoWidth, p.videoHeight] : [1280, 720];
}
function layout(width, height) {
  const preset = PRESETS[style.preset];
  const size = Math.round(Math.min(width, height) * { petit: 0.045, moyen: 0.058, grand: 0.075 }[style.size] * (preset.words === 'single' ? 1.8 : preset.words === 'highlight' ? 1.35 : 1));
  const band = Math.min(height, Math.round(size * 1.3 * (style.bilingual ? 5 : 3.4) + size) + 1 & ~1);
  const top = style.place === 'haut' ? height * 0.06 : style.place === 'centre' ? (height - band) / 2 : height - band - height * 0.05;
  return { size, band, top: Math.max(0, Math.round(top)) };
}
function wrap(c, words, max) {
  const lines = [[]];
  words.forEach((word, i) => {
    const line = lines.at(-1);
    if (line.length && c.measureText([...line.map(x => x.word), word].join(' ')).width > max) lines.push([{ word, i }]); else line.push({ word, i });
  });
  return lines.filter(l => l.length);
}
// dessine une vue dans la bande (largeur de la vidéo) ; view vide = bande transparente
function drawBand(cv, view, width, height) {
  const { size, band } = layout(width, height), preset = PRESETS[style.preset];
  cv.width = width; cv.height = band;
  if (!view) return;
  const c = cv.getContext('2d'), upper = style.upper || preset.upper, color = preset.color && style.color === '#ffffff' ? preset.color : style.color;
  const font = px => `${preset.weight} ${Math.round(px)}px system-ui, sans-serif`;
  c.textBaseline = 'middle'; c.lineJoin = 'round'; c.textAlign = 'left';
  const blocks = [{ words: view.words, size, color }, ...(view.second ? [{ words: view.second.split(/\s+/), size: size * 0.82, color: style.highlight, second: true }] : [])]
    .map(b => { c.font = font(b.size); return { ...b, lines: wrap(c, upper ? b.words.map(w => w.toLocaleUpperCase('fr')) : b.words, width * 0.9).slice(0, b.second ? 2 : 3) }; });
  const tall = blocks.reduce((s, b) => s + b.lines.length * b.size * 1.25, 0);
  let y = style.place === 'haut' ? size * 0.4 : style.place === 'centre' ? (band - tall) / 2 : band - tall - size * 0.4;
  for (const b of blocks) {
    c.font = font(b.size);
    const space = Math.max(c.measureText(' ').width, preset.words === 'highlight' ? b.size * 0.42 : 0);
    for (const line of b.lines) {
      const widths = line.map(x => c.measureText(x.word).width), total = widths.reduce((s, w) => s + w, 0) + space * (line.length - 1);
      let x = (width - total) / 2;
      const middle = y + b.size * 0.625;
      if (preset.box) { c.fillStyle = 'rgba(0,0,0,.72)'; c.fillRect(x - b.size * 0.35, y, total + b.size * 0.7, b.size * 1.25); }
      line.forEach((w, n) => {
        const lit = !b.second && preset.words === 'progressive' && w.i <= view.active, now = !b.second && preset.words === 'highlight' && w.i === view.active;
        if (now) { c.fillStyle = style.highlight; c.beginPath(); c.rect(x - b.size * 0.14, y + b.size * 0.04, widths[n] + b.size * 0.28, b.size * 1.17); c.fill(); }
        if (!preset.box && !now) { c.lineWidth = b.size * 0.16; c.strokeStyle = 'rgba(0,0,0,.85)'; c.strokeText(w.word, x, middle); }
        c.fillStyle = now ? '#101010' : lit ? style.highlight : b.color;
        c.fillText(w.word, x, middle);
        x += widths[n] + space;
      });
      y += b.size * 1.25;
    }
  }
}

// ---------- aperçu sur la vidéo ----------
let drawn = null, shown = [];
const refreshViews = () => { shown = views(); drawn = null; preview(); };
function preview() {
  const player = $('subPlayer'), overlay = $('subOverlay');
  const t = player.currentTime;
  // au repos au début, on montre la première ligne pour juger le style
  const view = shown.find(v => t >= v.start && t < v.end) || (player.paused && !t ? shown[0] : null);
  const stamp = view ? shown.indexOf(view) : -1;
  if (stamp === drawn) return;
  drawn = stamp;
  const [w, h] = videoSize(), { band, top } = layout(w, h);
  overlay.style.top = `${100 * top / h}%`; overlay.style.height = `${100 * band / h}%`;
  drawBand(overlay, view, w, h);
}
function animate() { preview(); if (!$('subPlayer').paused) requestAnimationFrame(animate); }
$('subPlayer').onplay = animate;
$('subPlayer').onseeked = $('subPlayer').ontimeupdate = preview;
$('subPlayer').onloadedmetadata = () => {
  const [w, h] = videoSize();
  $('subStage').style.aspectRatio = `${w} / ${h}`; $('subStage').style.maxWidth = `calc(56vh * ${w / h})`;
  refreshViews();
};

// ---------- mémoire locale : les lignes corrigées survivent à un rechargement ----------
function remember() { try { localStorage.setItem(`sous-titres:${subs.key}`, JSON.stringify(subs.cues)); } catch { /* sans stockage */ } }
function recall(key) { try { const v = JSON.parse(localStorage.getItem(`sous-titres:${key}`)); return Array.isArray(v) ? v : []; } catch { return []; } }
const changed = () => { remember(); refreshViews(); };

// ---------- la liste des lignes ----------
function renderCues() {
  $('cueList').replaceChildren(...subs.cues.map((cue, i) => {
    const field = (key, label) => {
      const input = el('input', { type: 'number', min: 0, step: 0.1, inputMode: 'decimal', value: cue[key], ariaLabel: label });
      input.oninput = () => { cue[key] = input.value === '' ? '' : Number(input.value); delete cue.words; changed(); };
      return el('label', { className: 'f' }, el('span', { textContent: label }), input);
    };
    const text = (key, label) => {
      const area = el('textarea', { rows: 2, maxLength: 200, value: cue[key] || '', ariaLabel: label, placeholder: label });
      area.oninput = () => { cue[key] = area.value; changed(); };
      return area;
    };
    return el('div', { className: 'item' }, text('text', `Ligne ${i + 1}`), cue.tr !== undefined ? text('tr', 'Traduction') : '',
      el('div', { className: 'cuetimes' }, field('start', 'Début (s)'), field('end', 'Fin (s)'),
        button('▶', () => { $('subPlayer').currentTime = Number(cue.start) + 0.05; $('subPlayer').play().catch(() => {}); $('subStage').scrollIntoView({ block: 'nearest' }); }),
        button('✕', () => { subs.cues.splice(i, 1); renderCues(); changed(); }, 'danger')));
  }));
  $('cueCount').textContent = subs.cues.length ? `Les lignes (${subs.cues.length}) : touchez pour corriger` : 'Les lignes';
  $('cueBox').hidden = !subs.cues.length;
}
const setCues = cues => { subs.cues = cues; renderCues(); changed(); };

// ---------- choisir la vidéo ----------
function selectVideo(key) {
  const video = subs.videos.find(v => v.key === key) || subs.videos[0] || null;
  subs.video = video;
  $('subVideo').value = video?.key || '';
  $('subWork').hidden = !video;
  if (!video) return;
  if (subs.key === video.key) return;
  subs.key = video.key;
  drawn = null;
  $('subPlayer').poster = video.poster || '';
  $('subPlayer').src = video.url;
  subs.cues = recall(video.key);
  const done = (state.transcripts || []).find(r => r.status === 'prêt' && r.words && `${r.video.kind}:${r.video.id}` === video.key);
  if (!subs.cues.length && done) subs.cues = groupWords(done.words);
  renderCues(); refreshViews();
}
$('subVideo').onchange = () => selectVideo($('subVideo').value);

function renderSubtitles() {
  const make = (kind, id, label, url, poster) => ({ kind, id, key: `${kind}:${id}`, label, url, poster });
  subs.videos = [
    ...(state.media || []).filter(m => m.kind === 'video' && m.status === 'prêt').map(m => make('import', m.id, `Import : ${m.name}`, `/importes/${m.file}`, m.poster && `/importes/${m.poster}`)),
    ...state.films.filter(f => f.file && f.kind !== 'soustitres').map(f => make('film', f.id, `${f.kind === 'clip' ? 'Clip' : 'Film'} : ${f.title}`, `/montages/${f.file}`, f.poster && `/montages/${f.poster}`)),
    ...state.jobs.filter(j => j.file).map(j => make('video', j.id, videoName(j), `/videos/${j.file}`, j.poster && `/videos/${j.poster}`))];
  const select = $('subVideo');
  if (document.activeElement !== select) select.replaceChildren(...subs.videos.map(v => el('option', { value: v.key, textContent: v.label })));
  $('subEmpty').hidden = !!subs.videos.length;
  if (!subs.videos.some(v => v.key === subs.key)) subs.key = '';
  // la vidéo qu'on vient d'importer est choisie dès qu'elle est prête
  const wanted = subs.videos.some(v => v.key === subs.wanted) ? subs.wanted : '';
  if (wanted) subs.wanted = '';
  selectVideo(wanted || subs.key);
  // transcription terminée pendant qu'on attendait
  const record = (state.transcripts || []).find(r => r.id === subs.pending);
  if (record && record.status !== 'en cours') {
    subs.pending = '';
    if (record.status === 'prêt' && `${record.video.kind}:${record.video.id}` === subs.key) { setCues(groupWords(record.words)); $('subMsg').textContent = 'Sous-titres prêts : relisez-les, puis choisissez le style.'; }
    else if (record.status !== 'prêt') $('subMsg').textContent = record.error || 'La transcription n’a pas abouti.';
  }
  $('subAuto').textContent = state.sttPrice ? `✨ Automatique (${state.sttPrice.toFixed(3)} $/min)` : '✨ Automatique';
}

// ---------- les trois façons d'obtenir les lignes ----------
$('subAuto').onclick = () => run($('subAuto'), 'subMsg', async () => {
  if (!subs.video) return 'Choisissez une vidéo.';
  if (subs.cues.length && !confirm('Remplacer les lignes actuelles par une nouvelle transcription ?')) return '';
  const record = await api('/api/soustitres/transcrire', { video: subs.video, language: $('subLanguage').value });
  subs.pending = record.id;
  await load(); return 'Écoute de la vidéo en cours…';
});
$('subWrite').onclick = () => {
  const at = Math.round($('subPlayer').currentTime * 10) / 10, last = subs.cues.at(-1);
  const start = at || (last ? Number(last.end) : 0);
  $('cueBox').open = true;
  setCues([...subs.cues, { start, end: Math.round((start + 2.5) * 10) / 10, text: '' }]);
};
function parseSubtitleFile(text) {
  const time = s => s.trim().replace(',', '.').split(':').reduce((t, part) => t * 60 + Number(part), 0);
  return text.replace(/\r/g, '').split(/\n{2,}/).map(block => {
    const lines = block.split('\n'), at = lines.findIndex(l => l.includes('-->'));
    if (at < 0) return null;
    const [from, to] = lines[at].split('-->');
    const cue = { start: time(from), end: time(to.trim().split(/\s+/)[0]), text: lines.slice(at + 1).join(' ').replace(/<[^>]*>|\{[^}]*\}/g, '').trim() };
    return Number.isFinite(cue.start) && Number.isFinite(cue.end) && cue.text ? cue : null;
  }).filter(Boolean);
}
$('subFile').onchange = async () => {
  const file = $('subFile').files[0]; $('subFile').value = '';
  if (!file) return;
  const cues = file.size < 1e6 ? parseSubtitleFile(await file.text()) : [];
  if (!cues.length) return void ($('subMsg').textContent = 'Aucune ligne lue : choisissez un fichier .srt ou .vtt.');
  $('subMsg').textContent = `${cues.length} lignes importées.`; setCues(cues);
};
$('subLength').onchange = () => {
  const words = subs.cues.flatMap(c => timedWords(c, c.text || ''));
  if (words.length && confirm('Redécouper les lignes ? La traduction sera retirée.')) { style.length = $('subLength').value; setCues(groupWords(words)); }
  else if (words.length) $('subLength').value = style.length;
  else style.length = $('subLength').value;
};
$('subTranslate').onclick = () => run($('subTranslate'), 'subMsg', async () => {
  const lines = subs.cues.filter(c => (c.text || '').trim());
  if (!lines.length) return 'Ajoutez d’abord des sous-titres.';
  const { texts } = await api('/api/soustitres/traduire', { texts: lines.map(c => c.text), language: $('subTarget').value });
  lines.forEach((c, i) => { c.tr = texts[i]; });
  renderCues(); changed(); return 'Traduction faite : relisez-la avant d’incruster.';
});
$('subNoTranslation').onclick = () => { for (const c of subs.cues) delete c.tr; renderCues(); changed(); };

// ---------- style ----------
$('subPreset').replaceChildren(...Object.entries(PRESETS).map(([v, p]) => el('option', { value: v, textContent: p.label })));
for (const [id, list] of [['subLanguage', AUDIO_LANGUAGES], ['subTarget', TRANSLATIONS]]) $(id).replaceChildren(...Object.entries(list).map(([v, t]) => el('option', { value: v, textContent: t })));
for (const [id, key] of [['subPreset', 'preset'], ['subPlace', 'place'], ['subSize', 'size'], ['subColor', 'color'], ['subHighlight', 'highlight'], ['subUpper', 'upper'], ['subBilingual', 'bilingual']]) {
  $(id).onchange = () => { style[key] = $(id).type === 'checkbox' ? $(id).checked : $(id).value; refreshViews(); };
}

// ---------- téléchargement du fichier de sous-titres ----------
function fileText(kind) {
  const stamp = s => { const ms = Math.round(s * 1000); return `${String(Math.floor(ms / 3600000)).padStart(2, '0')}:${String(Math.floor(ms / 60000) % 60).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}${kind === 'srt' ? ',' : '.'}${String(ms % 1000).padStart(3, '0')}`; };
  const blocks = validCues().map((c, i) => `${kind === 'srt' ? `${i + 1}\n` : ''}${stamp(c.start)} --> ${stamp(c.end)}\n${[shownText(c), secondText(c)].filter(Boolean).join('\n')}`);
  return `${kind === 'vtt' ? 'WEBVTT\n\n' : ''}${blocks.join('\n\n')}\n`;
}
for (const kind of ['srt', 'vtt']) $(`sub-${kind}`).onclick = () => {
  if (!validCues().length) return void ($('subMsg').textContent = 'Aucune ligne à enregistrer.');
  const url = URL.createObjectURL(new Blob([fileText(kind)], { type: 'text/plain' }));
  const link = el('a', { href: url, download: `sous-titres.${kind}` });
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
};

// ---------- incrustation ----------
function burnRequest() {
  const list = views(), [w, h] = videoSize(), cv = el('canvas');
  drawBand(cv, null, w, h);
  const images = [cv.toDataURL('image/png')], known = new Map();
  let weight = 0;
  const timeline = list.map(view => {
    const stamp = JSON.stringify([view.words, view.active, view.second]);
    if (!known.has(stamp)) {
      drawBand(cv, view, w, h);
      const data = cv.toDataURL('image/png'); weight += data.length;
      if (weight > 28e6 || images.length >= 1800) throw new Error('Vidéo trop longue pour ce style animé : choisissez Classique, Cinéma ou Bandeau.');
      known.set(stamp, images.push(data) - 1);
    }
    return [known.get(stamp), view.start, view.end];
  });
  return { video: subs.video, images, timeline, top: layout(w, h).top / h, title: `Sous-titré : ${subs.video.label.replace(/^(Import|Film|Clip) : /, '')}` };
}
$('subBurn').onclick = () => run($('subBurn'), 'subMsg', async () => {
  if (!subs.video) return 'Choisissez une vidéo.';
  if (!validCues().length) return 'Ajoutez d’abord des sous-titres.';
  await api('/api/soustitres/incruster', burnRequest());
  await load(); return 'Incrustation en cours. La vidéo apparaîtra dans « Mes vidéos sous-titrées ».';
});
if (state) window.renderSubtitles?.();
