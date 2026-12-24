// FideliA Studio AI : vidéos, scénarios, voix et studio photo (Node 20+, aucune dépendance)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2];
  }
}
const PORT = Number(process.env.PORT) || 3000;
const KEY = process.env.XAI_API_KEY || '';
const BASE = process.env.XAI_BASE_URL || 'https://api.x.ai/v1';
const VIDEO_MODEL = process.env.XAI_VIDEO_MODEL || 'grok-imagine-video-1.5-lite';
const TEXT_MODEL = process.env.XAI_TEXT_MODEL || 'grok-4.7';
const DAILY_CAP = Number(process.env.PLAFOND_JOUR_USD) || 5;
const RATES = { '480p': 0.02, '720p': 0.03 }; // $/s, à vérifier sur la page tarifs xAI
const IMAGE_FEE = 0.01;
const PASSWORD = process.env.APP_PASSWORD || '';
if (PASSWORD && PASSWORD.length < 12) throw new Error('APP_PASSWORD : 12 caractères minimum.');
if (process.env.RENDER && !PASSWORD) throw new Error('APP_PASSWORD est obligatoire en ligne.');
const DATA = process.env.DATA_DIR || __dirname; // disque persistant en ligne
const VIDEOS = path.join(DATA, 'videos');
const HISTORY = path.join(VIDEOS, 'historique.json');
fs.mkdirSync(VIDEOS, { recursive: true });

// Studio photo (Gemini)
const GEMINI_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_URL = process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta';
const PHOTO_MODEL = process.env.GEMINI_IMAGE_MODEL || 'gemini-nano-banana-3';
const PHOTO_RATE = 0.055; // $ par proposition 2K, photo envoyée comprise (estimation)
const PHOTOS = path.join(DATA, 'photos');
const PHOTO_HISTORY = path.join(PHOTOS, 'historique.json');
fs.mkdirSync(PHOTOS, { recursive: true });
let photos = fs.existsSync(PHOTO_HISTORY) ? JSON.parse(fs.readFileSync(PHOTO_HISTORY, 'utf8')) : [];
for (const p of photos) if (p.status === 'en cours') p.status = 'interrompu';
const savePhotos = () => fs.writeFileSync(PHOTO_HISTORY, JSON.stringify(photos, null, 2));
const KEEP = " Ne modifie ni les traits du visage, ni la couleur et la texture de peau, ni la coiffure. N'ajoute aucune personne.";
const STYLES = {
  amelioration: ['Corrige exposition, couleurs, netteté et bruit avec un rendu naturel.', 'Sublime la photo avec un éclairage et un étalonnage de studio professionnel.'],
  restauration: ['Restaure cette photo : supprime rayures, taches et flou, sans coloriser.', 'Restaure cette photo et colorise-la de façon réaliste.'],
  portrait: ['Fais-en un portrait professionnel : lumière douce, fond existant flouté.', 'Fais-en un portrait de studio : éclairage professionnel et fond neutre uni.'],
};

async function retouch(dataUrl, instruction) {
  const [, mime, data] = dataUrl.match(/^data:(image\/[a-z]+);base64,(.+)$/);
  const r = await fetch(GEMINI_URL + '/interactions', {
    method: 'POST',
    headers: { 'x-goog-api-key': GEMINI_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: PHOTO_MODEL,
      input: [{ type: 'text', text: instruction }, { type: 'image', mime_type: mime, data }],
      response_format: { type: 'image', image_size: '2K' } }),
    signal: AbortSignal.timeout(180000),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`API Gemini ${r.status} : ${text.slice(0, 300)}`);
  const out = JSON.parse(text);
  const image = out.output_image || (out.steps || []).flatMap(s => s.content || []).filter(c => c.type === 'image').pop();
  if (!image?.data) throw new Error('Gemini n’a renvoyé aucune image.');
  return { data: Buffer.from(image.data, 'base64'), ext: image.mime_type === 'image/png' ? 'png' : 'jpg' };
}

async function processPhoto(job, image, consigne) {
  const names = ['fidele', 'studio'];
  const results = await Promise.allSettled(names.map(async (name, i) => {
    const out = await retouch(image, STYLES[job.style][i] + ' ' + consigne + KEEP);
    const file = `${name}.${out.ext}`;
    if (!job.deleted) fs.writeFileSync(path.join(PHOTOS, job.id, file), out.data);
    return { name, file };
  }));
  job.files = results.filter(r => r.status === 'fulfilled').map(r => r.value);
  const failed = results.find(r => r.status === 'rejected');
  if (failed) job.error = failed.reason.message;
  job.status = job.files.length ? 'prêt' : 'échec';
  savePhotos();
}

function newPhoto({ image, style, consigne }) {
  if (!/^data:image\/(png|jpeg|webp);base64,/.test(image || '')) throw fail('Photo PNG, JPEG ou WebP attendue.');
  if (!Object.hasOwn(STYLES, style)) throw fail('Type de retouche inconnu.');
  const price = GEMINI_KEY ? 2 * PHOTO_RATE : 0;
  if (spentToday() + price > DAILY_CAP + 1e-9) throw fail(`Plafond du jour atteint (${DAILY_CAP} $).`);
  const job = { id: Date.now().toString(36), day: today(), style, cost: price, status: 'en cours', files: [] };
  const [, ext, data] = image.match(/^data:image\/([a-z]+);base64,(.+)$/);
  job.original = `original.${ext === 'jpeg' ? 'jpg' : ext}`;
  fs.mkdirSync(path.join(PHOTOS, job.id));
  fs.writeFileSync(path.join(PHOTOS, job.id, job.original), Buffer.from(data, 'base64'));
  photos.unshift(job); savePhotos();
  if (!GEMINI_KEY) { job.status = 'simulé'; savePhotos(); return job; }
  processPhoto(job, image, String(consigne || '').slice(0, 500)).catch(e => { job.status = 'échec'; job.error = e.message; savePhotos(); });
  return job;
}

function deletePhoto({ id }) {
  const job = photos.find(p => p.id === id && !p.deleted);
  if (!job) throw fail('Photo inconnue.', 404);
  fs.rmSync(path.join(PHOTOS, job.id), { recursive: true, force: true });
  job.deleted = true; job.files = []; delete job.original; savePhotos(); // le coût reste compté
  return { ok: true };
}

let jobs = fs.existsSync(HISTORY) ? JSON.parse(fs.readFileSync(HISTORY, 'utf8')) : [];
const save = () => fs.writeFileSync(HISTORY, JSON.stringify(jobs, null, 2));
const today = () => new Date().toLocaleDateString('fr-CA');
const spentToday = () => [...jobs, ...photos, ...voices].filter(j => j.day === today()).reduce((s, j) => s + j.cost, 0);
const cost = (duration, resolution, hasImage) =>
  Math.round((duration * RATES[resolution] + (hasImage ? IMAGE_FEE : 0)) * 100) / 100;

async function xai(route, body, timeout = 60000) {
  const r = await fetch(BASE + route, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeout),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`API xAI ${r.status} : ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

function fail(message, status = 400) { const e = new Error(message); e.status = status; return e; }

async function enrich({ request, duration }) {
  if (!request || !request.trim()) throw fail('Décrivez la séquence voulue.');
  if (!KEY) return { prompt: request.trim(), note: 'Mode simulation : prompt non enrichi.' };
  const data = await xai('/chat/completions', {
    model: TEXT_MODEL,
    messages: [
      { role: 'system', content: `Tu es réalisateur de documentaires. Transforme la demande en un seul prompt vidéo de ${Number(duration) || 6} secondes : sujet, décor, lumière, mouvement de caméra, ambiance sonore. Pas de narrateur ni de dialogue sauf demande explicite. Réponds en français, avec le prompt seul.` },
      { role: 'user', content: request.trim() },
    ],
  });
  return { prompt: data.choices[0].message.content.trim() };
}

// rendu ajouté à chaque prompt vidéo ; « chaud » par défaut
const LOOKS = {
  chaud: "Lumière chaude de fin d'après-midi, reflets dorés, image claire et lumineuse, ombres détaillées, contraste marqué, couleurs riches et saturées, rendu cinéma naturel.",
  naturel: 'Image claire et nette, couleurs fidèles, contraste équilibré.',
  documentaire: 'Style documentaire réaliste, lumière naturelle, caméra stable, détails fins.',
  reportage: 'Style reportage de terrain, caméra à l’épaule, lumière du jour, rendu authentique.',
  noir: 'Style film noir, noir et blanc très contrasté, ombres profondes.',
  archive: 'Aspect film d’archive, grain visible, couleurs passées.',
  aucun: '',
};

// scénarios (Grok texte) et voix de narration (Grok TTS)
function store(dir) {
  const folder = path.join(DATA, dir); fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, 'historique.json');
  const list = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
  return { folder, list, save: () => fs.writeFileSync(file, JSON.stringify(list, null, 2)) };
}
const scripts = store('scenarios');
const voiceStore = store('voix');
const voices = voiceStore.list;
const VOICES = ['eve', 'ara', 'rex', 'sal', 'leo'];
const VOICE_RATE = 0.000015; // $ par caractère (15 $ par million)
const TYPES = { documentaire: 'un documentaire', film: 'un film', serie: 'un épisode de série', reportage: 'un reportage', scenario: 'une vidéo scénarisée' };

async function writeScript({ subject, type, scenes }) {
  subject = String(subject || '').trim().slice(0, 3000);
  const count = Number(scenes);
  if (!subject) throw fail('Indiquez le sujet.');
  if (!Object.hasOwn(TYPES, type)) throw fail('Type inconnu.');
  if (!Number.isInteger(count) || count < 2 || count > 30) throw fail('Nombre de scènes : 2 à 30.');
  if (!KEY) throw fail('Clé Grok absente : scénario impossible.');
  const data = await xai('/chat/completions', {
    model: TEXT_MODEL,
    messages: [
      { role: 'system', content: `Tu écris le scénario de ${TYPES[type]} en ${count} scènes de 10 secondes. Pour chaque scène : un titre court, la narration en français (25 mots au plus, dite par un seul narrateur) et un prompt vidéo en français (sujet, décor, lumière, mouvement de caméra, sans dialogue). N'invente ni fait, ni chiffre, ni citation sur des personnes ou des événements réels. Réponds uniquement en JSON : {"titre":"","scenes":[{"titre":"","narration":"","prompt":""}]}` },
      { role: 'user', content: subject },
    ],
  }, 240000);
  let out;
  try { const t = data.choices[0].message.content; out = JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)); }
  catch { throw fail('Réponse de Grok illisible, réessayez.', 502); }
  if (!Array.isArray(out.scenes) || !out.scenes.length) throw fail('Scénario vide, réessayez.', 502);
  const item = { id: Date.now().toString(36), day: today(), type, title: String(out.titre || subject).slice(0, 120),
    scenes: out.scenes.slice(0, 30).map(x => ({ title: String(x?.titre || ''), narration: String(x?.narration || ''), prompt: String(x?.prompt || '') })) };
  scripts.list.unshift(item); scripts.save(); return item;
}

async function speak({ text, voice }) {
  text = String(text || '').trim();
  if (!text) throw fail('Texte vide.');
  if (text.length > 15000) throw fail('15 000 caractères maximum.');
  if (!VOICES.includes(voice)) throw fail('Voix inconnue.');
  if (!KEY) throw fail('Clé Grok absente : voix impossible.');
  const price = Math.round(text.length * VOICE_RATE * 10000) / 10000;
  if (spentToday() + price > DAILY_CAP + 1e-9) throw fail(`Plafond du jour atteint (${DAILY_CAP} $).`);
  const item = { id: Date.now().toString(36), day: today(), text, voice, cost: price };
  voices.unshift(item); voiceStore.save(); // réservé avant l'appel pour que le plafond tienne
  try {
    const r = await fetch(BASE + '/tts', { method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, voice_id: voice, language: 'fr' }), signal: AbortSignal.timeout(180000) });
    if (!r.ok) { if (r.status < 500) item.cost = 0; throw new Error(`API xAI ${r.status} : ${(await r.text()).slice(0, 300)}`); }
    const bytes = Buffer.from(await r.arrayBuffer());
    item.file = `voix-${item.id}.mp3`;
    fs.writeFileSync(path.join(voiceStore.folder, item.file), bytes);
  } catch (e) { item.deleted = true; voiceStore.save(); throw fail(e.message, 502); }
  voiceStore.save(); return item;
}

function remove(kind, { id }) {
  const [list, persist, folder] = kind === 'voix' ? [voices, voiceStore.save, voiceStore.folder]
    : kind === 'scenario' ? [scripts.list, scripts.save, scripts.folder] : [jobs, () => save(), VIDEOS];
  const item = list.find(x => x.id === id && !x.deleted);
  if (!item) throw fail('Élément inconnu.', 404);
  if (item.file) fs.rmSync(path.join(folder, item.file), { force: true });
  item.deleted = true; delete item.file; persist(); // le coût reste compté
  return { ok: true };
}

async function generate({ prompt, duration, resolution, aspect, image, look = 'chaud' }) {
  duration = Number(duration);
  if (!prompt || !prompt.trim()) throw fail('Prompt vide.');
  if (!Number.isInteger(duration) || duration < 1 || duration > 15) throw fail('Durée : 1 à 15 secondes.');
  if (!Object.hasOwn(RATES, resolution)) throw fail('Résolution : 480p ou 720p.');
  if (!['16:9', '9:16'].includes(aspect)) throw fail('Format : 16:9 ou 9:16.');
  if (image && !/^data:image\/(png|jpeg|webp);base64,/.test(image)) throw fail('Image PNG, JPEG ou WebP attendue.');
  if (!Object.hasOwn(LOOKS, look)) throw fail('Ambiance inconnue.');
  let finalPrompt = prompt.trim();
  if (LOOKS[look] && !finalPrompt.includes(LOOKS[look])) finalPrompt += ' ' + LOOKS[look];
  const price = cost(duration, resolution, !!image);
  if (spentToday() + price > DAILY_CAP + 1e-9) throw fail(`Plafond du jour atteint (${DAILY_CAP} $).`);

  const job = { id: Date.now().toString(36), day: today(), prompt: finalPrompt, duration, resolution, aspect,
    hasImage: !!image, cost: KEY ? price : 0, status: 'en cours', simulation: !KEY };
  jobs.unshift(job); save(); // réservé avant l'appel pour que le plafond tienne
  if (!KEY) { job.status = 'simulé'; save(); return job; }
  try {
    const body = { model: VIDEO_MODEL, prompt: job.prompt, duration, resolution, aspect_ratio: aspect };
    if (image) body.image = { url: image };
    job.requestId = (await xai('/videos/generations', body)).request_id;
  } catch (e) {
    job.status = 'échec'; job.error = e.message;
    if (/API xAI 4\d\d/.test(e.message)) job.cost = 0; // demande refusée
    save(); throw fail(e.message, 502);
  }
  save(); return job;
}

async function refresh(id) {
  const job = jobs.find(j => j.id === id);
  if (!job) throw fail('Séquence inconnue.', 404);
  if (job.deleted || job.status !== 'en cours' || !job.requestId) return job;
  const data = await xai(`/videos/${encodeURIComponent(job.requestId)}`);
  if (data.status === 'done' && data.video?.url) {
    const r = await fetch(data.video.url, { signal: AbortSignal.timeout(180000) });
    if (!r.ok) throw fail(`Téléchargement impossible (${r.status}).`, 502);
    const bytes = Buffer.from(await r.arrayBuffer());
    if (job.deleted) return job; // supprimée pendant le téléchargement
    job.file = `sequence-${job.id}.mp4`; // les liens xAI sont temporaires : on garde le fichier
    fs.writeFileSync(path.join(VIDEOS, job.file), bytes);
    job.status = 'prêt';
  } else if (['failed', 'expired'].includes(data.status)) {
    job.status = 'échec'; job.error = data.error?.message || data.status;
  }
  save(); return job;
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 15e6) { reject(fail('Fichier trop gros (10 Mo max).', 413)); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks))); } catch { reject(fail('Requête invalide.')); } });
  });
}

// mot de passe (authentification du navigateur), avec blocage après 10 échecs en 15 minutes
const failures = new Map();
const hash = s => crypto.createHash('sha256').update(s).digest();
function authorized(req, res) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',').pop().trim();
  let f = failures.get(ip);
  if (f && Date.now() - f.since > 15 * 60e3) { failures.delete(ip); f = null; }
  if (f && f.count >= 10) { res.writeHead(429); res.end('Trop de tentatives. Réessayez dans 15 minutes.'); return false; }
  const [scheme, value] = String(req.headers.authorization || '').split(' ');
  if (scheme === 'Basic' && value) {
    const given = Buffer.from(value, 'base64').toString();
    if (crypto.timingSafeEqual(hash(given.slice(given.indexOf(':') + 1)), hash(PASSWORD))) return true;
    failures.set(ip, { since: f?.since || Date.now(), count: (f?.count || 0) + 1 });
  }
  res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="FideliA Studio AI", charset="UTF-8"' }); res.end('Mot de passe requis.');
  return false;
}

// envoi avec reprise partielle, nécessaire à la lecture vidéo sur iPhone
function sendVideo(req, res, file, type = 'video/mp4') {
  const size = fs.statSync(file).size;
  const m = String(req.headers.range || '').match(/^bytes=(\d*)-(\d*)$/);
  let start = 0, end = size - 1;
  if (m && (m[1] || m[2])) {
    if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(end, Number(m[2])); }
    else start = Math.max(0, size - Number(m[2]));
    if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
  }
  res.writeHead(m ? 206 : 200, { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1,
    ...(m && { 'Content-Range': `bytes ${start}-${end}/${size}` }) });
  fs.createReadStream(file, { start, end }).pipe(res);
}

http.createServer(async (req, res) => {
  const send = (status, data, type = 'application/json') => {
    res.writeHead(status, { 'Content-Type': type }); res.end(type === 'application/json' ? JSON.stringify(data) : data);
  };
  try {
    if (req.url === '/sante') return send(200, { ok: true });
    if (PASSWORD) { if (!authorized(req, res)) return; }
    // sans mot de passe : usage local uniquement, on refuse les autres noms d'hôte
    else if (![`localhost:${PORT}`, `127.0.0.1:${PORT}`].includes(req.headers.host)) return send(403, { error: 'Accès refusé.' });
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'POST') {
      if (!String(req.headers['content-type']).startsWith('application/json')) return send(415, { error: 'JSON attendu.' });
      const body = await readJson(req);
      if (url.pathname === '/api/enrichir') return send(200, await enrich(body));
      if (url.pathname === '/api/generer') return send(200, await generate(body));
      if (url.pathname === '/api/scenario') return send(200, await writeScript(body));
      if (url.pathname === '/api/voix') return send(200, await speak(body));
      const del = url.pathname.match(/^\/api\/(sequence|voix|scenario)\/supprimer$/);
      if (del) return send(200, remove(del[1], body));
      if (url.pathname === '/api/photo') return send(200, newPhoto(body));
      if (url.pathname === '/api/photo/supprimer') return send(200, deletePhoto(body));
    }
    if (url.pathname === '/api/etat') return send(200, { simulation: !KEY, cap: DAILY_CAP, spent: spentToday(), rates: RATES, imageFee: IMAGE_FEE, jobs: jobs.filter(j => !j.deleted), scripts: scripts.list.filter(x => !x.deleted), voices: voices.filter(x => !x.deleted), voiceRate: VOICE_RATE, photoSimulation: !GEMINI_KEY, photoPrice: 2 * PHOTO_RATE, photos: photos.filter(p => !p.deleted) });
    if (url.pathname.startsWith('/api/sequence/')) return send(200, await refresh(url.pathname.split('/').pop()));
    if (url.pathname.startsWith('/videos/') && url.pathname.endsWith('.mp4')) {
      const file = path.join(VIDEOS, path.basename(url.pathname));
      if (fs.existsSync(file)) return sendVideo(req, res, file);
    }
    const audio = url.pathname.match(/^\/voix\/(voix-[a-z0-9]+\.mp3)$/);
    if (audio) {
      const file = path.join(voiceStore.folder, audio[1]);
      if (fs.existsSync(file)) return sendVideo(req, res, file, 'audio/mpeg');
    }
    const asset = url.pathname.match(/^\/img\/([a-z0-9]+)\.jpg$/);
    if (asset) {
      const file = path.join(__dirname, 'public', 'img', asset[1] + '.jpg');
      if (fs.existsSync(file)) return send(200, fs.readFileSync(file), 'image/jpeg');
    }
    const photo = url.pathname.match(/^\/photos\/([a-z0-9]+)\/(original|fidele|studio)\.(jpg|png|webp)$/);
    if (photo) {
      const file = path.join(PHOTOS, photo[1], `${photo[2]}.${photo[3]}`);
      if (fs.existsSync(file)) return send(200, fs.readFileSync(file), `image/${photo[3] === 'jpg' ? 'jpeg' : photo[3]}`);
    }
    if (url.pathname === '/logo.jpg') return send(200, fs.readFileSync(path.join(__dirname, 'public', 'logo.jpg')), 'image/jpeg');
    if (url.pathname === '/') return send(200, fs.readFileSync(path.join(__dirname, 'public', 'index.html')), 'text/html; charset=utf-8');
    send(404, { error: 'Introuvable.' });
  } catch (e) { send(e.status || 500, { error: e.message }); }
}).listen(PORT, PASSWORD ? '0.0.0.0' : '127.0.0.1', () => console.log(`FideliA Studio AI : http://localhost:${PORT} ${KEY ? '' : '(mode simulation)'}`));
