// Studio Photo : Caméra Pro (avant la prise de vue), AI Photo Lab (après) et mode FideliA AI Smart.
// Utilise $, el, button, api, load, state et open de index.html.
'use strict';

const DEFAULTS = { exposure: 0, brightness: 0, contrast: 0, shadows: 0, saturation: 0, vibrance: 0, temperature: 0, sharp: 0, denoise: 0, straighten: 0, rotate: 0, crop: 'orig', effect: 'aucun' };
const EFFECTS = { aucun: 'Aucun', cinema: 'Cinéma', studio: 'Studio', vintage: 'Vintage', nb: 'Noir et blanc' };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const canvas = (w, h) => el('canvas', { width: Math.round(w), height: Math.round(h) });

// ---------- traitement local, gratuit, identique pour l'aperçu et l'export ----------
function frame(src, s, max) {
  const turned = s.rotate % 180 !== 0;
  const sw = turned ? src.height : src.width, sh = turned ? src.width : src.height;
  const ratio = s.crop === 'orig' ? sw / sh : s.crop.split(':').reduce((a, b) => a / b);
  const cw = Math.min(sw, sh * ratio), ch = cw / ratio;
  const k = Math.min(1, max / Math.max(cw, ch));
  const out = canvas(cw * k, ch * k), c = out.getContext('2d', { willReadFrequently: true });
  const a = s.straighten * Math.PI / 180;
  // agrandit juste assez pour ne pas laisser de coins vides après redressement
  const zoom = Math.cos(Math.abs(a)) + Math.sin(Math.abs(a)) * Math.max(cw / ch, ch / cw);
  c.translate(out.width / 2, out.height / 2);
  c.rotate(a);
  c.scale(k * zoom, k * zoom);
  c.rotate(s.rotate * Math.PI / 180);
  c.drawImage(src, -src.width / 2, -src.height / 2);
  c.setTransform(1, 0, 0, 1, 0, 0);
  return out;
}

function develop(src, s, max) {
  const out = frame(src, s, max), c = out.getContext('2d'), w = out.width, h = out.height;
  const img = c.getImageData(0, 0, w, h), d = img.data;
  const fx = s.effect;
  const gain = Math.pow(2, s.exposure / 100);
  const contrast = 1 + s.contrast / 100 + (fx === 'cinema' ? 0.12 : fx === 'studio' ? 0.08 : fx === 'vintage' ? -0.12 : 0);
  const sat = 1 + s.saturation / 100 + (fx === 'studio' ? 0.08 : fx === 'vintage' ? -0.25 : 0);
  const warm = s.temperature * 0.35 + (fx === 'vintage' ? 14 : 0);

  if (s.denoise || s.sharp) {
    const copy = new Uint8ClampedArray(d), row = w * 4;
    const nr = s.denoise / 100, sharp = s.sharp / 100;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * row + x * 4;
      for (let k = i; k < i + 3; k++) {
        const v = copy[k];
        const mean = (copy[k - 4] + copy[k + 4] + copy[k - row] + copy[k + row] + v) / 5;
        // le débruitage épargne les contours, la netteté les renforce
        const smooth = v + (mean - v) * nr * Math.max(0, 1 - Math.abs(mean - v) / 40);
        d[k] = smooth + (v - mean) * sharp * 1.6;
      }
    }
  }
  for (let i = 0; i < d.length; i += 4) {
    let r = d[i] * gain + s.brightness * 0.7 + warm, g = d[i + 1] * gain + s.brightness * 0.7, b = d[i + 2] * gain + s.brightness * 0.7 - warm;
    let l = 0.299 * r + 0.587 * g + 0.114 * b;
    const lift = s.shadows * 0.6 * Math.pow(clamp(1 - l / 255, 0, 1), 2);
    r = (r + lift - 128) * contrast + 128; g = (g + lift - 128) * contrast + 128; b = (b + lift - 128) * contrast + 128;
    l = 0.299 * r + 0.587 * g + 0.114 * b;
    if (fx === 'nb') { d[i] = d[i + 1] = d[i + 2] = l; continue; }
    const spread = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
    const k = sat + (s.vibrance / 100) * (1 - clamp(spread, 0, 1));
    r = l + (r - l) * k; g = l + (g - l) * k; b = l + (b - l) * k;
    if (fx === 'cinema') { const t = clamp(l / 255, 0, 1) - 0.5; r += t * 34; b -= t * 34; g += (0.5 - Math.abs(t)) * 4; }
    d[i] = r; d[i + 1] = g; d[i + 2] = b;
  }
  c.putImageData(img, 0, 0);
  if (fx === 'cinema' || fx === 'vintage' || fx === 'studio') {
    const g = c.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.hypot(w, h) / 2);
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, `rgba(0,0,0,${fx === 'studio' ? 0.2 : 0.38})`);
    c.fillStyle = g; c.fillRect(0, 0, w, h);
  }
  return out;
}

// ---------- AI Photo Lab ----------
const AI_CHOICES = { restaurer: 'Défloutage et restauration', portrait: 'Portrait : peau, yeux, visage', flou: 'Flou d’arrière-plan', supprimer_fond: 'Supprimer l’arrière-plan', remplacer_fond: 'Remplacer l’arrière-plan', supprimer_objet: 'Supprimer des objets' };

const EDIT_HINTS = { vetements: ['Vêtements', 'Ex. : costume bleu nuit, chemise blanche'], decor: ['Décor, environnement', 'Ex. : terrasse au bord du fleuve au coucher du soleil'],
  posture: ['Posture', 'Ex. : assis, bras croisés, souriant face à l’objectif'], libre: ['Ou votre prompt / script complet', 'Décrivez librement la photo voulue…'] };

function slider(label, s, key, min, max, redraw) {
  const input = el('input', { type: 'range', min, max, value: s[key], oninput: () => { s[key] = Number(input.value); redraw(); } });
  input.dataset.key = key;
  return el('label', { className: 'slide' }, el('span', { textContent: label }), input);
}

function openLab(source, { settings = {}, mode = 'auto', faithful: start = true } = {}) {
  const lab = $('lab'), s = { ...DEFAULTS, ...settings };
  const preview = el('div', { className: 'shot' }), msg = el('p', { className: 'msg' });
  let waiting = null, faithful = start, enhanced = null, comparing = false;
  // la photo affichée et enregistrée : vos pixels, améliorés ou non
  const base = () => faithful ? (enhanced ||= enhance(source)) : source;
  const redraw = () => {
    clearTimeout(waiting);
    waiting = setTimeout(() => preview.replaceChildren(develop(comparing ? source : base(), comparing ? DEFAULTS : s, 900)), 60);
  };
  const toggle = el('input', { type: 'checkbox', checked: start, onchange: () => { faithful = toggle.checked; redraw(); } });
  const compare = button('Maintenir pour voir l’original', null);
  compare.onpointerdown = () => { comparing = true; redraw(); };
  compare.onpointerup = compare.onpointerleave = compare.onpointercancel = () => { if (comparing) { comparing = false; redraw(); } };
  const group = (title, ...content) => el('details', {}, el('summary', { textContent: title }), ...content);
  const select = (label, key, choices) => {
    const node = el('select', { onchange: () => { s[key] = key === 'rotate' ? Number(node.value) : node.value; redraw(); } },
      ...Object.entries(choices).map(([value, textContent]) => el('option', { value, textContent })));
    node.value = s[key];
    return el('label', { className: 'slide' }, el('span', { textContent: label }), node);
  };
  const boxes = Object.entries(AI_CHOICES).map(([key, label]) => {
    const input = el('input', { type: 'checkbox', value: key });
    return el('label', { className: 'chip' }, input, label);
  });
  const detail = el('input', { placeholder: 'Précisez : nouvel arrière-plan, objets à retirer…', maxLength: 400 });
  const quality = el('select', {}, el('option', { value: '4k', textContent: 'Qualité 4K' }), el('option', { value: '2k', textContent: 'Qualité 2K (moins chère)' }));

  const send = async (useAI, smart) => {
    const options = smart ? [] : boxes.map(x => x.firstChild).filter(i => i.checked).map(i => i.value);
    const price = state.photoSimulation ? 0 : quality.value === '4k' ? state.photoPrice : state.photoPrice2k;
    if (useAI && !confirm(`L’IA créative redessine l’image : des détails, des textes ou des traits du visage peuvent changer. Continuer ${price ? `pour environ ${price.toFixed(2)} $ au maximum` : 'sans frais (simulation)'} ?`)) return;
    msg.textContent = 'Envoi en cours…';
    try {
      const out = develop(base(), s, useAI ? 2560 : 3840);
      const original = develop(source, DEFAULTS, 2560);
      await api('/api/photo', { image: out.toDataURL('image/jpeg', 0.93), original: original.toDataURL('image/jpeg', 0.9),
        width: out.width, height: out.height, local: !useAI, consigne: smart ? '' : detail.value, options, mode: smart ? 'auto' : mode, quality: quality.value });
      lab.close(); await load(); go('photo');
    } catch (e) { msg.textContent = e.message; }
  };

  // modification par texte : vêtements, décor, posture
  const ask = Object.fromEntries(Object.entries(EDIT_HINTS).map(([key, [, hint]]) => [key, el('textarea', { rows: key === 'libre' ? 4 : 2, maxLength: key === 'libre' ? 2000 : 600, placeholder: hint })]));
  const agreed = el('input', { type: 'checkbox' }), answer = el('p', { className: 'msg' });
  const output = quality.cloneNode(true);
  const cost = () => state.photoSimulation ? 0 : output.value === '4k' ? state.photoPrice : state.photoPrice2k;
  const transform = button('Modifier la photo', async () => {
    const edit = Object.fromEntries(Object.entries(ask).map(([key, input]) => [key, input.value.trim()]));
    if (!Object.values(edit).some(Boolean)) return void (answer.textContent = 'Écrivez ce qu’il faut modifier.');
    if (!agreed.checked) return void (answer.textContent = 'Cochez la case d’accord des personnes.');
    transform.disabled = true; answer.textContent = 'Envoi en cours…';
    try {
      const out = develop(base(), s, 2560);
      await api('/api/photo', { image: out.toDataURL('image/jpeg', 0.93), original: develop(source, DEFAULTS, 2560).toDataURL('image/jpeg', 0.9),
        width: out.width, height: out.height, edit, consent: true, quality: output.value });
      lab.close(); await load(); go('photo');
    } catch (e) { answer.textContent = e.message; transform.disabled = false; }
  }, 'gold');
  const size = el('label', { className: 'slide' }, el('span', { textContent: 'Sortie' }), output), price = el('p', { className: 'msg' });
  const showCost = () => { price.textContent = cost() ? `Coût : ${cost().toFixed(2)} $ au maximum par photo` : ''; };
  output.onchange = showCost; showCost();
  const change = el('details', { className: 'change', open: true }, el('summary', { textContent: '✍️ Modifier : vêtements, décor, posture' }),
    ...Object.entries(EDIT_HINTS).map(([key, [label]]) => el('label', { className: 'field' }, el('span', { textContent: label }), ask[key])),
    el('label', { className: 'check' }, agreed, el('span', { textContent: 'Les personnes de la photo sont majeures et d’accord pour cette modification.' })),
    size, price, transform, answer);

  lab.replaceChildren(
    el('div', { className: 'row' }, el('h2', { textContent: 'AI Photo Lab', style: 'flex:1;margin:0' }), button('Fermer', () => lab.close())),
    preview,
    compare,
    el('label', { className: 'smart fidele' }, el('b', {}, toggle, ' ✨ FideliA AI Smart : amélioration fidèle'), el('small', { textContent: 'Lumière, couleurs, netteté et bruit corrigés. Rien n’est inventé.' })),
    button('Enregistrer la photo (gratuit)', () => send(false, false), 'gold'),
    change,
    group('Lumière', slider('Exposition', s, 'exposure', -100, 100, redraw), slider('Luminosité', s, 'brightness', -100, 100, redraw),
      slider('Contraste', s, 'contrast', -50, 50, redraw), slider('Ombres', s, 'shadows', -100, 100, redraw)),
    group('Couleurs', slider('Saturation', s, 'saturation', -100, 100, redraw), slider('Vibrance', s, 'vibrance', -100, 100, redraw), slider('Température', s, 'temperature', -100, 100, redraw)),
    group('Netteté et bruit', slider('Netteté', s, 'sharp', 0, 100, redraw), slider('Débruitage', s, 'denoise', 0, 100, redraw)),
    group('Effets', select('Effet', 'effect', EFFECTS)),
    group('Recadrage', select('Format', 'crop', { orig: 'Original', '1:1': 'Carré 1:1', '4:5': '4:5', '3:4': '3:4', '16:9': '16:9', '9:16': '9:16' }),
      select('Rotation', 'rotate', { 0: '0°', 90: '90°', 180: '180°', 270: '270°' }), slider('Horizon', s, 'straighten', -10, 10, redraw)),
    group('IA créative (payante)',
      el('p', { className: 'msg', textContent: 'Elle redessine l’image : des détails et des visages peuvent changer.' }),
      el('div', { className: 'chips' }, ...boxes), detail,
      el('label', { className: 'slide' }, el('span', { textContent: 'Sortie' }), quality),
      button('Lancer l’IA créative', () => send(true, !boxes.some(x => x.firstChild.checked) && !detail.value))),
    msg);
  lab.showModal(); lab.scrollTop = 0; redraw();
}

async function openPhotoFile(file, options) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 3840 / Math.max(bmp.width, bmp.height));
  const cv = canvas(bmp.width * k, bmp.height * k); // redessiner retire les métadonnées, dont la position GPS
  cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
  openLab(cv, options);
}

// ---------- Caméra Pro ----------
const CAM_MODES = {
  auto: { label: 'Auto Smart', hint: 'L’IA analyse la lumière et règle pour vous', settings: {} },
  portrait: { label: 'Portrait', hint: 'Cadrez le visage au tiers supérieur', settings: { temperature: 8 } },
  studio: { label: 'Studio', hint: 'Lumière face au sujet, fond simple', settings: { effect: 'studio' } },
  cinema: { label: 'Cinéma', hint: 'Étalonnage cinéma, format large ou vertical', settings: { effect: 'cinema' } },
  paysage: { label: 'Paysage', hint: 'Activez la grille et le niveau', settings: { vibrance: 30, contrast: 8, sharp: 25 } },
  macro: { label: 'Macro', hint: 'Approchez-vous et restez immobile', settings: { sharp: 40 } },
  nuit: { label: 'Nuit', hint: 'Ne bougez pas : plusieurs images sont combinées', settings: { shadows: 35, denoise: 40 } },
};
const cam = { stream: null, facing: 'environment', mode: 'auto', zoom: 1, exposure: 0, contrast: 0, effect: 'aucun', timer: 0, grid: false, level: false, busy: false };
let analyse = null;

const cssFilter = () => {
  const s = { ...DEFAULTS, ...CAM_MODES[cam.mode].settings };
  const effect = cam.effect !== 'aucun' ? cam.effect : s.effect;
  return `brightness(${Math.pow(2, cam.exposure / 100)}) contrast(${1 + (cam.contrast + s.contrast) / 100}) saturate(${1 + s.vibrance / 200})`
    + ({ nb: ' grayscale(1)', vintage: ' sepia(.4)', cinema: ' contrast(1.1) sepia(.15)', studio: ' contrast(1.06) saturate(1.08)' }[effect] || '');
};

function stopCamera() {
  cam.stream?.getTracks().forEach(t => t.stop());
  cam.stream = null;
  clearInterval(analyse);
  removeEventListener('devicemotion', onMotion);
}

function onMotion(e) {
  const g = e.accelerationIncludingGravity, line = $('camLevel');
  if (!line || g?.x == null) return;
  const angle = Math.atan2(g.x, Math.abs(g.y)) * 180 / Math.PI;
  line.style.transform = `rotate(${angle}deg)`;
  line.classList.toggle('ok', Math.abs(angle) < 1.5);
}

// réglages matériels : seuls ceux que le téléphone expose sont affichés
function hardwareControls(track, box, video) {
  const caps = track.getCapabilities?.() || {};
  const apply = c => track.applyConstraints({ advanced: [c] }).catch(() => {});
  const add = (label, range, value, onInput) => {
    const input = el('input', { type: 'range', min: range.min, max: range.max, step: range.step || 1, value, oninput: () => onInput(Number(input.value)) });
    box.append(el('label', { className: 'slide' }, el('span', { textContent: label }), input));
  };
  if (caps.zoom) add('Zoom', caps.zoom, track.getSettings().zoom || caps.zoom.min, v => apply({ zoom: v }));
  else add('Zoom', { min: 1, max: 4, step: 0.1 }, cam.zoom, v => { cam.zoom = v; video.style.transform = `scale(${v})`; });
  add('Exposition', { min: -100, max: 100 }, cam.exposure, v => {
    const r = caps.exposureCompensation;
    if (r) apply({ exposureCompensation: clamp(v / 100 * Math.max(Math.abs(r.min), r.max), r.min, r.max) });
    else { cam.exposure = v; video.style.filter = cssFilter(); }
  });
  add('Contraste', { min: -40, max: 40 }, cam.contrast, v => { cam.contrast = v; video.style.filter = cssFilter(); });
  if (caps.iso) add('ISO', caps.iso, track.getSettings().iso || caps.iso.min, v => apply({ exposureMode: 'manual', iso: v }));
  if (caps.colorTemperature) add('Balance des blancs', caps.colorTemperature, track.getSettings().colorTemperature || 5000, v => apply({ whiteBalanceMode: 'manual', colorTemperature: v }));
  if (caps.focusDistance) add('Mise au point', caps.focusDistance, track.getSettings().focusDistance || caps.focusDistance.min, v => apply({ focusMode: 'manual', focusDistance: v }));
  if (caps.torch) { let on = false; box.append(button('Lampe', () => apply({ torch: (on = !on) }))); }
  if (caps.focusMode?.includes('continuous')) apply({ focusMode: 'continuous' });
}

async function startCamera(view) {
  stopCamera();
  const video = view.querySelector('video'), hard = view.querySelector('.hard');
  cam.zoom = 1; video.style.transform = ''; hard.replaceChildren();
  cam.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: cam.facing, width: { ideal: 3840 }, height: { ideal: 2160 } } });
  if (!$('cam').open) return stopCamera();
  video.srcObject = cam.stream; await video.play();
  video.style.filter = cssFilter();
  hardwareControls(cam.stream.getVideoTracks()[0], hard, video);
  if (cam.level) addEventListener('devicemotion', onMotion);
  // analyse de la lumière : conseils en mode Auto
  const probe = canvas(32, 32), pc = probe.getContext('2d', { willReadFrequently: true });
  analyse = setInterval(() => {
    if (!video.videoWidth) return;
    pc.drawImage(video, 0, 0, 32, 32);
    const d = pc.getImageData(0, 0, 32, 32).data;
    let all = 0, centre = 0;
    for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
      const i = (y * 32 + x) * 4, l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      all += l; if (x >= 8 && x < 24 && y >= 8 && y < 24) centre += l;
    }
    all /= 1024; centre /= 256;
    cam.dark = all < 60;
    view.querySelector('.advice').textContent = cam.mode !== 'auto' ? CAM_MODES[cam.mode].hint
      : cam.dark ? 'Faible lumière : mode nuit automatique, ne bougez pas' : centre < all * 0.65 ? 'Contre-jour : tournez-vous vers la lumière'
      : all > 205 ? 'Scène très claire : évitez le soleil direct' : 'Lumière correcte : vous pouvez déclencher';
  }, 700);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function grab(video) {
  const night = cam.mode === 'nuit' || (cam.mode === 'auto' && cam.dark);
  const track = cam.stream.getVideoTracks()[0];
  if (!night && cam.zoom === 1 && window.ImageCapture) {
    // pleine résolution du capteur quand le navigateur le permet
    try {
      const blob = await Promise.race([new ImageCapture(track).takePhoto(), sleep(2500).then(() => null)]);
      if (blob) return await createImageBitmap(blob);
    } catch { /* repli sur l'image vidéo */ }
  }
  const w = video.videoWidth / cam.zoom, h = video.videoHeight / cam.zoom;
  const k = Math.min(1, 3840 / Math.max(w, h));
  const out = canvas(w * k, h * k), c = out.getContext('2d', { willReadFrequently: true });
  const draw = () => c.drawImage(video, (video.videoWidth - w) / 2, (video.videoHeight - h) / 2, w, h, 0, 0, out.width, out.height);
  draw();
  if (night) {
    const first = c.getImageData(0, 0, out.width, out.height), sum = Uint16Array.from(first.data);
    for (let n = 1; n < 8; n++) { await sleep(90); draw(); const d = c.getImageData(0, 0, out.width, out.height).data; for (let i = 0; i < d.length; i++) sum[i] += d[i]; }
    for (let i = 0; i < sum.length; i++) first.data[i] = sum[i] / 8;
    c.putImageData(first, 0, 0);
  }
  return out;
}

async function shoot(view) {
  if (cam.busy || !cam.stream) return;
  cam.busy = true;
  const video = view.querySelector('video'), count = view.querySelector('.count');
  try {
    for (let n = cam.timer; n > 0 && $('cam').open; n--) { count.textContent = n; await sleep(1000); }
    count.textContent = '';
    if (!$('cam').open) return;
    const image = await grab(video);
    const settings = { ...CAM_MODES[cam.mode].settings, contrast: (CAM_MODES[cam.mode].settings.contrast || 0) + cam.contrast, exposure: cam.exposure };
    if (cam.effect !== 'aucun') settings.effect = cam.effect;
    if (cam.mode === 'auto' && cam.dark) Object.assign(settings, CAM_MODES.nuit.settings);
    const mode = cam.mode;
    $('cam').close();
    openLab(image, { settings, mode });
  } finally { cam.busy = false; }
}

function openCamera(mode = 'auto') {
  const view = $('cam');
  cam.mode = mode; cam.exposure = 0; cam.contrast = 0; cam.effect = 'aucun';
  const video = el('video', { playsInline: true, muted: true });
  const advice = el('p', { className: 'advice', textContent: CAM_MODES[mode].hint });
  const modes = el('div', { className: 'modesbar' }, ...Object.entries(CAM_MODES).map(([key, m]) => {
    const b = button(m.label, () => {
      cam.mode = key; advice.textContent = m.hint; video.style.filter = cssFilter();
      for (const x of modes.children) x.classList.toggle('on', x === b);
    });
    b.classList.toggle('on', key === mode);
    return b;
  }));
  const grid = el('div', { className: 'grid3', hidden: !cam.grid }), level = el('div', { id: 'camLevel', hidden: !cam.level });
  const timer = button(`Retardateur : ${cam.timer ? cam.timer + ' s' : 'non'}`, () => {
    cam.timer = { 0: 3, 3: 10, 10: 0 }[cam.timer]; timer.textContent = `Retardateur : ${cam.timer ? cam.timer + ' s' : 'non'}`;
  });
  const effect = el('select', { onchange: () => { cam.effect = effect.value; video.style.filter = cssFilter(); } },
    ...Object.entries(EFFECTS).map(([value, textContent]) => el('option', { value, textContent })));
  const fail = el('p', { className: 'msg' });
  view.replaceChildren(
    el('div', { className: 'row' }, el('h2', { textContent: 'Caméra Pro', style: 'flex:1;margin:0' }), button('Fermer', () => view.close())),
    modes,
    el('div', { className: 'viewfinder' }, video, grid, level, el('div', { className: 'count' })),
    advice, fail,
    el('div', { className: 'shutterrow' },
      button('Retourner', () => { cam.facing = cam.facing === 'environment' ? 'user' : 'environment'; startCamera(view).catch(showError); }),
      el('button', { type: 'button', className: 'shutter', ariaLabel: 'Prendre la photo', onclick: () => shoot(view) }),
      timer),
    el('details', {}, el('summary', { textContent: 'Réglages' }), el('div', { className: 'hard' }),
      el('label', { className: 'slide' }, el('span', { textContent: 'Filtre' }), effect),
      el('div', { className: 'row' },
        button('Grille', () => { cam.grid = !cam.grid; grid.hidden = !cam.grid; }),
        button('Niveau d’horizon', async () => {
          cam.level = !cam.level; level.hidden = !cam.level;
          if (!cam.level) return removeEventListener('devicemotion', onMotion);
          try { await window.DeviceMotionEvent?.requestPermission?.(); } catch { /* refus : le niveau reste immobile */ }
          addEventListener('devicemotion', onMotion);
        }))));
  function showError() {
    fail.textContent = 'Caméra inaccessible. Autorisez-la dans les réglages du navigateur, ou utilisez l’appareil photo du téléphone.';
    if (!view.querySelector('#native')) fail.after(el('button', { type: 'button', id: 'native', className: 'gold', textContent: 'Ouvrir l’appareil photo du téléphone', onclick: () => { view.close(); $('camera').click(); } }));
  }
  view.showModal();
  startCamera(view).catch(showError);
}

// ---------- export JPEG, PNG, WebP, TIFF ----------
function tiff(cv) {
  const { width: w, height: h } = cv, rgba = cv.getContext('2d').getImageData(0, 0, w, h).data;
  const tags = 10, ifd = 8, bits = ifd + 2 + tags * 12 + 4, start = bits + 6;
  const buffer = new ArrayBuffer(start + w * h * 3), v = new DataView(buffer), out = new Uint8Array(buffer);
  v.setUint16(0, 0x4949); v.setUint16(2, 42, true); v.setUint32(4, ifd, true); v.setUint16(ifd, tags, true);
  [[256, 4, 1, w], [257, 4, 1, h], [258, 3, 3, bits], [259, 3, 1, 1], [262, 3, 1, 2], [273, 4, 1, start], [277, 3, 1, 3], [278, 4, 1, h], [279, 4, 1, w * h * 3], [284, 3, 1, 1]]
    .forEach(([tag, type, n, value], i) => {
      const at = ifd + 2 + i * 12;
      v.setUint16(at, tag, true); v.setUint16(at + 2, type, true); v.setUint32(at + 4, n, true); v.setUint32(at + 8, value, true);
    });
  for (let i = 0; i < 3; i++) v.setUint16(bits + i * 2, 8, true);
  for (let i = 0, j = start; i < rgba.length; i += 4) { out[j++] = rgba[i]; out[j++] = rgba[i + 1]; out[j++] = rgba[i + 2]; }
  return new Blob([buffer], { type: 'image/tiff' });
}

async function loadCanvas(url) {
  const bmp = await createImageBitmap(await (await fetch(url)).blob());
  const cv = canvas(bmp.width, bmp.height);
  cv.getContext('2d').drawImage(bmp, 0, 0);
  return cv;
}

function exportRow(url, name) {
  const format = el('select', { ariaLabel: 'Format' }, ...['JPEG', 'PNG', 'WebP', 'TIFF'].map(f => el('option', { textContent: f })));
  return el('div', { className: 'row' }, format, button('Exporter', async () => {
    const cv = await loadCanvas(url);
    const blob = format.value === 'TIFF' ? tiff(cv) : await new Promise(ok => cv.toBlob(ok, `image/${format.value.toLowerCase()}`, 0.95));
    const ext = blob.type.split('/')[1].replace('jpeg', 'jpg'); // certains navigateurs ne savent pas écrire le WebP
    const a = el('a', { href: URL.createObjectURL(blob), download: `${name}.${ext}` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }));
}

$('cam').addEventListener('close', stopCamera);
document.addEventListener('visibilitychange', () => { if (document.hidden && $('cam').open) $('cam').close(); });
for (const b of document.querySelectorAll('[data-camera]')) b.onclick = () => { go('photo'); openCamera(b.dataset.camera); };
for (const id of ['camera', 'import']) $(id).onchange = async () => {
  const f = $(id).files[0];
  if (f && state) await openPhotoFile(f).catch(() => { $('photoMsg').textContent = 'Photo illisible.'; });
  $(id).value = '';
};
