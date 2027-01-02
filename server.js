// FideliA Studio AI : vidéos, scénarios, voix et studio photo (Node 20+, aucune dépendance)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawnSync } = require('child_process');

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
const DEFAULT_CAP = Number(process.env.PLAFOND_JOUR_USD) || 21; // environ 20 €
let DAILY_CAP = DEFAULT_CAP; // modifiable depuis le tableau de bord
const RATES = { '480p': 0.02, '720p': 0.03, '1080p': 0.14 }; // $/s, à vérifier sur la page tarifs xAI
// formats acceptés tels quels par le service vidéo, et formats obtenus en recadrant l'un d'eux (ffmpeg)
const ASPECTS = ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3', '21:9'];
const CROPPED = { '4:5': '3:4', '5:4': '4:3' };
const knownAspect = a => ASPECTS.includes(a) || Object.hasOwn(CROPPED, a);
const IMAGE_FEE = 0.01;
const PASSWORD = process.env.APP_PASSWORD || '';
if (PASSWORD && PASSWORD.length < 12) throw new Error('APP_PASSWORD : 12 caractères minimum.');
// comptes clients (Supabase) : ils remplacent le mot de passe unique dès que les clés sont en place
const comptes = require('./comptes')({ env: process.env, fail: (...a) => fail(...a), page: (...a) => loginPage(...a), purge: id => purge(id), settings: () => admin.settings, closing: id => paiements.closeAccount(id) });
if (process.env.RENDER && !PASSWORD && !comptes.enabled) throw new Error('APP_PASSWORD est obligatoire en ligne.');
const DATA = process.env.DATA_DIR || __dirname; // disque persistant en ligne
const VIDEOS = path.join(DATA, 'videos');
const HISTORY = path.join(VIDEOS, 'historique.json');
fs.mkdirSync(VIDEOS, { recursive: true });

// Studio photo : version « visages fidèles » (et moteur de secours)
const GEMINI_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_URL = process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta';
const PHOTO_MODEL = process.env.GEMINI_IMAGE_MODEL || 'gemini-nano-banana-3';
const PHOTO_RATE = 0.055; // $ par proposition 2K, photo envoyée comprise (estimation)
const PHOTOS = path.join(DATA, 'photos');
const PHOTO_HISTORY = path.join(PHOTOS, 'historique.json');
fs.mkdirSync(PHOTOS, { recursive: true });
let photos = fs.existsSync(PHOTO_HISTORY) ? JSON.parse(fs.readFileSync(PHOTO_HISTORY, 'utf8')) : [];
for (const p of photos) if (p.status === 'en cours') p.status = 'interrompu';
const savePhotos = () => { comptes.settle('photo', photos, savePhotos); fs.writeFileSync(PHOTO_HISTORY, JSON.stringify(photos, null, 2)); };
// prompt maître de retouche, modifiable sans toucher au code
const PHOTO_PROMPT = fs.readFileSync(path.join(__dirname, 'prompts', 'photo.md'), 'utf8').trim();

// règles de dialogue jointes à chaque vidéo ; version courte si le prompt est déjà long
const DIALOGUE_RULES = fs.readFileSync(path.join(__dirname, 'prompts', 'dialogue.md'), 'utf8').trim();
const DIALOGUE_SHORT = `STRICT DIALOGUE AND LIP-SYNC RULES (highest priority):
1. Every line is assigned to one named character; only that character speaks.
2. One speaker at a time: no overlap, background talk, whispers or extra voices.
3. Non-speakers keep mouths closed: no mouthing or imitation.
4. During narration or voice-over, no visible person moves their lips.
5. Perfect lip sync with the French syllables; no early or leftover mouth movement.
6. Say each line exactly as written: nothing invented, changed, repeated, omitted or swapped.
7. Clear natural French; keep each voice's accent, age, tone and pace.
8. Complete every sentence, about 2 s between turns when possible, never rush speech.
9. Interviews: the interviewee looks at the interviewer, not the camera; an off-camera interviewer stays unseen.
10. Same faces, voices and clothes throughout.
11. No added commentary or vocal reactions.
12. Check all of this before generating.
A character without an assigned line must not speak.`;
const VIDEO_PROMPT_MAX = 4096; // limite du service vidéo

// modification par texte (vêtements, décor, posture) : consignes à part, le prompt de restauration interdit tout changement
const EDIT_PROMPT = fs.readFileSync(path.join(__dirname, 'prompts', 'modification.md'), 'utf8').trim();
const EDIT_FIELDS = { vetements: ['Vêtements', 600], decor: ['Décor et environnement', 600], posture: ['Posture', 600], libre: ['Demande ou script', 2000] };
// première barrière, avant les filtres du service d'images ; « pieds nus » et « bras nus » restent permis
const NUDE = /(?<!\p{L})(nue?s?|nudit\p{L}*|d[ée]nud\p{L}*|d[ée]shabill\p{L}*|sans (v[êe]tements?|habits?|haut)|seins?|fesses?|topless|[ée]rotiques?|sexy|sexuel\p{L}*|porn\p{L}*|nude|naked|undress\p{L}*)(?!\p{L})/iu;
const SKIMPY = /(?<!\p{L})(lingerie|sous[- ]v[êe]tements?|culottes?|soutien[- ]gorge|strings?|bikinis?|maillots? de bain|underwear|swimsuit)(?!\p{L})/iu;
const bareLimbs = /(?<!\p{L})(pieds|bras|t[êe]te) nue?s?(?!\p{L})/giu;

function editRequest(edit, consent) {
  const lines = Object.entries(EDIT_FIELDS).map(([key, [label, max]]) => [label, String(edit?.[key] || '').trim().slice(0, max)]).filter(([, text]) => text);
  if (!lines.length) throw fail('Écrivez ce qu’il faut modifier : vêtements, décor, posture ou votre script.');
  if (consent !== true) throw fail('Confirmez que les personnes de la photo sont majeures et d’accord.');
  if (lines.some(([, text]) => NUDE.test(text.replace(bareLimbs, '')) || SKIMPY.test(text)))
    throw fail('Demande refusée : pas de nudité, de tenue dénudée (lingerie, maillot de bain) ni de contenu sexuel.');
  return `${EDIT_PROMPT}\n\nChangements demandés :\n${lines.map(([label, text]) => `- ${label} : ${text}`).join('\n')}`;
}

// restauration de photos anciennes : travaux au choix
const RESTORE_PROMPT = fs.readFileSync(path.join(__dirname, 'prompts', 'restauration.md'), 'utf8').trim();
const RESTORE_OPTIONS = {
  reparer: 'Réparer les déchirures, plis, taches, rayures et parties effacées.',
  nettete: 'Retrouver la netteté et les détails, réduire le flou, le bruit et le grain excessif.',
  couleurs: 'Raviver les couleurs, corriger le jaunissement, l’exposition et le contraste.',
  coloriser: 'Coloriser la photo noir et blanc ou sépia avec des couleurs naturelles et plausibles pour l’époque.',
};

// agrandissement HD et détourage : moteurs qui gardent les pixels d'origine (chez fal, comme le clip)
const HD_MODEL = 'fal-ai/topaz/upscale/image', HD_PRICE = 0.08, HD_PIXELS = 16e6; // 16 Mpx : lisible sur tous les téléphones
const CUT_MODEL = 'fal-ai/birefnet/v2', CUT_PRICE = 0.01; // facturé au temps de calcul : montant réservé par prudence

async function falImage(job, model, input) {
  const url = (await falQueue(job, model, input, 'Moteur image')).image?.url;
  if (!url) throw new Error('Aucune image renvoyée.');
  const file = await fetch(url, { signal: AbortSignal.timeout(180000) });
  if (!file.ok) throw new Error(`Moteur image : téléchargement impossible (code ${file.status}).`);
  return Buffer.from(await file.arrayBuffer());
}

// file d'attente fal : envoie un travail et renvoie sa réponse
async function falQueue(job, model, input, label) {
  const headers = { Authorization: `Key ${FAL_KEY}` };
  const refused = (status, text) => {
    console.error(label, model, status, text.slice(0, 500));
    if (status === 401 || status === 403) return new Error(`${label} : accès refusé (code ${status}). Vérifiez la clé FAL_KEY et le crédit du compte.`);
    return providerError(label, status, text);
  };
  const giveBack = () => { job.cost = 0; }; // un travail refusé ou échoué n'est pas compté
  const r = await fetch(`${FAL_URL}/${model}`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal: AbortSignal.timeout(180000) });
  const sent = await r.text();
  if (!r.ok) { giveBack(); throw refused(r.status, sent); }
  const task = JSON.parse(sent);
  for (const url of [task.status_url, task.response_url]) if (new URL(url).origin !== new URL(FAL_URL).origin) throw new Error(`${label} : réponse inattendue.`);
  const end = Date.now() + 10 * 60e3;
  while (Date.now() < end) {
    await pause(Math.min(CLIP_WAIT, 3000));
    const s = await fetch(task.status_url, { headers, signal: AbortSignal.timeout(60000) }).catch(() => null);
    if (!s || s.status === 429 || s.status >= 500) continue;
    const text = await s.text();
    if (!s.ok) throw refused(s.status, text);
    const state = JSON.parse(text);
    if (state.status !== 'COMPLETED') continue;
    if (state.error) { giveBack(); throw refused(422, String(state.error)); }
    const res = await fetch(task.response_url, { headers, signal: AbortSignal.timeout(120000) });
    const body = await res.text();
    if (!res.ok) { giveBack(); throw refused(res.status, body); }
    return JSON.parse(body);
  }
  throw new Error(`${label} : trop long, abandon après 10 minutes.`);
}

// taille réelle de la photo reçue, pour borner l'agrandissement
const imageSize = file => new Promise(resolve => execFile(FFMPEG, ['-hide_banner', '-i', file], (err, out, log) => {
  const m = String(log).match(/Video:.*?, (\d{2,5})x(\d{2,5})/);
  resolve(m ? [Number(m[1]), Number(m[2])] : null);
}));

async function processEnhance(job, tool, image, { factor, denoise }) {
  try {
    let data;
    if (tool === 'hd') {
      const size = await imageSize(path.join(PHOTOS, job.id, job.original));
      if (!size) { job.cost = 0; throw new Error('Cette photo n’a pas pu être lue.'); }
      const upscale = Math.floor(Math.max(1, Math.min(Number(factor) === 4 ? 4 : 2, Math.sqrt(HD_PIXELS / (size[0] * size[1])))) * 100) / 100;
      data = await falImage(job, HD_MODEL, { image_url: image, model: 'Standard V2', upscale_factor: upscale, output_format: 'jpeg',
        face_enhancement: true, face_enhancement_creativity: 0, enable_safety_checker: true, ...(denoise ? { denoise: 0.6, fix_compression: 0.5 } : {}) });
    } else {
      data = await falImage(job, CUT_MODEL, { image_url: image, model: 'General Use (Heavy)', operating_resolution: '2048x2048', refine_foreground: true, output_format: 'png', sync_mode: true });
    }
    const name = tool === 'hd' ? 'hd' : 'detourage', file = `${name}.${tool === 'hd' ? 'jpg' : 'png'}`;
    if (!job.deleted) fs.writeFileSync(path.join(PHOTOS, job.id, file), data);
    job.files = [{ name, file }];
  } catch (e) { job.error = e.message; }
  job.status = job.files.length ? 'prêt' : 'échec';
  savePhotos();
}

// création d'une image à partir d'un texte : style, format et résolution au choix
const IMAGE_STYLES = {
  photo: 'Photographie réaliste professionnelle, lumière naturelle, détails fins.',
  portrait: 'Portrait de studio professionnel, éclairage doux et soigné, fond sobre.',
  cinema: 'Image de cinéma, étalonnage cinématographique, profondeur de champ.',
  illustration: 'Illustration numérique soignée, traits nets, couleurs harmonieuses.',
  aquarelle: 'Peinture à l’aquarelle sur papier, couleurs transparentes.',
  huile: 'Peinture à l’huile, touches de pinceau visibles, lumière de maître.',
  '3d': 'Rendu 3D de grande qualité, matières et éclairage réalistes.',
  affiche: 'Affiche graphique moderne, composition forte, espace pour un titre.',
};
const IMAGE_ASPECTS = ['1:1', '4:5', '3:4', '4:3', '16:9', '9:16'];
const IMAGE_SIZES = { std: [1024 * 1024, 0.2], '2k': [2048 * 1152, 0.3], '4k': [8294400, 0.5] }; // pixels, $ réservés

function newImage({ prompt, style, aspect, resolution }) {
  const text = String(prompt || '').trim().slice(0, 3000);
  if (text.length < 3) throw fail('Décrivez l’image voulue.');
  if (!Object.hasOwn(IMAGE_STYLES, style) || !IMAGE_ASPECTS.includes(aspect) || !Object.hasOwn(IMAGE_SIZES, resolution)) throw fail('Réglage inconnu.');
  if (NUDE.test(text.replace(bareLimbs, ''))) throw fail('Demande refusée : pas de nudité ni de contenu sexuel.');
  if (!OPENAI_KEY) throw fail('La création d’image n’est pas disponible (clé manquante).');
  const [pixels, price] = IMAGE_SIZES[resolution];
  comptes.budget(price);
  if (spentToday() + price > DAILY_CAP + 1e-9) throw capFail();
  const job = { id: Date.now().toString(36), day: today(), ...comptes.mark(), created: true, cost: price, status: 'en cours', files: [] };
  photos.unshift(job); savePhotos();
  (async () => {
    const r = await fetch(OPENAI_URL + '/images/generations', { method: 'POST', headers: { Authorization: `Bearer ${OPENAI_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: OPENAI_MODEL, quality: 'high', output_format: 'jpeg', size: proSize(...aspect.split(':').map(Number), pixels),
        prompt: `${IMAGE_STYLES[style]}\n${text}\nAucune nudité, rien de sexuel.` }), signal: AbortSignal.timeout(300000) });
    const body = await r.text();
    if (!r.ok) { if (r.status < 500) job.cost = 0; throw providerError('Création d’image', r.status, body); }
    const out = JSON.parse(body), u = out.usage;
    if (u) job.cost = ((u.input_tokens_details?.text_tokens || u.input_tokens || 0) * 5 + (u.output_tokens || 0) * 30) / 1e6;
    if (!out.data?.[0]?.b64_json) throw new Error('Aucune image renvoyée.');
    fs.mkdirSync(path.join(PHOTOS, job.id), { recursive: true });
    if (!job.deleted) fs.writeFileSync(path.join(PHOTOS, job.id, 'original.jpg'), Buffer.from(out.data[0].b64_json, 'base64'));
    job.original = 'original.jpg'; job.status = 'prêt'; savePhotos();
  })().catch(e => { job.status = 'échec'; job.error = e.message; savePhotos(); });
  return job;
}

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
  if (!r.ok) throw providerError('Retouche photo', r.status, text);
  const out = JSON.parse(text);
  const image = out.output_image || (out.steps || []).flatMap(s => s.content || []).filter(c => c.type === 'image').pop();
  if (!image?.data) throw new Error('Aucune image renvoyée : la demande a peut-être été refusée par le filtre de contenu.');
  return { data: Buffer.from(image.data, 'base64'), ext: image.mime_type === 'image/png' ? 'png' : 'jpg' };
}

// moteur photo par défaut
const OPENAI_KEY = process.env.OPENAI_API_KEY || '';
const OPENAI_URL = process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1';
const OPENAI_MODEL = process.env.OPENAI_IMAGE_MODEL || 'gpt-image-2.6-sunburst';
const OPENAI_RESERVE_2K = 0.3;
const OPENAI_RESERVE = 0.5; // $ réservés par photo, remplacés par le coût réel

// sortie 4K : mêmes proportions que la photo, multiples de 16, côté < 3840 px, 8 294 400 px au maximum
function proSize(width, height, pixels = 8294400) {
  const ratio = Math.min(2.9, Math.max(1 / 2.9, (Number(width) / Number(height)) || 1));
  let w = Math.sqrt(pixels * ratio), h = w / ratio;
  const k = Math.min(1, 3824 / Math.max(w, h));
  const step = v => Math.floor(v * k / 16) * 16;
  return `${step(w)}x${step(h)}`;
}

async function proRetouch(job, image, instruction, size = job.size) {
  const [, mime, data] = image.match(/^data:(image\/[a-z]+);base64,(.+)$/);
  const form = new FormData();
  form.append('model', OPENAI_MODEL);
  form.append('prompt', instruction);
  form.append('quality', 'high');
  form.append('size', size);
  form.append('output_format', 'jpeg');
  form.append('image[]', new Blob([Buffer.from(data, 'base64')], { type: mime }), job.original);
  const r = await fetch(OPENAI_URL + '/images/edits', { method: 'POST', headers: { Authorization: `Bearer ${OPENAI_KEY}` }, body: form, signal: AbortSignal.timeout(300000) });
  const text = await r.text();
  // la 4K est encore expérimentale chez le fournisseur : en cas de refus, un essai en 2K
  if (r.status === 400 && size === job.size && !/moderation|safety/i.test(text)) { console.error('4K refusée', text.slice(0, 300)); return proRetouch(job, image, instruction, job.smallSize); }
  if (!r.ok) { if (r.status < 500) job.cost -= job.reserve; throw providerError('Retouche photo', r.status, text); }
  const out = JSON.parse(text);
  const u = out.usage;
  if (u) job.cost += ((u.input_tokens_details?.image_tokens || 0) * 8 + (u.input_tokens_details?.text_tokens || 0) * 5 + (u.output_tokens || 0) * 30) / 1e6 - job.reserve;
  if (!out.data?.[0]?.b64_json) throw new Error('Aucune image renvoyée.');
  return { data: Buffer.from(out.data[0].b64_json, 'base64'), ext: 'jpg' };
}

// réglages du Photo Lab et de la Caméra Pro, traduits en consignes (liste fermée)
const AI_OPTIONS = {
  restaurer: 'Corriger en priorité le flou et le bruit, restaurer les détails et les dommages.',
  portrait: 'Soigner le portrait : peau naturelle, yeux nets et lumineux, détails du visage, sans changer les traits.',
  flou: 'Ajouter un flou d’arrière-plan naturel (bokeh), le sujet restant parfaitement net.',
  supprimer_fond: 'Remplacer tout l’arrière-plan par un fond neutre uni et propre, avec un détourage précis.',
  remplacer_fond: 'Remplacer l’arrière-plan par le décor décrit par l’utilisateur, avec une lumière cohérente.',
  supprimer_objet: 'Supprimer les objets désignés par l’utilisateur et reconstituer le décor derrière eux.',
};
const CAPTURE_MODES = {
  portrait: 'Photo prise en mode Portrait : mettre le visage en valeur, arrière-plan légèrement adouci.',
  studio: 'Photo prise en mode Studio : éclairage de studio professionnel.',
  cinema: 'Photo prise en mode Cinéma : étalonnage cinématographique.',
  paysage: 'Photo prise en mode Paysage : profondeur, ciel et détails lointains.',
  macro: 'Photo prise en mode Macro : netteté maximale des détails du sujet proche.',
  nuit: 'Photo prise en mode Nuit : réduire le bruit et garder l’ambiance nocturne.',
};
const SMART = 'Mode automatique : analyser la photo (visages, yeux, lumière, sujet, arrière-plan, composition) et appliquer seulement les améliorations pertinentes : qualité, netteté, lumière, couleurs et contraste, visage au naturel, réduction du bruit, arrière-plan et résolution.';

function instructions(mode, options, consigne) {
  const picked = (Array.isArray(options) ? options : []).filter(o => Object.hasOwn(AI_OPTIONS, o));
  const lines = [mode === 'auto' && !picked.length ? SMART : Object.hasOwn(CAPTURE_MODES, mode) ? CAPTURE_MODES[mode] : '', ...picked.map(o => AI_OPTIONS[o])].filter(Boolean);
  const text = String(consigne || '').slice(0, 500);
  if (text) lines.push(`Précision de l’utilisateur : ${text}`);
  // le prompt maître interdit de toucher au décor : une demande cochée par l'utilisateur fait exception
  if (picked.some(o => ['flou', 'supprimer_fond', 'remplacer_fond', 'supprimer_objet'].includes(o)))
    lines.push('Exception demandée explicitement : pour l’arrière-plan et les objets cités ci-dessus uniquement, ces demandes priment sur les règles de conservation du décor. Les personnes, leurs visages et leurs corps restent intacts.');
  return lines.join('\n');
}

async function processPhoto(job, image, instruction) {
  try {
    const out = OPENAI_KEY ? await proRetouch(job, image, instruction) : await retouch(image, instruction);
    const name = job.kind || (OPENAI_KEY ? 'naturel' : 'fidele');
    const file = `${name}.${out.ext}`;
    if (!job.deleted) fs.writeFileSync(path.join(PHOTOS, job.id, file), out.data);
    job.files = [{ name, file }];
  } catch (e) { job.error = e.message; }
  job.status = job.files.length ? 'prêt' : 'échec';
  savePhotos();
}

const photoPrice = (quality = '4k') => OPENAI_KEY ? (quality === '2k' ? OPENAI_RESERVE_2K : OPENAI_RESERVE) : GEMINI_KEY ? PHOTO_RATE : 0;

function newPhoto({ image, original, consigne, width, height, local, options, mode, quality, edit, consent, tool, factor, denoise }) {
  if (!/^data:image\/(png|jpeg|webp);base64,/.test(image || '')) throw fail('Photo PNG, JPEG ou WebP attendue.');
  if (tool && !['restauration', 'hd', 'detourage'].includes(tool)) throw fail('Outil inconnu.');
  let change = edit && !tool ? editRequest(edit, consent) : null; // refusée avant tout enregistrement et toute dépense
  if (tool === 'restauration') {
    const work = (Array.isArray(options) ? options : []).filter(o => Object.hasOwn(RESTORE_OPTIONS, o));
    if (!work.length) throw fail('Choisissez au moins un travail de restauration.');
    change = `${RESTORE_PROMPT}\n${work.map(o => `- ${RESTORE_OPTIONS[o]}`).join('\n')}`;
  }
  const fal = tool === 'hd' || tool === 'detourage';
  if (fal && !FAL_KEY) throw fail('Cet outil n’est pas configuré : ajoutez la clé FAL_KEY (fal.ai) dans Render.');
  if (change || fal) local = false;
  const price = tool === 'hd' ? HD_PRICE : tool === 'detourage' ? CUT_PRICE : local === true ? 0 : photoPrice(quality);
  if (price) comptes.budget(price);
  if (spentToday() + price > DAILY_CAP + 1e-9) throw capFail();
  const job = { id: Date.now().toString(36), day: today(), ...comptes.mark(), size: proSize(width, height, quality === '2k' ? 2048 * 1152 : undefined), reserve: price, smallSize: proSize(width, height, 2048 * 1152), cost: price, status: 'en cours', files: [] };
  const source = /^data:image\/(png|jpeg|webp);base64,/.test(original || '') ? original : image;
  const [, ext, data] = source.match(/^data:image\/([a-z]+);base64,(.+)$/);
  job.original = `original.${ext === 'jpeg' ? 'jpg' : ext}`;
  fs.mkdirSync(path.join(PHOTOS, job.id));
  fs.writeFileSync(path.join(PHOTOS, job.id, job.original), Buffer.from(data, 'base64'));
  if (local === true) { // retouche faite dans le navigateur : enregistrée sans appel payant
    const [, type, edited] = image.match(/^data:image\/([a-z]+);base64,(.+)$/);
    const file = `edition.${type === 'jpeg' ? 'jpg' : type}`;
    fs.writeFileSync(path.join(PHOTOS, job.id, file), Buffer.from(edited, 'base64'));
    job.files = [{ name: 'edition', file }]; job.status = 'prêt';
  }
  if (change) job.kind = tool === 'restauration' ? 'restauration' : 'modification';
  if (local !== true) job.api = fal ? 'fal' : OPENAI_KEY ? 'openai' : 'gemini';
  photos.unshift(job); savePhotos();
  if (local === true) return job;
  if (fal) { processEnhance(job, tool, image, { factor, denoise }).catch(e => { job.status = 'échec'; job.error = e.message; savePhotos(); }); return job; }
  if (!OPENAI_KEY && !GEMINI_KEY) { job.status = 'simulé'; savePhotos(); return job; }
  const extra = change ? '' : instructions(mode, options, consigne);
  processPhoto(job, image, change || PHOTO_PROMPT + (extra ? `\n\nDemandes complémentaires :\n${extra}` : '')).catch(e => { job.status = 'échec'; job.error = e.message; savePhotos(); });
  return job;
}

// une image ne montre qu'un instant : on retire le déroulé minuté et le son, qui feraient dessiner une planche
function stillPrompt(prompt) {
  const titles = /^\s*(SCÈNE|ACTION|CAMÉRA|LUMIÈRE ET COULEURS|SON|DIALOGUES|QUALITÉ)\s*:?\s*/;
  const parts = { '': [] };
  let part = '';
  for (let line of prompt.split(/\r?\n/)) {
    const m = line.match(titles);
    if (m) { part = m[1]; line = line.slice(m[0].length); parts[part] = []; }
    if (line.trim()) parts[part].push(line.trim());
  }
  const first = (parts.ACTION || []).join(' ').split(/(?<=[.!?])\s+/)[0]?.replace(/^De \d+ à \d+ secondes,?\s*/i, '') || '';
  return [...parts[''], ...(parts['SCÈNE'] || []), first, ...(parts['CAMÉRA'] || []), ...(parts['LUMIÈRE ET COULEURS'] || [])].filter(Boolean).join(' ');
}

// image de départ d'une vidéo, créée à partir du prompt ; rangée avec les photos de l'application
const IMAGE_RESERVE = 0.15; // $ réservés, remplacés par le coût réel
async function createImage({ prompt, aspect, look = 'chaud' }) {
  if (!prompt || !prompt.trim()) throw fail('Générez ou écrivez d’abord le prompt.');
  if (!knownAspect(aspect)) throw fail('Format inconnu.');
  if (!Object.hasOwn(LOOKS, look)) throw fail('Ambiance inconnue.');
  if (!OPENAI_KEY) throw fail('La création d’image n’est pas disponible (clé manquante).');
  comptes.budget(IMAGE_RESERVE);
  if (spentToday() + IMAGE_RESERVE > DAILY_CAP + 1e-9) throw capFail();
  const job = { id: Date.now().toString(36), day: today(), ...comptes.mark(), created: true, cost: IMAGE_RESERVE, status: 'en cours', files: [] };
  photos.unshift(job); savePhotos();
  try {
    const r = await fetch(OPENAI_URL + '/images/generations', {
      method: 'POST', headers: { Authorization: `Bearer ${OPENAI_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: OPENAI_MODEL, quality: 'medium', output_format: 'jpeg', size: proSize(...aspect.split(':').map(Number), 1024 * 1024),
        prompt: `${look === 'dessin' ? 'Illustration de dessin animé' : 'Photographie réaliste'}, première image d’une séquence vidéo. ${stillPrompt(prompt).slice(0, 3000)} ${LOOKS[look]} Une seule ${look === 'dessin' ? 'image' : 'photo'} plein cadre montrant un seul instant : ni planche, ni bandes, ni collage, ni vignettes, ni texte, ni chiffres, ni logo.` }),
      signal: AbortSignal.timeout(300000),
    });
    const text = await r.text();
    if (!r.ok) { if (r.status < 500) job.cost = 0; throw providerError('Création d’image', r.status, text); }
    const out = JSON.parse(text), u = out.usage;
    if (u) job.cost = ((u.input_tokens_details?.text_tokens || u.input_tokens || 0) * 5 + (u.output_tokens || 0) * 30) / 1e6;
    if (!out.data?.[0]?.b64_json) throw new Error('Aucune image renvoyée.');
    job.original = 'original.jpg';
    fs.mkdirSync(path.join(PHOTOS, job.id));
    fs.writeFileSync(path.join(PHOTOS, job.id, job.original), Buffer.from(out.data[0].b64_json, 'base64'));
    job.status = 'prêt'; savePhotos();
    return { ...job, url: `/photos/${job.id}/${job.original}` };
  } catch (e) {
    job.status = 'échec'; job.error = e.message; job.deleted = true; savePhotos(); // le coût reste compté
    throw fail(e.message, 502);
  }
}

function deletePhoto({ id }) {
  const job = photos.find(p => p.id === id && !p.deleted && comptes.mine(p));
  if (!job) throw fail('Photo inconnue.', 404);
  fs.rmSync(path.join(PHOTOS, job.id), { recursive: true, force: true });
  job.deleted = true; job.files = []; delete job.original; savePhotos(); // le coût reste compté
  return { ok: true };
}

let jobs = fs.existsSync(HISTORY) ? JSON.parse(fs.readFileSync(HISTORY, 'utf8')) : [];
const save = () => { comptes.settle('video', jobs, save); fs.writeFileSync(HISTORY, JSON.stringify(jobs, null, 2)); };
const today = () => new Date().toLocaleDateString('fr-CA');
const capFail = message => fail(comptes.paying() ? 'Le service a atteint sa limite du jour. Réessayez demain.' : message || `Plafond du jour atteint (${DAILY_CAP} $).`);
const spentToday = () => [...jobs, ...photos, ...voices, ...songs, ...films, ...subStore.list].filter(j => j.day === today()).reduce((s, j) => s + j.cost, 0);
const cost = (duration, resolution, hasImage) =>
  Math.round((duration * RATES[resolution] + (hasImage ? IMAGE_FEE : 0)) * 100) / 100;

async function xai(route, body, timeout = 60000) {
  let r, text;
  try {
    r = await fetch(BASE + route, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeout),
    });
    text = await r.text();
  } catch (e) {
    if (e.name === 'TimeoutError') throw fail('Le service a mis trop de temps à répondre, réessayez.', 504);
    throw e;
  }
  if (!r.ok) throw providerError('Génération', r.status, text);
  return JSON.parse(text);
}

function providerError(label, status, body) {
  console.error(label, status, String(body).slice(0, 500));
  if (status === 400 && /moderation|safety|content[ _-]?policy/i.test(body)) return new Error(`${label} : refusée par le filtre de contenu du service (code ${status}).`);
  if (status === 429 && /in progress/i.test(body)) return new Error(`${label} : trop de vidéos en cours pour votre solde xAI. Attendez la fin d’une vidéo ou ajoutez du crédit (code ${status}).`);
  const why = status === 401 || status === 403 ? 'clé refusée' : status === 429 ? 'quota ou crédit épuisé' : status >= 500 ? 'service momentanément indisponible' : 'demande refusée';
  return new Error(`${label} : ${why} (code ${status}).`);
}
function fail(message, status = 400) { const e = new Error(message); e.status = status; return e; }

const DIRECTOR = `Tu es réalisateur et chef opérateur. Écris un prompt détaillé pour un générateur vidéo, à partir de la demande.
Réponds en français, en texte simple, avec ces rubriques dans cet ordre, une à trois phrases précises chacune :
SCÈNE (sujets, décor, moment)
ACTION (ce qui se passe, seconde par seconde, réaliste pour la durée)
CAMÉRA (cadrage, objectif, mouvement, profondeur de champ)
LUMIÈRE ET COULEURS (selon le style demandé)
SON (ambiance ; pas de narrateur ni de dialogue sauf demande explicite)
DIALOGUES (une ligne par prise de parole : « secondes, personnage nommé ou sa fonction : "réplique en français" » ; ou « Aucun dialogue » ; pour une voix off : « Narrateur (voix off) : "texte" », aucune personne à l’écran ne bouge les lèvres)
QUALITÉ (rendu photoréaliste, anatomie et visages naturels et identiques du début à la fin, aucun texte ni logo ajouté)
Dialogues : un seul locuteur à la fois ; répliques de 10 mots au plus ; débit lent ; environ 2 secondes de pause entre deux prises de parole si la durée le permet ; jamais plus de texte que la durée ne permet de dire. Les répliques fournies dans la demande sont recopiées mot pour mot, sans coupe ni ajout ; si elles ne tiennent pas dans la durée, garde-les et signale-le par la ligne « ATTENTION : durée trop courte ». Une personne qui écoute garde la bouche fermée. En interview, la personne regarde son interlocuteur, pas la caméra, sauf demande contraire.
Respecte la demande : garde ses personnes, lieux et objets, n'en change pas l'histoire. 300 mots au plus, répliques comprises.
Si la demande ne décrit qu'un style ou une qualité d'image, sans aucun sujet, lieu ni action, propose une scène simple qui met ce style en valeur, et commence ta réponse par la seule ligne SCENE_PROPOSEE, suivie du prompt complet.`;

async function enrich({ request, duration, look, aspect }) {
  if (!request || !request.trim()) throw fail('Décrivez la séquence voulue.');
  if (!KEY) return { prompt: request.trim(), note: 'Mode simulation : prompt non enrichi.' };
  const style = Object.hasOwn(LOOKS, look) ? LOOKS[look] : '';
  const data = await xai('/chat/completions', {
    model: TEXT_MODEL,
    messages: [
      { role: 'system', content: director(look) },
      { role: 'user', content: `Durée : ${Number(duration) || 6} secondes. Format : ${knownAspect(aspect) ? aspect : '16:9'}. Style : ${style || 'libre'}\nDemande : ${request.trim().slice(0, 2000)}` },
    ],
  });
  const prompt = data.choices[0].message.content.trim();
  const proposed = prompt.startsWith('SCENE_PROPOSEE');
  return { prompt: prompt.replace('SCENE_PROPOSEE', '').trim().slice(0, 3500),
    note: proposed ? 'Vous n’avez saisi qu’un style : la scène ci-dessous est une proposition. Pour la vôtre, écrivez qui, où et quelle action, puis relancez.' : undefined };
}

// rendu ajouté à chaque prompt vidéo ; « chaud » par défaut
const LOOKS = {
  chaud: "Lumière chaude de fin d'après-midi, reflets dorés, image claire et lumineuse, ombres détaillées, contraste marqué, couleurs riches et saturées, rendu cinéma naturel.",
  naturel: 'Image claire et nette, couleurs fidèles, contraste équilibré.',
  documentaire: 'Style documentaire réaliste, lumière naturelle, caméra stable, détails fins.',
  reportage: 'Style reportage de terrain, caméra à l’épaule, lumière du jour, rendu authentique.',
  noir: 'Style film noir, noir et blanc très contrasté, ombres profondes.',
  archive: 'Aspect film d’archive, grain visible, couleurs passées.',
  dessin: 'Dessin animé en couleurs vives, personnages originaux aux traits nets et expressifs, décors peints, animation fluide ; rien de photoréaliste.',
  aucun: '',
};

// scénarios (Grok texte) et voix de narration (Grok TTS)
function store(dir) {
  const folder = path.join(DATA, dir); fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, 'historique.json');
  const list = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
  const save = () => { comptes.settle(dir, list, save); fs.writeFileSync(file, JSON.stringify(list, null, 2)); };
  return { folder, list, save };
}
const scripts = store('scenarios');
const subStore = store('soustitres');
const voiceStore = store('voix');
const voices = voiceStore.list;
const VOICES = ['eve', 'ara', 'rex', 'sal', 'leo',
  'zagan', 'orion', 'atlas', 'perseus', 'helix', 'sirius', 'cosmo', 'carina', 'luna', 'iris', 'helios', 'zenith', 'kepler', 'castor', 'altair', 'lux', 'naksh', 'rigel', 'celeste', 'ursa', 'lumen', 'aurora', 'liora'];
const VOICE_RATE = 0.000015; // $ par caractère (15 $ par million)
const TYPES = { documentaire: 'un documentaire', film: 'un film', serie: 'un épisode de série', reportage: 'un reportage', scenario: 'une vidéo scénarisée', publicite: 'un spot publicitaire', dessin: 'un dessin animé', evenement: 'une vidéo d’événement (mariage, anniversaire, fête ou hommage)' };
const TYPE_RULES = {
  evenement: ' C’est la vidéo d’un événement : un fil chaleureux avec les moments forts et une conclusion émouvante. N’invente ni nom, ni date, ni lieu que la demande ne donne pas.',
  publicite: ' C’est un spot publicitaire : une accroche dès la première séquence, le produit ou le service clairement mis en valeur, et un appel à l’action à la fin. N’invente ni prix, ni promotion, ni qualité que la demande ne donne pas.',
  dessin: ' C’est un dessin animé : personnages originaux (jamais de personnages de films, de séries ou de jeux existants), décors dessinés ; "univers" précise le style graphique, identique partout.',
};
// pour un dessin animé, la consigne de rendu photoréaliste du réalisateur est remplacée
const director = look => look === 'dessin' ? DIRECTOR.replace('rendu photoréaliste', 'rendu de dessin animé, jamais photoréaliste') : DIRECTOR;

// scénario en deux temps : le plan d'abord (univers, narration), puis les prompts par lots de 6 séquences
// un modèle laisse parfois un vrai saut de ligne à l'intérieur d'un texte : JSON.parse le refuse
function parseJson(t) {
  t = t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1);
  return JSON.parse(t.replace(/"(?:[^"\\]|\\.)*"/g, m => m.replace(/[\u0000-\u001f]/g, c => c === '\n' ? '\\n' : ' ')));
}
async function askJson(system, user) {
  for (let attempt = 1; ; attempt++) {
    const data = await xai('/chat/completions', { model: TEXT_MODEL, reasoning_effort: 'low', response_format: { type: 'json_object' }, // réflexion courte : par défaut le modèle peut mettre plusieurs minutes
       messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }, 240000);
    try { return parseJson(data.choices[0].message.content); }
    catch {
      console.error('Texte illisible', data.choices?.[0]?.finish_reason, String(data.choices?.[0]?.message?.content).slice(0, 300));
      if (attempt === 2) throw fail('Réponse illisible du service de texte, réessayez.', 502);
    }
  }
}

// durée d'une séquence de scénario : 3 à 15 secondes, 10 par défaut
const validSeconds = v => Number.isInteger(v) && v >= 3 && v <= 15;
async function writeScript({ subject, type, scenes, durations, aspect = '16:9', look = 'documentaire' }) {
  subject = String(subject || '').trim().slice(0, 8000);
  const count = Number(scenes);
  if (!subject) throw fail('Indiquez le thème.');
  if (!Object.hasOwn(TYPES, type)) throw fail('Type inconnu.');
  if (!Number.isInteger(count) || count < 1 || count > 30) throw fail('Nombre de séquences : 1 à 30.');
  const seconds = durations === undefined ? Array(count).fill(10) : durations;
  if (!Array.isArray(seconds) || seconds.length !== count || !seconds.every(validSeconds)) throw fail('Chaque séquence dure de 3 à 15 secondes.');
  const total = seconds.reduce((a, b) => a + b, 0);
  const cut = seconds.every(d => d === seconds[0]) ? `exactement ${count} séquences de ${seconds[0]} secondes` : `exactement ${count} séquences, de durées différentes (${seconds.map((d, i) => `séquence ${i + 1} : ${d} s`).join(' ; ')})`;
  if (!knownAspect(aspect) || !Object.hasOwn(LOOKS, look)) throw fail('Format ou style inconnu.');
  if (!KEY) throw fail('Clé Grok absente : scénario impossible.');
  const out = await askJson(`Tu écris le plan de ${TYPES[type]} d’une durée totale de ${total} secondes, soit ${cut}, avec un début, un développement et une conclusion.${TYPE_RULES[type] || (look === 'dessin' ? TYPE_RULES.dessin : '')} Respecte toutes les précisions de la demande. "univers" décrit en détail ce qui doit rester identique d'une séquence à l'autre : chaque personnage (âge, visage, coiffure, vêtements), les lieux, l'époque, le style. Pour chaque séquence : un titre court, un résumé de l'image, et la narration en français (un seul narrateur ; environ 2 mots par seconde de la séquence, soit 22 mots au plus pour 10 secondes) et les dialogues. "son" décrit les bruits et l'ambiance sonore, sans musique : quand un bruit ou une ambiance se poursuit d'une séquence à la suivante (même lieu, même action), reprends exactement les mêmes mots et précise qu'il continue. Si la demande contient déjà un scénario ou un découpage, suis-le fidèlement : recopie mot pour mot ses narrations et ses répliques, avec le nom de qui parle, sans rien ajouter ni raccourcir. "dialogues" reste vide quand aucune réplique n'est prévue. N'invente ni fait, ni chiffre, ni citation sur des personnes ou des événements réels. Réponds uniquement en JSON : {"titre":"","univers":"","scenes":[{"titre":"","resume":"","narration":"","dialogues":"","son":""}]}`, subject);
  if (!Array.isArray(out.scenes) || !out.scenes.length) throw fail('Scénario vide, réessayez.', 502);
  const item = { id: Date.now().toString(36), day: today(), ...comptes.mark(), type, aspect, look, subject, title: String(out.titre || subject).slice(0, 120), univers: String(out.univers || '').slice(0, 4000),
    scenes: out.scenes.slice(0, count).map(x => ({ title: String(x?.titre || ''), summary: String(x?.resume || ''), narration: String(x?.narration || ''), dialogues: String(x?.dialogues || '').slice(0, 1000), sound: String(x?.son || '').slice(0, 500), prompt: '' })) };
  item.scenes.forEach((x, i) => { x.duration = seconds[i]; });
  scripts.list.unshift(item); scripts.save(); return item;
}

// réécrit un prompt en tenant compte des retouches faites à la main, de la consigne et des réglages de l'écran
async function rewritePrompt({ text, changes, kind, type, duration, durations, aspect }) {
  const sequence = kind === 'sequence';
  text = String(text || '').trim().slice(0, sequence ? 3000 : 8000); changes = String(changes || '').trim().slice(0, 1000);
  if (!text) throw fail('Écrivez d’abord votre texte.');
  const list = Array.isArray(durations) && durations.length <= 30 && durations.every(validSeconds) ? durations : [];
  const settings = sequence ? `Une séquence de ${validSeconds(duration) ? duration : 10} secondes.`
    : [Object.hasOwn(TYPES, type) && `Type : ${TYPES[type]}.`, list.length && `Durée totale : ${list.reduce((a, b) => a + b, 0)} secondes, en ${list.length} séquence(s) de ${list.join(', ')} secondes.`, knownAspect(aspect) && `Format : ${aspect}.`].filter(Boolean).join(' ');
  const out = await lyricText([
    { role: 'system', content: `Tu réécris un prompt de création vidéo${sequence ? ' pour une seule séquence' : ''}. Le texte fourni contient les dernières retouches faites à la main par son auteur : elles priment. Applique ensuite la demande de modification, s’il y en a une. Harmonise le tout : supprime les contradictions et les répétitions, et recale le minutage, la durée et le format sur les réglages indiqués. Garde la même langue, les mêmes rubriques et tout ce qui n’est pas à changer. N’invente ni nom, ni prix, ni slogan, ni date. ${sequence ? '300 mots au plus.' : '600 mots au plus.'} Réponds uniquement avec le nouveau prompt, sans introduction, sans guillemets ni markdown.` },
    { role: 'user', content: `Réglages : ${settings || 'libres'}\n\nTexte actuel :\n${text}\n\nModification demandée : ${changes || 'aucune, améliore et harmonise le texte'}` },
  ]);
  return { text: out.slice(0, sequence ? 3000 : 8000) };
}

const findScript = id => scripts.list.find(x => x.id === id && !x.deleted && comptes.mine(x)) || (() => { throw fail('Scénario inconnu.', 404); })();

async function detailScript({ id }) {
  const item = findScript(id);
  const todo = item.scenes.map((x, i) => [x, i]).filter(([x]) => !x.prompt).slice(0, 3);
  // une demande par séquence, trois en même temps : réponses courtes, et chaque réussite est gardée
  const results = await Promise.allSettled(todo.map(([x, i]) => writePrompt(item, x, i)));
  scripts.save();
  const failed = results.find(r => r.status === 'rejected');
  if (failed && results.every(r => r.status === 'rejected')) throw failed.reason;
  return item;
}

async function writePrompt(item, x, i) {
  const system = `${director(item.look)}

Ici tu écris 1 prompt, pour la séquence ${i + 1} sur ${item.scenes.length}, de ${x.duration || 10} secondes. Le prompt suit les rubriques ci-dessus (200 mots au plus) et se suffit à lui-même : redis l'apparence complète des personnages et des lieux présents, d'après l'univers, sans écrire « comme précédemment ». La narration est ajoutée au montage : aucune voix dans la vidéo et « Aucun dialogue », sauf si la demande prévoit des dialogues. Quand une image est jointe, elle est la première image de la vidéo : décris les personnes, les vêtements et le décor tels qu'ils y apparaissent (ils priment sur l'univers) et fais partir l'action de là. Jamais de musique dans la vidéo : une seule musique est ajoutée au montage pour tout le film. Dans la rubrique SON, un bruit qui se poursuit avec la séquence voisine est décrit avec les mêmes mots, audible dès la première seconde s'il vient de la précédente, et jusqu'à la dernière s'il continue ensuite. Réponds uniquement en JSON : {"prompts":[""]}`;
  const text = `Demande : ${item.subject}\n\nUnivers : ${item.univers}\n\nStyle : ${LOOKS[item.look] || 'libre'} Format : ${item.aspect}.\n\nSéquence à écrire :\n${i + 1}. ${x.title} — ${x.summary} (narration : ${x.narration})${x.dialogues ? ` Répliques, à recopier mot pour mot : ${x.dialogues}` : ''}${[['Bruits de la séquence précédente', item.scenes[i - 1]], ['Bruits de cette séquence', x], ['Bruits de la séquence suivante', item.scenes[i + 1]]].map(([label, s]) => s?.sound ? `\n${label} : ${s.sound}` : '').join('')}`;
  // l'image déjà choisie est montrée au rédacteur pour que le prompt lui corresponde
  const file = x.image && path.join(PHOTOS, ...x.image.split('/').slice(2));
  let pictures = null;
  if (file && fs.existsSync(file)) {
    const mime = file.endsWith('.png') ? 'png' : file.endsWith('.webp') ? 'webp' : 'jpeg';
    pictures = [{ type: 'text', text }, { type: 'image_url', image_url: { url: `data:image/${mime};base64,${fs.readFileSync(file, 'base64')}`, detail: 'high' } }];
  }
  let out;
  try { out = await askJson(system, pictures || text); }
  catch (e) {
    if (!pictures || e.status) throw e; // réponse illisible ou trop lente : l'image n'y est pour rien
    out = await askJson(system, text); // le service n'a pas lu l'image : prompt écrit sans elle, et signalé
    item.blind = true;
  }
  const prompt = String(out.prompts?.[0] || '').trim().slice(0, 3000);
  if (!prompt) throw fail('Prompts incomplets, réessayez.', 502);
  x.prompt = prompt;
}

// retouche d'une séquence : texte, image de départ choisie, vidéo créée
function updateScene({ id, index, prompt, narration, image, videoId, resolution, duration }) {
  const item = findScript(id), scene = item.scenes[Number(index)];
  if (!scene) throw fail('Séquence inconnue.', 404);
  if (typeof prompt === 'string') scene.prompt = prompt.trim().slice(0, 3000);
  if (typeof narration === 'string') scene.narration = narration.trim().slice(0, 500);
  if (image === '' || /^\/photos\/[a-z0-9]+\/(original|edition|naturel|modification|restauration|hd)\.(jpg|png|webp)$/.test(image || '')) scene.image = image;
  if (videoId && jobs.some(j => j.id === videoId && comptes.mine(j))) scene.videoId = videoId;
  if (Object.hasOwn(RATES, resolution || '')) item.resolution = resolution;
  if (validSeconds(duration)) scene.duration = duration;
  scripts.save(); return item;
}

// réglages de la voix : vitesse (paramètre du service) et balises de ton autour du texte
const SPEEDS = [0.7, 0.85, 1, 1.2];
const PITCHES = { normale: '', grave: 'lower-pitch', aigue: 'higher-pitch' };
const TONES = { normal: '', doux: 'soft', chuchote: 'whisper', fort: 'loud', appuye: 'emphasis' };
const LANGUAGES = ['fr', 'en', 'es-ES', 'pt-PT', 'auto'];

async function speak({ text, voice, speed = 1, pitch = 'normale', tone = 'normal', language = 'fr' }) {
  text = String(text || '').trim();
  if (!text) throw fail('Texte vide.');
  if (text.length > 15000) throw fail('15 000 caractères maximum.');
  speed = Number(speed);
  if (String(voice).startsWith('el:')) {
    if (!SPEEDS.includes(speed)) throw fail('Réglage de voix inconnu.');
    return speakClone({ text, id: voice.slice(3), speed });
  }
  if (!VOICES.includes(voice)) throw fail('Voix inconnue.');
  if (!SPEEDS.includes(speed) || !Object.hasOwn(PITCHES, pitch) || !Object.hasOwn(TONES, tone) || !LANGUAGES.includes(language)) throw fail('Réglage de voix inconnu.');
  if (!KEY) throw fail('Clé Grok absente : voix impossible.');
  const spoken = [PITCHES[pitch], TONES[tone]].filter(Boolean).reduce((t, tag) => `<${tag}>${t}</${tag}>`, text);
  const price = Math.round(spoken.length * VOICE_RATE * 10000) / 10000;
  comptes.budget(price);
  if (spentToday() + price > DAILY_CAP + 1e-9) throw capFail();
  const item = { id: Date.now().toString(36), day: today(), ...comptes.mark(), text, voice, cost: price };
  voices.unshift(item); voiceStore.save(); // réservé avant l'appel pour que le plafond tienne
  try {
    const r = await fetch(BASE + '/tts', { method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: spoken, voice_id: voice, language, speed }), signal: AbortSignal.timeout(180000) });
    if (!r.ok) { if (r.status < 500) item.cost = 0; throw new Error(`API xAI ${r.status} : ${(await r.text()).slice(0, 300)}`); }
    const bytes = Buffer.from(await r.arrayBuffer());
    item.file = `voix-${item.id}.mp3`;
    fs.writeFileSync(path.join(voiceStore.folder, item.file), bytes);
  } catch (e) { item.deleted = true; voiceStore.save(); throw fail(e.message, 502); }
  voiceStore.save(); return item;
}

// note vocale enregistrée ou importée : elle sert telle quelle de narration, sans coût
// seuls de vrais fichiers audio sont confiés à ffmpeg (reconnus à leurs premiers octets)
const isAudio = b => ['ID3', 'OggS', 'fLaC', '#!AMR'].some(m => b.subarray(0, m.length).toString('latin1') === m)
  || (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WAVE')
  || b.subarray(4, 8).toString() === 'ftyp' || b.readUInt32BE(0) === 0x1a45dfa3
  || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0);

// transforme un son reçu du navigateur en MP3 ; refuse tout ce qui n'est pas un vrai fichier audio
async function toMp3(audio, out, seconds) {
  if (!HAS_FFMPEG) throw fail('Outil audio (ffmpeg) absent du serveur.');
  const data = String(audio || '').match(/^data:[^,]*;base64,(.+)$/s);
  const bytes = data && Buffer.from(data[1], 'base64');
  if (!bytes || bytes.length < 12 || !isAudio(bytes)) throw fail('Fichier audio non reconnu (MP3, M4A, WAV, OGG, OPUS, WEBM).');
  const source = out + '.source';
  fs.writeFileSync(source, bytes);
  try { await ffmpeg(['-i', source, '-vn', '-t', String(seconds), '-ar', '44100', '-b:a', '128k', out]); }
  catch (e) { fs.rmSync(out, { force: true }); throw fail('Cet enregistrement n’a pas pu être lu.'); }
  finally { fs.rmSync(source, { force: true }); }
}

async function importVoice({ audio, name }) {
  const id = Date.now().toString(36), file = `voix-${id}.mp3`;
  await toMp3(audio, path.join(voiceStore.folder, file), 900);
  const item = { id, day: today(), ...comptes.mark(), text: clean(name, 80) || 'Note vocale', voice: 'personnelle', cost: 0, file };
  voices.unshift(item); voiceStore.save(); return item;
}

// voix clonées (ElevenLabs) : la vôtre, ou celle d'une personne qui a donné son accord
const ELEVEN_KEY = process.env.ELEVENLABS_API_KEY || '';
const ELEVEN_URL = process.env.ELEVENLABS_BASE_URL || 'https://api.elevenlabs.io';
const ELEVEN_MODEL = process.env.ELEVENLABS_MODEL || 'eleven_multilingual_v2';
const ELEVEN_RATE = 0.0002; // $ par caractère : abonnement de 6 $ pour 30 000 crédits

async function eleven(route, options = {}) {
  if (!ELEVEN_KEY) throw fail('Voix clonées non configurées (clé absente).');
  let r;
  try { r = await fetch(ELEVEN_URL + route, { ...options, headers: { 'xi-api-key': ELEVEN_KEY, ...options.headers }, signal: AbortSignal.timeout(180000) }); }
  catch (e) { throw fail(e.name === 'TimeoutError' ? 'Le service de voix a mis trop de temps à répondre.' : 'Service de voix injoignable, réessayez.', 502); }
  if (r.ok) return r;
  const body = await r.text(); console.error('ElevenLabs', r.status, body.slice(0, 500));
  let detail = '';
  try { const d = JSON.parse(body).detail; detail = String(d?.message || d?.status || (typeof d === 'string' ? d : '')).slice(0, 200); } catch {}
  const e = fail(`Voix clonées : demande refusée (code ${r.status})${detail ? ' : ' + detail : ''}`, 502);
  e.upstream = r.status; throw e;
}

const ownerOnly = what => { if (comptes.paying()) throw fail(`${what} : pas encore ouvert aux comptes clients.`, 403); };
async function listClones() {
  if (comptes.paying()) return { ready: false, reserved: true, voices: [] };
  if (!ELEVEN_KEY) return { ready: false, voices: [] };
  const data = await (await eleven('/v2/voices?page_size=100&category=cloned')).json();
  return { ready: true, voices: (data.voices || []).map(v => ({ id: v.voice_id, name: String(v.name || 'Sans nom') })) };
}
const findClone = async id => (await listClones()).voices.find(v => v.id === id) || (() => { throw fail('Voix clonée introuvable.', 404); })();

async function cloneVoice({ name, audio, consent }) {
  ownerOnly('Voix clonée');
  name = clean(name, 60);
  if (!name) throw fail('Donnez un nom à cette voix.');
  if (consent !== true) throw fail('Confirmez que cette voix est la vôtre, ou que vous avez l’accord de la personne.');
  if (!ELEVEN_KEY) throw fail('Voix clonées non configurées (clé absente).');
  const sample = path.join(voiceStore.folder, `echantillon-${Date.now().toString(36)}.mp3`);
  await toMp3(audio, sample, 180); // au-delà de 3 minutes, le clonage n'y gagne rien
  try {
    if ((await probe(sample)).duration < 30) throw fail('Échantillon trop court : parlez au moins 30 secondes, idéalement 1 à 2 minutes.');
    const form = new FormData();
    form.append('name', name);
    form.append('files', new Blob([fs.readFileSync(sample)], { type: 'audio/mpeg' }), 'echantillon.mp3');
    const out = await (await eleven('/v1/voices/add', { method: 'POST', body: form })).json();
    return { id: out.voice_id, name, verification: !!out.requires_verification };
  } finally { fs.rmSync(sample, { force: true }); } // l'échantillon n'est pas gardé sur notre serveur
}

async function deleteClone({ id }) {
  ownerOnly('Voix clonée');
  await findClone(id); // seulement une voix clonée de la liste
  await eleven('/v1/voices/' + encodeURIComponent(id), { method: 'DELETE' });
  return { ok: true };
}

async function speakClone({ text, id, speed }) {
  ownerOnly('Voix clonée');
  if (text.length > 10000) throw fail('10 000 caractères maximum avec une voix clonée.');
  const clone = await findClone(id);
  const price = Math.round(text.length * ELEVEN_RATE * 10000) / 10000;
  comptes.budget(price);
  if (spentToday() + price > DAILY_CAP + 1e-9) throw capFail();
  const item = { id: Date.now().toString(36), day: today(), ...comptes.mark(), text, voice: clone.name, cost: price };
  voices.unshift(item); voiceStore.save(); // réservé avant l'appel pour que le plafond tienne
  try {
    const r = await eleven(`/v1/text-to-speech/${encodeURIComponent(id)}?output_format=mp3_44100_128`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, model_id: ELEVEN_MODEL, ...(speed !== 1 && { voice_settings: { speed } }) }) });
    const bytes = Buffer.from(await r.arrayBuffer());
    item.file = `voix-${item.id}.mp3`;
    fs.writeFileSync(path.join(voiceStore.folder, item.file), bytes);
  } catch (e) { item.deleted = true; if (e.upstream >= 400 && e.upstream < 500) item.cost = 0; voiceStore.save(); throw e; }
  voiceStore.save(); return item;
}

// musique (Lyria, via la clé Gemini)
const MUSIC_MODEL = process.env.LYRIA_MODEL || 'lyria-3.5';
const MUSIC_PRICE = 0.08; // $ par chanson
// au-delà de 3 minutes (5 au maximum), il faut le modèle long
const MUSIC_LONG_MODEL = process.env.LYRIA_LONG_MODEL || 'lyria-4';
const MUSIC_LONG_PRICE = 0.10;
const isLong = duration => ['4', '5'].includes(String(duration));
const STUDIO_MODEL = process.env.ELEVENLABS_MUSIC_MODEL || 'music_v2_5';
const STUDIO_RATE = 0.15; // $ par minute de musique
const STUDIO_PROMPT_MAX = 4100; // limite du moteur
// moteur « Scène » (ACE Music) : prix fixe par chanson, travail asynchrone qu'on vient relever
const ACE_KEY = process.env.ACE_API_KEY || '';
const ACE_URL = process.env.ACE_BASE_URL || 'https://api.acemusic.ai';
const ACE_MODEL = process.env.ACE_MUSIC_MODEL || 'acemusic1.0';
const ACE_PRICE = 0.12;
const ACE_WAIT = Number(process.env.ACE_POLL_MS) || 5000;
const musicStore = store('musique');
const songs = musicStore.list;
for (const x of songs) if (x.status === 'en cours') x.status = 'interrompu';

const clean = (v, n = 80) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, n);

// Texte des chansons : le moteur le moins cher d'abord, Grok en secours.
const lyricEngines = () => [
  OPENAI_KEY && { url: OPENAI_URL + '/chat/completions', key: OPENAI_KEY, model: process.env.OPENAI_TEXT_MODEL || 'gpt-6-luna', reasoning_effort: 'low' },
  GEMINI_KEY && { url: GEMINI_URL + '/openai/chat/completions', key: GEMINI_KEY, model: process.env.GEMINI_TEXT_MODEL || 'gemini-2.5-flash-lite' },
].filter(Boolean);

async function lyricText(messages) {
  for (const { url, key, ...params } of lyricEngines()) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...params, messages }), signal: AbortSignal.timeout(60000) });
      const text = await r.text();
      if (!r.ok) throw new Error(`${r.status} ${text.slice(0, 200)}`);
      const out = JSON.parse(text).choices?.[0]?.message?.content?.trim();
      if (out) return out;
      throw new Error('réponse vide');
    } catch (e) { console.error('Texte de chanson', params.model, e.message); } // on passe au moteur suivant
  }
  if (!KEY) throw fail('L’écriture par l’IA n’est pas disponible. Écrivez votre texte.');
  const data = await xai('/chat/completions', { model: TEXT_MODEL, reasoning_effort: 'low', messages }, 180000);
  return data.choices[0].message.content.trim();
}

// interprètes : chacun a sa fiche (voix, âge, timbre, manière et moment d'intervention)
const STYLES = { rap: 'rappe (débit parlé et rythmé, sans mélodie chantée)', chantee: 'chante', parlee: 'parle (voix parlée en rythme, sans chanter)', mixte: 'alterne voix parlée et chant' };
const TIMBRES = ['naturelle', 'grave', 'aiguë', 'douce', 'puissante', 'rauque', 'claire', 'suave', 'soul'];
const ROLES = { tout: 'toute la chanson', couplets: 'les couplets', refrains: 'les refrains', pont: 'le pont', animation: 'les animations et relances, à la manière d’un atalaku' };
const CHOIRS = { mixte: 'chœur mixte', hommes: 'chœur d’hommes', femmes: 'chœur de femmes' };
const CHOIR_STYLES = ['gospel', 'traditionnel africain', 'chorale d’église', 'lyrique', 'harmonies pop', 'rumba (appel et réponse)'];
const choirName = (type, style, size) => `${size === 'petit' ? 'petit ' : ''}${CHOIRS[type] || CHOIRS.mixte}${size === 'petit' ? ' de 3 ou 4 choristes' : ''}${CHOIR_STYLES.includes(style) ? `, style ${style},` : ', qui chante à la manière du style de la chanson,'}`;

// langues de la chanson : 4 au plus, « français » par défaut (l'ancien champ unique reste accepté)
function languageList(list, single) {
  const all = [...new Set((Array.isArray(list) ? list : [single]).map(x => clean(x, 30)).filter(Boolean))].slice(0, 4);
  return all.length ? all : ['français'];
}
const joined = list => list.length > 1 ? `${list.slice(0, -1).join(', ')} et ${list.at(-1)}` : list[0];

function singers(list, languages = ['français']) {
  const cards = (Array.isArray(list) && list.length ? list : [{}]).slice(0, 4).map(x => ({
    sex: x?.sex === 'femme' ? 'Femme' : 'Homme', style: Object.hasOwn(STYLES, x?.style) ? x.style : 'chantee',
    age: Math.min(80, Math.max(18, Math.round(Number(x?.age)) || 25)),
    timbre: TIMBRES.includes(x?.timbre) ? x.timbre : 'naturelle', role: Object.hasOwn(ROLES, x?.role) ? x.role : 'tout',
    languages: (own => own.length ? own : languages)(languages.filter(l => Array.isArray(x?.languages) && x.languages.map(v => clean(v, 30)).includes(l))),
  }));
  return cards.map(c => {
    const same = cards.filter(x => x.sex === c.sex);
    return { ...c, name: same.length > 1 ? `${c.sex} ${same.indexOf(c) + 1}` : c.sex };
  });
}
const describe = (c, several) => `${c.name} : ${c.sex.toLowerCase()} d’environ ${c.age} ans, voix ${c.timbre}, ${STYLES[c.style]}, intervient sur ${ROLES[c.role]}${several ? `, uniquement en ${joined(c.languages)}` : ''}`;

const OCCASIONS = ['anniversaire', 'mariage', 'hommage', 'louange', 'publicité', 'générique de film'];
const LENGTHS = {
  1: '[Couplet 1], [Refrain] : texte court', 2: '[Couplet 1], [Refrain], [Couplet 2], [Refrain]',
  3: '[Couplet 1], [Refrain], [Couplet 2], [Refrain], [Pont], [Refrain]',
  4: '[Couplet 1], [Refrain], [Couplet 2], [Refrain], [Couplet 3], [Refrain], [Pont], [Refrain]',
  5: '[Intro], [Couplet 1], [Refrain], [Couplet 2], [Refrain], [Pont], [Solo instrumental], [Couplet 3], [Refrain], [Final]',
};

// un style seul, ou le mélange de deux styles avec son dosage
function styleName(genre, genre2, mix) {
  const a = clean(genre), b = clean(genre2);
  if (!b || b === a) return a || 'libre';
  if (!a) return b;
  if (mix === 'premier') return `${a} avec des touches de ${b}`;
  if (mix === 'second') return `${b} avec des touches de ${a}`;
  return `fusion à parts égales de ${a} et de ${b}`;
}

// longueur du texte visée selon la durée (en comptant les passages instrumentaux)
const SIZES = { 1: [8, 45], 2: [18, 110], 3: [28, 170], 4: [36, 230], 5: [44, 290] }; // [lignes, mots] : il reste de la place pour l’introduction, les solos et la fin

async function writeLyrics({ theme, genre, genre2, mix, language, languages, mood, vocal, singers: list, choir, choirType, choirStyle, choirSize, duration, occasion }) {
  theme = clean(theme, 1000);
  if (!theme) throw fail('Indiquez le thème de la chanson.');
  const spoken = languageList(languages, language), several = spoken.length > 1;
  const cast = singers(list, spoken), group = choirName(choirType, choirStyle, choirSize);
  if (vocal === 'instrumental') throw fail('Un morceau instrumental n’a pas de texte.');
  const names = [...cast.map(c => c.name), choir && 'Chœur', cast.length > 1 && 'Ensemble'].filter(Boolean);
  const who = vocal === 'choeur' ? `Le texte est interprété par un ${group}, sans soliste.`
    : `Interprètes. ${cast.map(c => describe(c, several)).join(' ; ')}.${choir ? ` Un ${group} intervient ${choir === 'partout' ? 'tout au long de la chanson' : 'sur les refrains'}.` : ''} `
      + `Respecte ces rôles et indique dans chaque balise qui intervient (${names.map(n => `« ${n} »`).join(', ')}), par exemple [Couplet 1 - ${cast[0].name}] ; ajoute « parlé » dans la balise quand le passage est parlé.`;
  const system = [`Tu es parolier. Écris un texte original en ${joined(spoken)}, style ${styleName(genre, genre2, mix)}, ambiance ${clean(mood) || 'libre'}.`,
    OCCASIONS.includes(occasion) && `Occasion : ${occasion}.`,
    `Structure, avec les balises : ${LENGTHS[duration] || LENGTHS[3]}.`,
    `La chanson dure ${SIZES[duration] ? duration : 3} minute(s) : écris environ ${(SIZES[duration] || SIZES[3])[0]} lignes, ${(SIZES[duration] || SIZES[3])[1]} mots au total, pas davantage, refrains répétés compris.`,
    who,
    several && `La chanson mélange ces langues : emploie-les toutes, chaque interprète uniquement dans les siennes, sans traduction, et précise la langue dans chaque balise, par exemple [Couplet 1 - ${vocal === 'choeur' ? 'Chœur' : cast[0].name}, ${vocal === 'choeur' ? spoken[0] : cast[0].languages[0]}].`,
    'N’imite et ne cite aucune chanson existante. Réponds avec le texte seul.'].filter(Boolean).join(' ');
  return { lyrics: await lyricText([{ role: 'system', content: system }, { role: 'user', content: theme }]) };
}

// arrangement écrit automatiquement : chaque instrument reçoit un rôle, un moment et un niveau (évite la cacophonie)
const ROLES_INSTRUMENTS = {
  rythme: ['batterie', 'percussions', 'boîte à rythmes'],
  tambours: ['djembé', 'tam-tam ngoma', 'lokole', 'tambour parleur', 'congas', 'bongos', 'timbales', 'tambour ka'],
  petites: ['maracas', 'shekere', 'cloche (ngongi)', 'ti-bwa', 'güiro', 'claves', 'cowbell'],
  basse: ['basse', 'contrebasse', 'basse 808'],
  fond: ['piano', 'piano électrique', 'synthétiseur', 'nappes électroniques', 'orgue', 'orgue gospel', 'orchestre à cordes', 'violoncelle', 'harpe'],
  solistes: ['saxophone', 'trompette', 'trombone', 'section de cuivres', 'clarinette', 'flûte', 'flûte de pan', 'harmonica', 'cornemuse', 'violon', 'guitare solo (sebene)', 'kora', 'balafon', 'likembé (sanza)', 'accordéon', 'bandonéon', 'sitar', 'oud', 'steel drum'],
};
const BPM = { lent: 75, 'modéré': 100, rapide: 125 };

const STYLE_GUIDE = { // description en anglais, la langue que le moteur musical suit le mieux ; [texte, BPM habituel]
  'rumba congolaise': ['classic Congolese rumba from Kinshasa and Brazzaville, not Cuban rumba and not salsa: interlocking clean electric guitars with fingerpicked arpeggios (rhythm, mi-solo and lead), round melodic electric bass, soft drum kit with rim clicks and steady hi-hat, congas, relaxed swaying groove; smooth tender crooning lead voices harmonising in thirds; no piano montuno, no salsa clave, no Latin brass', 100],
  'soukous': ['Congolese soukous: bright fast interlocking guitars, long sebene guitar solo, steady driving kick, high smooth voices', 128],
  'ndombolo': ['Congolese ndombolo: energetic sebene guitars, driving snare pattern, shouted atalaku hype calls', 132],
  'coupé-décalé': ['Ivorian coupé-décalé: punchy electronic percussion, looping guitar riffs, party hype chants', 128],
  'makossa': ['Cameroonian makossa: prominent fluid syncopated bass, steady kick, bright guitars and short brass stabs', 115],
  'bikutsi': ['Cameroonian bikutsi: fast 6/8 rhythm, muted balafon-like electric guitar, insistent percussion', 135],
  'mbalax': ['Senegalese mbalax: sabar and tama talking drums, syncopated guitars, expressive high voice', 120],
  'semba': ['Angolan semba: lively acoustic guitars, dikanza scraper, congas, joyful swing', 118],
  'highlife': ['Ghanaian highlife: bright rippling guitar lines, bell pattern, warm horns', 112],
  'kizomba': ['Angolan kizomba: slow sensual groove, soft kick with syncopated snare, warm deep bass, intimate close vocals', 92],
  'zouk': ['French Antillean zouk: tight danceable kick and snare groove, ti-bwa pattern, guitar skank, bright keyboards and horn stabs, Caribbean vocal phrasing', 120],
  'zouk love': ['slow romantic Antillean zouk love: soft steady groove, warm pads, round bass, breathy intimate vocals', 88],
  'kompas haïtien': ['Haitian kompas direct: steady mid-tempo groove with cowbell and cymbal pattern, smooth chorused lead guitar, rich keyboards and horns, relaxed Creole phrasing', 105],
  'biguine': ['Martinique biguine: swinging clarinet, banjo or guitar, light percussion, vintage dance-band feel', 110],
  'gnawa': ['Moroccan gnawa: guembri bass lute, qraqeb castanets, trance-like call and response', 95],
  'amapiano': ['South African amapiano: deep log drum bass, shakers, airy jazzy piano chords', 112],
  'rap': ['hip-hop rap: hard drums, deep bass, sparse loop; verses are rapped, dry close-miked rhythmic flow, no melodic singing and no sung harmonies in the verses', 92],
  'trap': ['trap: booming 808 bass, rapid hi-hat rolls, sparse dark melody; rapped flow, dry close voice', 140],
  'drill': ['drill: sliding 808 bass, syncopated hi-hats, cold minimal melody; tight aggressive rapped flow', 142],
  'slam': ['French slam poetry: spoken word over a minimal intimate backing, never sung', 80],
  'R&B': ['contemporary R&B: smooth laid-back groove, warm electric piano, round bass, intimate silky solo vocals', 90],
  'dancehall': ['Jamaican dancehall: punchy digital riddim, syncopated kick and snare, deep bass, rhythmic toasting delivery', 100],
  'reggae': ['roots reggae: one-drop drums, offbeat guitar skank, prominent warm bass, organ bubble, laid-back vocals', 78],
  'soca': ['Trinidadian soca: fast driving festive groove, bright synth brass, energetic party vocals', 160],
  'reggaeton': ['reggaeton: dembow rhythm, deep bass, urban Latin vocal flow', 95],
  'afrobeat': ['Nigerian afrobeat: long interlocking grooves, loose polyrhythmic drumming, horn section, rhythm guitars', 110],
  'afrobeats': ['modern West African afrobeats: bouncy syncopated drums, mellow bass, plucked melodies, relaxed melodic solo vocals', 103],
  'salsa': ['salsa: clave, piano montuno, congas, timbales, tumbao bass, brass', 180],
  'bachata': ['Dominican bachata: arpeggiated requinto guitar, bongos, güira, romantic lead voice', 130],
  'pop': ['modern pop: clear punchy production, catchy lead vocal, tight drums and bass', 110],
};
const ELECTRO = ['amapiano', 'afro house', 'électro', 'house', 'trap', 'drill', 'coupé-décalé', 'reggaeton', 'dancehall', 'disco', 'afrobeats'];
const CHURCH = ['gospel', 'gospel africain', 'louange et adoration', 'cantique'];
const TEMPO_FACTOR = { lent: 0.85, 'modéré': 1, rapide: 1.15 };

// caractère du style, manière de chanter et réalisme du son
function character({ genre, genre2, instruments, vocal, choir, choirStyle }) {
  const styles = [clean(genre), clean(genre2)].filter(Boolean), lines = [];
  for (const name of styles) if (STYLE_GUIDE[name]) lines.push(`Style ${name} : ${STYLE_GUIDE[name][0]}.`);
  const church = styles.some(name => CHURCH.includes(name)) || (choir && ['gospel', 'chorale d’église'].includes(choirStyle));
  if (vocal !== 'instrumental' && !church) lines.push('Chant dans la tradition vocale de ce style, sans manière gospel ni chorale d’église.');
  if (vocal === 'chanteurs' && !choir) lines.push('Aucun chœur : uniquement les voix décrites, proches et naturelles.');
  const synthetic = styles.some(name => ELECTRO.includes(name)) || /synthé|boîte à rythmes|808|électronique/.test(instruments || '');
  lines.push(synthetic ? 'Production soignée et chaleureuse, avec la dynamique d’un jeu humain.'
    : 'Son organique : de vrais musiciens qui jouent ensemble en studio, timbres naturels, nuances et léger swing humain, pas de sons synthétiques ou MIDI.');
  return lines.join(' ');
}

function arrangement({ instruments, tempo, genre, genre2, vocal }) {
  const chosen = clean(instruments, 600).split(',').map(x => x.trim()).filter(Boolean);
  const role = name => Object.keys(ROLES_INSTRUMENTS).find(r => ROLES_INSTRUMENTS[r].includes(name)) || 'accompagnement';
  const of = r => chosen.filter(name => role(name) === r), list = names => names.join(', ');
  const sung = vocal !== 'instrumental', solos = of('solistes');
  // tempo habituel du style (moyenne s'il y en a deux), ralenti ou accéléré selon le réglage
  const usual = [genre, genre2].map(name => STYLE_GUIDE[clean(name)]?.[1]).filter(Boolean);
  const bpm = usual.length ? Math.round(usual.reduce((a, b) => a + b, 0) / usual.length * (TEMPO_FACTOR[tempo] || 1)) : BPM[tempo] || 100;
  const lines = [`Arrangement clair et aéré, peu d’instruments à la fois, un seul tempo stable d’environ ${bpm} BPM.`];
  if (clean(genre2)) lines.push('Les deux styles partagent ce tempo et une seule rythmique.');
  lines.push('Rythme : chaque percussion garde la même place dans la mesure du début à la fin ; grosse caisse régulière selon le style.');
  if (of('rythme').length) lines.push(`Base rythmique (${list(of('rythme'))}) : nette, sans roulements permanents.`);
  if (of('tambours').length) lines.push(`Tambours (${list(of('tambours'))}) : en soutien, volume modéré, un motif simple qui répond à la base rythmique.`);
  if (of('petites').length) lines.push(`Petites percussions (${list(of('petites'))}) : très légères, calées sur un temps régulier.`);
  if (of('basse').length) lines.push(`Basse (${list(of('basse'))}) : ronde et discrète, calée sur la grosse caisse.`);
  if (of('accompagnement').length) lines.push(`Accompagnement (${list(of('accompagnement'))}) : motif régulier, volume moyen.`);
  if (of('fond').length) lines.push(`Arrière-plan (${list(of('fond'))}) : nappes et traînées douces, loin derrière.`);
  if (solos.length) {
    const at = i => solos[i % solos.length];
    lines.push(`Solos à tour de rôle, jamais deux en même temps : ${at(0)} dans l’introduction, ${at(1)} au milieu (pont ou interlude), ${at(2)} à la fin.`
      + (solos.length > 3 ? ` Courtes réponses après les refrains : ${list(solos.slice(3))}.` : '')
      + (sung ? ' Ils se taisent pendant le chant.' : ''));
  }
  lines.push('Progression : introduction avec peu d’instruments, couplets dépouillés, refrains avec plus d’instruments, fin qui s’allège.');
  lines.push(sung ? 'Mixage : la voix devant, toujours intelligible ; aucun instrument ne la couvre.' : 'Mixage : une seule mélodie au premier plan à la fois.');
  return lines.join(' ');
}

// mots français que le moteur lit comme ils s'écrivent : on les lui donne comme ils se disent (le texte affiché ne change pas)
const DICTION = [['femme(s?)', 'famme$1'], ['monsieur', 'meussieu'], ['messieurs', 'méssieu'], ['fils', 'fisse'], ['oignon(s?)', 'ognon$1'],
  ['automne(s?)', 'autonne$1'], ['solennel(le)?(s?)', 'solanel$1$2'], ['(\\p{L}*)emment', '$1amment']];
function diction(text) {
  return text.split(/(\[[^\]]*\])/).map((part, i) => i % 2 ? part : DICTION.reduce((out, [word, said]) => // les balises [entre crochets] restent intactes
    out.replace(new RegExp(`(?<!\\p{L})${word}(?!\\p{L})`, 'giu'), (found, ...groups) => {
      const spelt = said.replace(/\$(\d)/g, (_, n) => groups[n - 1] || '');
      return found[0] === found[0].toUpperCase() ? spelt[0].toUpperCase() + spelt.slice(1) : spelt;
    }), part)).join('');
}

// balises de structure au format anglais du moteur : moins de risque qu'il les chante
const TAGS = { couplet: 'Verse', refrain: 'Chorus', pont: 'Bridge', introduction: 'Intro', fin: 'Outro', femme: 'female voice', homme: 'male voice',
  'chœur': 'choir', choeur: 'choir', ensemble: 'all voices', 'parlé': 'spoken', 'parlée': 'spoken', 'chanté': 'sung', 'chantée': 'sung', et: 'and', 'français': 'French', anglais: 'English' };
const englishTags = text => text.replace(/\[[^\]]*\]/g, tag => tag.replace(/\p{L}+/gu, word => TAGS[word.toLowerCase()] || word));

function musicPrompt({ theme, lyrics, genre, genre2, mix, mood, tempo, instruments, vocal, singers: list, choir, choirType, choirStyle, choirSize, accent, language, languages, duration, occasion }, compact = false) {
  const parts = [`Musique originale, genre ${styleName(genre, genre2, mix)}, ambiance ${clean(mood) || 'libre'}, tempo ${clean(tempo) || 'modéré'}.`];
  if (LENGTHS[duration]) {
    const end = duration * 60 - (Number(duration) > 1 ? 20 : 12);
    parts.push(`Durée : ${duration} minute${duration > 1 ? 's' : ''} ; termine vers ${duration}:00, jamais net ni au milieu d’une phrase.`,
      vocal === 'instrumental' ? `Conclusion à partir de ${clock(end)} : les instruments s’éteignent en fondu.`
        : `Le chant se termine vers ${clock(end)}, dernière phrase entière ; ensuite les instruments seuls concluent en fondu.`);
  }
  if (OCCASIONS.includes(occasion)) parts.push(`Occasion : ${occasion}.`);
  if (clean(instruments, 600)) parts.push(`Instruments : ${clean(instruments, 600)}.`);
  // avec des paroles, le thème est déjà dedans : répété ici, le moteur risque de le chanter
  if (clean(theme, 500) && (vocal === 'instrumental' || !String(lyrics || '').trim())) parts.push(`Thème : ${clean(theme, 500)}.`);
  parts.push(character({ genre, genre2, instruments, vocal, choir, choirStyle }));
  if (!compact) parts.push(arrangement({ instruments, tempo, genre, genre2, vocal })); // omis quand la place manque
  if (vocal === 'instrumental') parts.push('Instrumental uniquement, aucune voix, aucune parole.');
  else {
    const group = choirName(choirType, choirStyle, choirSize);
    const spoken = languageList(languages, language), several = spoken.length > 1;
    if (vocal === 'choeur') parts.push(`Voix : ${group} seul, sans soliste.`);
    else {
      parts.push(`Interprètes. ${singers(list, spoken).map(c => describe(c, several)).join(' ; ')}.`);
      if (choir) parts.push(`Avec un ${group} ${choir === 'partout' ? 'tout au long de la chanson' : 'sur les refrains'}.`);
    }
    parts.push(`${several ? `Chanson multilingue, langues : ${joined(spoken)}` : `Langue : ${spoken[0]}`}${clean(accent, 40) ? `, accent ${clean(accent, 40)}` : ''}.`);
    const written = String(lyrics || '').trim().slice(0, 4000), french = spoken.includes('français');
    const text = englishTags(french ? diction(written) : written);
    if (french) parts.push('Français chanté avec une diction claire et une prononciation standard.');
    if (text) parts.push('Interprète exactement le texte ci-dessous, sans en ajouter. Les indications entre crochets donnent la structure, qui chante et en quelle langue : ne les prononce pas.\nLyrics:\n' + text
      + (/\[\s*outro/i.test(text) ? '' : '\n[Outro - instrumental, fade out]'));
  }
  return parts.join(' ');
}

const clock = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
// fin garantie : les dernières secondes du fichier baissent en fondu, même si le moteur a terminé net
const FADE_SECONDS = 6;
async function fadeOut(file) {
  if (!HAS_FFMPEG) return;
  const { duration } = await probe(file);
  if (duration < 20) return;
  const faded = file.replace(/(\.\w+)$/, '-fondu$1');
  try {
    await ffmpeg(['-i', file, '-af', `afade=t=out:st=${(duration - FADE_SECONDS).toFixed(2)}:d=${FADE_SECONDS}`, ...(file.endsWith('.mp3') ? ['-b:a', '192k'] : []), faded]);
    fs.renameSync(faded, file);
  } catch (e) { console.error('Fondu de fin', e.message); fs.rmSync(faded, { force: true }); } // on garde alors la chanson telle quelle
}

// consigne pour le moteur « Studio » : raccourcie si nécessaire, sans jamais couper les paroles
function studioPrompt(body) {
  const full = musicPrompt(body);
  const out = full.length <= STUDIO_PROMPT_MAX ? full : musicPrompt(body, true);
  if (out.length > STUDIO_PROMPT_MAX) throw fail('Texte trop long pour le moteur « Studio » : raccourcissez les paroles.');
  return out;
}

async function studioSong(item) {
  const r = await fetch(ELEVEN_URL + '/v1/music?output_format=mp3_44100_128', { method: 'POST',
    headers: { 'xi-api-key': ELEVEN_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model_id: STUDIO_MODEL, prompt: item.prompt, music_length_ms: item.length, ...(item.instrumental && { force_instrumental: true }) }),
    signal: AbortSignal.timeout(600000) });
  if (!r.ok) {
    const text = await r.text();
    if (r.status < 500) item.cost = 0;
    if (r.status === 401 || r.status === 402 || r.status === 403) { console.error('Musique Studio', r.status, text.slice(0, 500)); throw new Error(`Moteur Studio : accès refusé (code ${r.status}). Vérifiez l’abonnement et l’autorisation « musique » de la clé.`); }
    throw providerError('Moteur Studio', r.status, text);
  }
  return { data: Buffer.from(await r.arrayBuffer()), ext: 'mp3' };
}

// consigne « Scène » : un descriptif en anglais (2 000 caractères au plus), les paroles à part
const EN = {
  joyeuse: 'joyful', 'émouvante': 'moving', 'épique': 'epic', calme: 'calm', 'mystérieuse': 'mysterious', solennelle: 'solemn', romantique: 'romantic', dansante: 'danceable',
  lent: 'slow', 'modéré': 'mid', rapide: 'fast',
  naturelle: 'natural', grave: 'deep', 'aiguë': 'high-pitched', douce: 'soft', puissante: 'powerful', rauque: 'husky', claire: 'clear', suave: 'velvety', soul: 'soulful',
  rap: 'rapping (rhythmic spoken flow, no sung melody)', chantee: 'singing', parlee: 'speaking in rhythm, not singing', mixte: 'alternating speech and singing',
  tout: 'the whole song', couplets: 'the verses', refrains: 'the choruses', pont: 'the bridge', animation: 'atalaku-style shout-outs and hype calls',
  'français': 'French', anglais: 'English', espagnol: 'Spanish', italien: 'Italian', portugais: 'Portuguese', allemand: 'German', arabe: 'Arabic', 'créole haïtien': 'Haitian Creole', 'créole antillais': 'Antillean Creole',
  lingala: 'Lingala', 'lari (Congo-Brazzaville)': 'Lari (Congo-Brazzaville)', 'kituba (munukutuba)': 'Kituba', tshiluba: 'Tshiluba', swahili: 'Swahili', wolof: 'Wolof', bambara: 'Bambara',
  congolais: 'Congolese', ivoirien: 'Ivorian', camerounais: 'Cameroonian', 'sénégalais': 'Senegalese', 'nigérian': 'Nigerian', 'ghanéen': 'Ghanaian', 'sud-africain': 'South African', 'maghrébin': 'North African', 'africain francophone': 'Francophone African',
  antillais: 'French Antillean', 'haïtien': 'Haitian', 'jamaïcain': 'Jamaican', 'américain': 'American', canadien: 'Canadian', 'québécois': 'Quebec', latino: 'Latino', 'brésilien': 'Brazilian', parisien: 'Parisian', marseillais: 'Marseille', belge: 'Belgian', suisse: 'Swiss', britannique: 'British', anglophone: 'English-speaker',
  'guitare acoustique': 'acoustic guitar', 'guitare électrique': 'electric guitar', basse: 'bass guitar', batterie: 'drum kit', piano: 'piano', 'synthétiseur': 'synthesizer', percussions: 'percussion', saxophone: 'saxophone', trompette: 'trumpet', violon: 'violin', 'flûte': 'flute', 'orchestre à cordes': 'string orchestra',
  'guitare solo (sebene)': 'sebene lead guitar', 'likembé (sanza)': 'likembe thumb piano', balafon: 'balafon', kora: 'kora', 'djembé': 'djembe', 'tam-tam ngoma': 'ngoma drum', lokole: 'lokole slit drum', 'tambour parleur': 'talking drum', ngoni: 'ngoni', shekere: 'shekere', maracas: 'maracas', 'cloche (ngongi)': 'ngongi iron bell',
  congas: 'congas', bongos: 'bongos', timbales: 'timbales', 'tambour ka': 'gwo ka drum', 'ti-bwa': 'ti-bwa sticks', 'güiro': 'guiro', claves: 'claves', cowbell: 'cowbell', 'accordéon': 'accordion', 'tres cubain': 'Cuban tres', 'steel drum': 'steel drum', 'bandonéon': 'bandoneon',
  trombone: 'trombone', 'section de cuivres': 'horn section', clarinette: 'clarinet', harmonica: 'harmonica', 'flûte de pan': 'pan flute', cornemuse: 'bagpipes', violoncelle: 'cello', contrebasse: 'double bass', harpe: 'harp', banjo: 'banjo', mandoline: 'mandolin', 'ukulélé': 'ukulele', oud: 'oud', sitar: 'sitar',
  orgue: 'organ', 'orgue gospel': 'gospel organ', 'piano électrique': 'electric piano', 'boîte à rythmes': 'drum machine', 'basse 808': '808 bass', 'nappes électroniques': 'electronic pads',
};
const en = word => Object.hasOwn(EN, word) ? EN[word] : word;

function sceneCaption({ genre, genre2, mix, mood, tempo, instruments, vocal, singers: list, choir, choirType, choirStyle, accent, language, languages }) {
  const styles = [...new Set([clean(genre), clean(genre2)].filter(Boolean))];
  const usual = styles.map(name => STYLE_GUIDE[name]?.[1]).filter(Boolean);
  const bpm = usual.length ? Math.round(usual.reduce((a, b) => a + b, 0) / usual.length * (TEMPO_FACTOR[tempo] || 1)) : BPM[tempo] || 100;
  const parts = [];
  if (styles.length > 1) parts.push(mix === 'premier' ? `Mostly ${styles[0]} with touches of ${styles[1]}.` : mix === 'second' ? `Mostly ${styles[1]} with touches of ${styles[0]}.` : `Equal fusion of ${styles[0]} and ${styles[1]}.`);
  for (const name of styles) parts.push(STYLE_GUIDE[name] ? `${STYLE_GUIDE[name][0]}.` : `Genre: ${name}.`);
  parts.push(`${en(clean(mood)) || 'expressive'} mood, ${en(clean(tempo)) || 'mid'} tempo, steady ${bpm} BPM.`);
  const chosen = clean(instruments, 600).split(',').map(x => x.trim()).filter(Boolean).map(en);
  if (chosen.length) parts.push(`Instruments: ${chosen.join(', ')}; each one has its own moment, uncluttered mix.`);
  if (vocal === 'instrumental') parts.push('Instrumental only, no vocals.');
  else {
    const spoken = languageList(languages, language), several = spoken.length > 1;
    const group = `${choirType === 'hommes' ? 'male' : choirType === 'femmes' ? 'female' : 'mixed'} backing choir`;
    if (vocal === 'choeur') parts.push(`Sung by a ${group}, no soloist.`);
    else {
      parts.push(singers(list, spoken).map(c => `${c.sex === 'Femme' ? 'Female' : 'Male'} singer, about ${c.age}, ${en(c.timbre)} voice, ${en(c.style)} on ${en(c.role)}${several ? `, only in ${c.languages.map(en).join(' and ')}` : ''}.`).join(' '));
      parts.push(choir ? `A small ${group} ${choir === 'partout' ? 'throughout' : 'on the choruses'}.` : 'No choir.');
    }
    const church = styles.some(name => CHURCH.includes(name)) || (choir && ['gospel', 'chorale d’église'].includes(choirStyle));
    if (!church) parts.push('Vocals in the tradition of this style, no gospel or church-choir delivery.');
    parts.push(`Lyrics in ${spoken.map(en).join(' and ')}${clean(accent, 40) ? `, ${en(clean(accent, 40))} accent` : ''}, clear diction.`);
  }
  if (!styles.some(name => ELECTRO.includes(name))) parts.push('Real live musicians, natural acoustic timbres, human swing.');
  parts.push('The song ends with a gentle instrumental fade-out.');
  return parts.join(' ').slice(0, 2000);
}

function sceneRequest(body) {
  const sung = body.vocal !== 'instrumental';
  const written = sung ? String(body.lyrics || '').trim() : '';
  const french = languageList(body.languages, body.language).includes('français');
  const lyrics = written && englishTags(french ? diction(written) : written) + (/\[\s*outro/i.test(written) ? '' : '\n[Outro - instrumental, fade out]');
  if (lyrics.length > 5000) throw fail('Texte trop long pour le moteur « Scène » : raccourcissez les paroles.');
  return { caption: sceneCaption(body), lyrics };
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function aceError(item, status, text) {
  console.error('Musique Scène', status, text.slice(0, 500));
  if (status === 401 || status === 403) return new Error(`Moteur Scène : clé refusée (code ${status}). Vérifiez la clé ACE Music et son activation.`);
  if (status === 402) return new Error('Moteur Scène : crédit insuffisant. Rechargez votre compte API ACE Music.');
  return providerError('Moteur Scène', status, text);
}

async function sceneSong(item) {
  const headers = { Authorization: `Bearer ${ACE_KEY}` };
  const end = Date.now() + 20 * 60e3;
  const params = { model: ACE_MODEL, caption: item.caption, duration_sec: item.seconds, formats: ['mp3'], ...(item.lyrics ? { lyrics: item.lyrics } : { instrumental: true }) };
  // envoi : la même clé d'unicité évite d'être débité deux fois si l'on doit recommencer
  let task;
  for (let tries = 1; !task; tries++) {
    const r = await fetch(ACE_URL + '/v1/tasks', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': `fidelia-${item.id}` },
      body: JSON.stringify({ capability: 'song_generate', params }), signal: AbortSignal.timeout(60000) }).catch(e => ({ ok: false, status: 0, text: async () => e.message, headers: new Headers() }));
    if (r.ok) { task = JSON.parse(await r.text()).task_id; break; }
    const text = await r.text(), busy = r.status === 429 || r.status === 409; // file d'attente du compte : on patiente
    if (Date.now() < end && (busy || ((r.status === 0 || r.status >= 500) && tries < 4))) { await pause(Number(r.headers.get('retry-after')) * 1000 || ACE_WAIT); continue; }
    if (r.status && r.status < 500) item.cost = 0;
    throw aceError(item, r.status, text);
  }
  if (!task) throw new Error('Moteur Scène : demande non enregistrée.');
  item.task = task; musicStore.save();
  while (Date.now() < end) {
    await pause(ACE_WAIT);
    const r = await fetch(`${ACE_URL}/v1/tasks/${encodeURIComponent(task)}`, { headers, signal: AbortSignal.timeout(60000) }).catch(() => null);
    if (!r || r.status === 429 || r.status >= 500) continue; // coupure passagère : la tâche continue chez eux
    const text = await r.text();
    if (!r.ok) throw aceError(item, r.status, text);
    const out = JSON.parse(text);
    if (out.status === 'failed') {
      item.cost = 0; // les tâches échouées ne sont pas facturées
      console.error('Musique Scène', JSON.stringify(out.error));
      throw new Error(`Moteur Scène : la génération a échoué${out.error?.retryable ? ', réessayez' : ' (demande peut-être refusée)'}.`);
    }
    if (out.status !== 'succeeded') continue;
    const url = out.result?.songs?.[0]?.audio_url;
    if (!url) throw new Error('Moteur Scène : aucun son reçu.');
    const audio = await fetch(url, { signal: AbortSignal.timeout(180000) });
    if (!audio.ok) throw new Error(`Moteur Scène : téléchargement impossible (code ${audio.status}).`);
    return { data: Buffer.from(await audio.arrayBuffer()), ext: 'mp3' };
  }
  throw new Error('Moteur Scène : trop long, abandon après 20 minutes.');
}

async function lyriaSong(item) {
    const r = await fetch(GEMINI_URL + '/interactions', { method: 'POST',
      headers: { 'x-goog-api-key': GEMINI_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: item.long ? MUSIC_LONG_MODEL : MUSIC_MODEL, input: item.prompt }), signal: AbortSignal.timeout(300000) });
    const text = await r.text();
    if (!r.ok) { if (r.status < 500) item.cost = 0; throw providerError('Musique', r.status, text); }
    const out = JSON.parse(text);
    const audio = out.output_audio || (out.steps || []).flatMap(x => x.content || []).filter(c => c.type === 'audio').pop();
    if (!audio?.data) throw new Error('Lyria n’a renvoyé aucun son (demande peut-être refusée).');
    return { data: Buffer.from(audio.data, 'base64'), ext: audio.mime_type === 'audio/wav' ? 'wav' : 'mp3' };
}

async function makeSong(item) {
  try {
    const audio = await ({ studio: studioSong, scene: sceneSong }[item.engine] || lyriaSong)(item);
    if (!item.deleted) {
      item.file = `chanson-${item.id}.${audio.ext}`;
      const file = path.join(musicStore.folder, item.file);
      fs.writeFileSync(file, audio.data);
      await fadeOut(file);
      if (item.deleted) fs.rmSync(file, { force: true }); // supprimée pendant le fondu
    }
    item.status = 'prête';
  } catch (e) { item.status = 'échec'; item.error = e.message; }
  musicStore.save();
}

async function newSong(body) {
  const studio = body.quality === 'studio', scene = body.quality === 'scene';
  if (scene && !ACE_KEY) throw fail('Le moteur « Scène » n’est pas configuré : ajoutez la clé ACE Music (ACE_API_KEY) dans Render.');
  if (!scene && !(studio ? ELEVEN_KEY : GEMINI_KEY)) throw fail('La musique n’est pas configurée sur le serveur.');
  const sung = body.vocal !== 'instrumental';
  let lyrics = sung ? String(body.lyrics || '').trim() : '';
  if (sung && !lyrics && body.source === 'moi') throw fail('Écrivez votre texte, ou choisissez « L’IA écrit le texte ».');
  if (!clean(body.theme) && !lyrics) throw fail('Indiquez un thème ou un texte.');
  const count = body.versions === '1' ? 1 : 2;
  const long = isLong(body.duration) || body.quality === 'superieure', minutes = LENGTHS[body.duration] ? Number(body.duration) : 3;
  const price = scene ? ACE_PRICE : studio ? Math.round(minutes * STUDIO_RATE * 100) / 100 : long ? MUSIC_LONG_PRICE : MUSIC_PRICE;
  const capCheck = () => { comptes.budget(count * price); if (spentToday() + count * price > DAILY_CAP + 1e-9) throw capFail(); };
  if (studio) ownerOnly('Le moteur « Studio »');
  capCheck();
  if (sung && !lyrics) lyrics = (await writeLyrics(body)).lyrics; // texte non préparé : l'IA l'écrit, commun aux deux versions
  capCheck();
  const request = scene && sceneRequest({ ...body, lyrics });
  // « prompt » est ce que la fiche de la chanson affiche : descriptif puis paroles
  const prompt = scene ? [request.caption, request.lyrics && `Lyrics:\n${request.lyrics}`].filter(Boolean).join('\n') : studio ? studioPrompt({ ...body, lyrics }) : musicPrompt({ ...body, lyrics });
  const engine = scene ? { engine: 'scene', seconds: minutes * 60, ...request } : studio ? { engine: 'studio', length: minutes * 60000, instrumental: !sung } : {};
  const base = Date.now().toString(36);
  for (let i = 1; i <= count; i++) {
    const item = { id: base + i, day: today(), ...comptes.mark(), title: `${clean(body.theme, 50) || 'Chanson'} (version ${i})`, prompt, long, ...engine, cost: price, status: 'en cours' };
    songs.unshift(item); makeSong(item);
  }
  musicStore.save(); return { ok: true, lyrics };
}

// montage (ffmpeg) : plans normalisés un par un, puis assemblés et mixés
const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const HAS_FFMPEG = !spawnSync(FFMPEG, ['-version']).error;
const filmStore = store('montages');
const films = filmStore.list;
for (const x of films) if (x.status === 'en cours') x.status = 'interrompu';
for (const d of fs.readdirSync(filmStore.folder)) if (d.startsWith('tmp-')) fs.rmSync(path.join(filmStore.folder, d), { recursive: true, force: true }); // restes d'un redémarrage

// onTime reçoit la durée déjà traitée (secondes), pour la jauge d'avancement
const ffmpeg = (args, onTime) => new Promise((resolve, reject) => {
  const child = execFile(FFMPEG, ['-hide_banner', '-nostdin', '-y', ...args],
    { maxBuffer: 20e6, timeout: 20 * 60e3 }, (err, out, log) => err ? reject(new Error('Montage impossible : ' + String(log).trim().split('\n').slice(-2).join(' '))) : resolve(log));
  if (onTime) child.stderr.on('data', data => {
    const m = [...String(data).matchAll(/time=(\d+):(\d+):([\d.]+)/g)].pop();
    if (m) onTime(m[1] * 3600 + m[2] * 60 + Number(m[3]));
  });
});
// « ffmpeg -i » sans sortie échoue toujours, mais décrit le fichier
const probe = file => new Promise(resolve => execFile(FFMPEG, ['-hide_banner', '-i', file], (err, out, log) => {
  const d = String(log).match(/Duration: (\d+):(\d+):([\d.]+)/);
  resolve({ audio: /Audio:/.test(log), duration: d ? d[1] * 3600 + d[2] * 60 + Number(d[3]) : 0 });
}));

// clip musical : chaque photo chante ses passages (Kling Avatar chez fal), la chanson d'origine reste la seule bande-son
const FAL_KEY = process.env.FAL_KEY || '';
const FAL_URL = process.env.FAL_BASE_URL || 'https://queue.fal.run';
const CLIP_MODEL = 'fal-ai/kling-video/ai-avatar/v2/standard';
const CLIP_RATE = 0.0562; // $ par seconde de chant générée
const CLIP_WAIT = Number(process.env.FAL_POLL_MS) || 8000;
const CLIP_SIZES = { '16:9': [1280, 720], '9:16': [720, 1280], '1:1': [720, 720] };

// repères « à partir de telle seconde, qui chante » → séquences couvrant toute la chanson
function clipParts(marks, total, known) {
  const points = (Array.isArray(marks) ? marks : []).slice(0, 200)
    .map(m => ({ at: Math.round(Number(m?.at) * 10) / 10, who: m?.who, photo: m?.photo || null }))
    .filter(m => m.at >= 0 && m.at < total && (m.who === 'tous' || m.who === 'instrumental' || known.includes(m.who)))
    .sort((a, b) => a.at - b.at);
  if (!points.length || points[0].at > 0) points.unshift({ at: 0, who: 'instrumental', photo: null });
  const parts = [];
  for (const [i, p] of points.entries()) {
    const to = points[i + 1]?.at ?? total, last = parts.at(-1);
    if (to <= p.at) continue;
    if (last && ((last.who === p.who && last.photo === p.photo) || to - p.at < 2)) last.to = to; // trop court pour le moteur : on prolonge la précédente
    else if (last && last.to - last.from < 2) Object.assign(last, { who: p.who, photo: p.photo, to });
    else parts.push({ from: p.at, to, who: p.who, photo: p.photo });
  }
  // séquences chantées de 30 s au plus
  return parts.flatMap(p => {
    const n = p.who === 'instrumental' ? 1 : Math.ceil((p.to - p.from) / 30);
    const step = (p.to - p.from) / n;
    return Array.from({ length: n }, (_, i) => ({ ...p, from: p.from + i * step, to: i === n - 1 ? p.to : p.from + (i + 1) * step }));
  });
}

// plusieurs images dans un même écran : côte à côte (ou l'une sous l'autre en vertical), en carré à quatre
function mosaic(n, w, h, tall, rate = ',fps=25') {
  const [cols, rows] = n === 4 ? [2, 2] : tall ? [1, n] : [n, 1];
  const tw = Math.floor(w / cols / 2) * 2, th = Math.floor(h / rows / 2) * 2;
  const tiles = Array.from({ length: n }, (_, i) => `[${i}:v]scale=${tw}:${th}:force_original_aspect_ratio=increase,crop=${tw}:${th}:(iw-ow)/2:(ih-oh)/4,setsar=1${rate}[t${i}]`);
  const layout = Array.from({ length: n }, (_, i) => `${(i % cols) * tw}_${Math.floor(i / cols) * th}`).join('|');
  return `${tiles.join(';')};${tiles.map((_, i) => `[t${i}]`).join('')}xstack=inputs=${n}:layout=${layout},pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`;
}
// une seule image ou vidéo : entière, sur un fond flouté tiré d'elle-même
const framed = (w, h, rate = ',fps=25') => `[0:v]split[x][y];[x]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},boxblur=20:2[bg];[y]scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1${rate}`;

// plans déjà réussis : gardés 7 jours, pour ne pas les repayer après un échec ou un changement de photo
const clipCache = () => { const dir = path.join(filmStore.folder, 'plans'); fs.mkdirSync(dir, { recursive: true }); return dir; };
function purgeClipCache() {
  for (const f of fs.readdirSync(clipCache())) {
    const file = path.join(clipCache(), f);
    if (Date.now() - fs.statSync(file).mtimeMs > 7 * 86400e3) fs.rmSync(file, { force: true });
  }
}
const shotKey = (photo, audio) => path.join(clipCache(), crypto.createHash('sha256').update(fs.readFileSync(photo)).update(fs.readFileSync(audio)).digest('hex') + '.mp4');

const dataUri = (file, type) => `data:${type};base64,${fs.readFileSync(file).toString('base64')}`;
async function falVideo(photo, audio, out, film, seconds) {
  const headers = { Authorization: `Key ${FAL_KEY}` };
  const refused = (status, text) => {
    console.error('Clip', status, text.slice(0, 500));
    if (status === 401 || status === 403) return new Error(`Moteur vidéo : accès refusé (code ${status}). Vérifiez la clé FAL_KEY et le crédit du compte.`);
    if (/content|policy|safety|nsfw|moderat/i.test(text)) return new Error('Moteur vidéo : photo ou son refusé par la modération.');
    return providerError('Moteur vidéo', status, text);
  };
  const r = await fetch(`${FAL_URL}/${CLIP_MODEL}`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ image_url: dataUri(photo, 'image/jpeg'), audio_url: dataUri(audio, 'audio/mpeg'), enable_safety_checker: true }), signal: AbortSignal.timeout(180000) });
  const sent = await r.text();
  if (!r.ok) throw refused(r.status, sent);
  const job = JSON.parse(sent);
  // la clé n'est envoyée qu'à l'adresse du moteur
  for (const url of [job.status_url, job.response_url]) if (new URL(url).origin !== new URL(FAL_URL).origin) throw new Error('Moteur vidéo : réponse inattendue.');
  film.cost += seconds * CLIP_RATE; filmStore.save(); // accepté : facturé
  const giveBack = () => { film.cost -= seconds * CLIP_RATE; }; // un travail échoué n'est pas compté
  const end = Date.now() + 40 * 60e3;
  while (Date.now() < end) {
    await pause(CLIP_WAIT);
    const s = await fetch(job.status_url, { headers, signal: AbortSignal.timeout(60000) }).catch(() => null);
    if (!s || s.status === 429 || s.status >= 500) continue;
    const text = await s.text();
    if (!s.ok) throw refused(s.status, text);
    const state = JSON.parse(text);
    if (state.status !== 'COMPLETED') continue;
    if (state.error) { giveBack(); throw refused(422, String(state.error)); }
    const res = await fetch(job.response_url, { headers, signal: AbortSignal.timeout(60000) });
    const body = await res.text();
    if (!res.ok) { giveBack(); throw refused(res.status, body); }
    const url = JSON.parse(body).video?.url;
    if (!url) throw new Error('Moteur vidéo : aucune vidéo reçue.');
    const video = await fetch(url, { signal: AbortSignal.timeout(300000) });
    if (!video.ok) throw new Error(`Moteur vidéo : téléchargement impossible (code ${video.status}).`);
    fs.writeFileSync(out, Buffer.from(await video.arrayBuffer()));
    return;
  }
  throw new Error('Moteur vidéo : trop long, abandon après 40 minutes.');
}

// chaque séquence : les photos à animer (une, ou une par chanteur pour « tous ») ou à montrer pendant la musique
function clipShots(parts, singers) {
  const all = singers.filter(x => x.photo).map(x => x.photo).slice(0, 4);
  return parts.map(p => {
    const own = p.photo || (p.who === 'tous' || p.who === 'instrumental' ? null : singers.find(x => x.id === p.who)?.photo);
    const photos = own ? [own] : p.who === 'tous' || p.who === 'instrumental' ? all : [];
    if (!photos.length) throw fail('Une séquence n’a pas de photo : ajoutez la photo du chanteur ou celle de la séquence.');
    return { ...p, photos };
  });
}

async function makeClip(film, tmp, shots, aspect) {
  try {
    const [w, h] = CLIP_SIZES[aspect], tall = aspect === '9:16';
    const at = name => path.join(tmp, name);
    const enc = ['-an', '-r', '25', '-c:v', 'libx264', '-profile:v', 'main', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-threads', '2'];

    // 1. les mini-vidéos chantées, trois à la fois
    const todo = [];
    for (const [i, p] of shots.entries()) {
      if (p.who === 'instrumental') continue;
      await ffmpeg(['-ss', p.from.toFixed(2), '-t', (p.to - p.from).toFixed(2), '-i', at('chanson.mp3'), '-map_metadata', '-1', '-ar', '44100', '-b:a', '128k', at(`son${i}.mp3`)]);
      for (const [n, photo] of p.photos.entries()) todo.push({ photo, sound: at(`son${i}.mp3`), out: at(`v${i}-${n}.mp4`), seconds: p.to - p.from });
    }
    let done = 0, failure;
    const step = () => { film.progress = `en cours : mini-vidéo ${done} sur ${todo.length}`; film.percent = Math.round(5 + 75 * done / (todo.length || 1)); filmStore.save(); };
    step();
    const queue = [...todo];
    await Promise.all([1, 2, 3].map(async () => {
      for (let t; !failure && !film.deleted && (t = queue.shift());) {
        try {
          const kept = shotKey(t.photo, t.sound);
          if (fs.existsSync(kept)) fs.copyFileSync(kept, t.out);
          else { await falVideo(t.photo, t.sound, t.out, film, t.seconds); fs.copyFileSync(t.out, kept); }
          done++; step();
        } catch (e) { failure = e; }
      }
    }));
    if (failure) throw failure;
    if (film.deleted) return;

    // 2. montage : chaque séquence à sa durée exacte, pour rester calé sur la chanson
    film.progress = 'en cours : montage'; film.percent = 80; filmStore.save();
    const list = [];
    for (const [i, p] of shots.entries()) {
      film.percent = Math.round(80 + 16 * i / shots.length);
      const frames = Math.round(p.to * 25) - Math.round(p.from * 25), out = at(`p${i}.mp4`);
      const sources = p.who === 'instrumental' ? p.photos : p.photos.map((_, n) => at(`v${i}-${n}.mp4`));
      const rate = p.who === 'instrumental' ? '' : ',fps=25'; // une image fixe n'a pas de cadence
      const layout = sources.length > 1 ? mosaic(sources.length, w, h, tall, rate) : framed(w, h, rate);
      const inputs = sources.flatMap(f => ['-i', f]);
      if (p.who === 'instrumental') { // zoom lent
        await ffmpeg([...inputs, '-filter_complex', `${layout}[v]`, '-map', '[v]', '-frames:v', '1', at(`fixe${i}.png`)]);
        await ffmpeg(['-i', at(`fixe${i}.png`), '-vf', `scale=${w * 2}:${h * 2},zoompan=z='1+0.12*on/${frames}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${w}x${h}:fps=25,setsar=1`, '-frames:v', String(frames), ...enc, out]);
      } else await ffmpeg([...inputs, '-filter_complex', `${layout},tpad=stop_mode=clone:stop_duration=40[v]`, '-map', '[v]', '-frames:v', String(frames), ...enc, out]);
      list.push(`file 'p${i}.mp4'`);
    }
    fs.writeFileSync(at('liste.txt'), list.join('\n'));
    await ffmpeg(['-f', 'concat', '-safe', '0', '-i', at('liste.txt'), '-c', 'copy', at('image.mp4')]);
    const output = path.join(filmStore.folder, `film-${film.id}.mp4`);
    await ffmpeg(['-i', at('image.mp4'), '-i', at('chanson.mp3'), '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', output]);
    if (film.deleted) fs.rmSync(output, { force: true });
    else { film.file = `film-${film.id}.mp4`; film.duration = Math.round(shots.at(-1).to); film.size = Math.round(fs.statSync(output).size / 1e5) / 10; await makePoster(filmStore.folder, film); }
    film.status = 'prêt';
  } catch (e) { film.status = 'échec'; film.error = e.message; }
  finally {
    film.cost = Math.max(0, Math.round(film.cost * 100) / 100); delete film.progress; delete film.percent;
    fs.rmSync(tmp, { recursive: true, force: true });
    filmStore.save();
  }
}

// la chanson choisie (ou importée) en MP3, 5 minutes au plus
async function clipTrack({ song, audio }, track) {
  if (!song) return toMp3(audio, track, 300);
  const found = songs.find(x => x.id === song && !x.deleted && x.file && comptes.mine(x));
  if (!found) throw fail('La chanson choisie n’existe plus.');
  await ffmpeg(['-i', path.join(musicStore.folder, found.file), '-vn', '-map_metadata', '-1', '-t', '300', '-ar', '44100', '-b:a', '128k', track]);
}

// écoute de la chanson par l'IA : qui chante, et à partir de quand
const LISTEN_MODEL = process.env.GEMINI_AUDIO_MODEL || 'gemini-3.8-flash';
const seconds = v => String(v).split(':').reduce((s, x) => s * 60 + Number(x.replace(',', '.')), 0);
async function analyseClip(body) {
  if (!HAS_FFMPEG) throw fail('Outil audio (ffmpeg) absent du serveur.');
  if (!GEMINI_KEY) throw fail('La détection automatique n’est pas configurée. Posez les repères à la main.');
  const tmp = fs.mkdtempSync(path.join(filmStore.folder, 'tmp-'));
  try {
    const track = path.join(tmp, 'chanson.mp3');
    await clipTrack(body, track);
    const total = (await probe(track)).duration;
    const prompt = `Écoute toute cette chanson de ${Math.round(total)} secondes et découpe-la en séquences successives selon qui chante. Réponds en JSON : {"chanteurs":[{"id":"s1","voix":"homme ou femme"}],"sequences":[{"debut":"M:SS.d","type":"instrumental, solo ou tous","chanteur":"s1 (si solo)","paroles":"les premiers mots chantés"}]}. La première séquence commence à 0:00.0. Nouvelle séquence à chaque changement : autre voix, passage sans chant (instrumental), ou plusieurs voix ensemble (duo, chœur, chorale : type « tous »). Au plus 4 chanteurs solistes. Ignore les pauses de moins de 2 secondes.`;
    const r = await fetch(`${GEMINI_URL}/models/${LISTEN_MODEL}:generateContent`, { method: 'POST',
      headers: { 'x-goog-api-key': GEMINI_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ inline_data: { mime_type: 'audio/mp3', data: fs.readFileSync(track).toString('base64') } }, { text: prompt }] }], generationConfig: { responseMimeType: 'application/json' } }),
      signal: AbortSignal.timeout(180000) });
    const text = await r.text();
    if (!r.ok) throw providerError('Détection', r.status, text);
    let found;
    try { found = JSON.parse(JSON.parse(text).candidates[0].content.parts.map(p => p.text || '').join('')); } catch { console.error('Détection', text.slice(0, 500)); }
    if (!Array.isArray(found?.sequences) || !found.sequences.length) throw fail('La détection n’a pas abouti. Réessayez, ou posez les repères à la main.');
    const count = {};
    const singers = (Array.isArray(found.chanteurs) ? found.chanteurs : []).slice(0, 4).map((c, i) => {
      const voice = /femme/i.test(c?.voix) ? 'Femme' : 'Homme';
      count[voice] = (count[voice] || 0) + 1;
      return { id: `s${i + 1}`, from: String(c?.id), name: count[voice] > 1 ? `${voice} ${count[voice]}` : voice };
    });
    const marks = found.sequences.slice(0, 100).map(q => ({
      at: Math.round(seconds(q?.debut) * 10) / 10,
      who: q?.type === 'instrumental' ? 'instrumental' : q?.type === 'tous' ? 'tous' : singers.find(x => x.from === String(q?.chanteur))?.id || 'tous',
      words: clean(q?.paroles, 80),
    })).filter(m => m.at >= 0 && m.at < total).sort((a, b) => a.at - b.at);
    return { singers: singers.map(({ from, ...x }) => x), marks };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

async function newClip({ title, song, audio, singers, marks, aspect, consent }) {
  if (!HAS_FFMPEG) throw fail('Outil de montage (ffmpeg) absent du serveur.');
  if (!FAL_KEY) throw fail('Le clip musical n’est pas configuré : ajoutez la clé FAL_KEY (fal.ai) dans Render.');
  if (consent !== true) throw fail('Confirmez l’accord des personnes photographiées.');
  const busyClip = () => { if (films.some(f => f.kind === 'clip' && f.status === 'en cours' && !f.deleted)) throw fail('Un clip est déjà en cours.'); };
  busyClip();
  const tmp = fs.mkdtempSync(path.join(filmStore.folder, 'tmp-'));
  try {
    // chaque photo envoyée est relue et ramenée à 1280 points au plus
    const seen = new Map();
    const photo = async data => {
      if (!data) return null;
      if (seen.has(data)) return seen.get(data);
      const m = String(data).match(/^data:image\/(?:jpeg|png|webp);base64,(.+)$/s);
      if (!m) throw fail('Photo JPEG, PNG ou WebP attendue.');
      const source = path.join(tmp, `${seen.size}.source`), out = path.join(tmp, `photo${seen.size}.jpg`);
      fs.writeFileSync(source, Buffer.from(m[1], 'base64'));
      await ffmpeg(['-i', source, '-vf', "scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2", '-frames:v', '1', '-map_metadata', '-1', '-q:v', '3', out])
        .catch(() => { throw fail('Une des photos n’a pas pu être lue.'); });
      seen.set(data, out); return out;
    };
    const cast = [];
    for (const x of (Array.isArray(singers) ? singers : []).slice(0, 4)) cast.push({ id: clean(x?.id, 8), photo: await photo(x?.photo) });
    await clipTrack({ song, audio }, path.join(tmp, 'chanson.mp3'));
    const total = (await probe(path.join(tmp, 'chanson.mp3'))).duration;
    const own = [];
    for (const m of (Array.isArray(marks) ? marks : []).slice(0, 100)) own.push({ ...m, photo: await photo(m?.photo) });
    const shots = clipShots(clipParts(own, total, cast.map(x => x.id)), cast);
    const sung = shots.reduce((s, p) => s + (p.who === 'instrumental' ? 0 : (p.to - p.from) * p.photos.length), 0);
    if (!sung) throw fail('Indiquez au moins une séquence chantée.');
    const price = sung * CLIP_RATE;
    comptes.budget(price);
    if (spentToday() + price > DAILY_CAP + 1e-9) throw capFail(`Ce clip coûterait ${price.toFixed(2)} $ : plafond du jour atteint (${DAILY_CAP} $).`);
    busyClip(); purgeClipCache();
    const film = { id: Date.now().toString(36), day: today(), ...comptes.mark(), kind: 'clip', title: clean(title, 120) || 'Clip musical', cost: 0, hold: price, status: 'en cours' };
    films.unshift(film); filmStore.save();
    makeClip(film, tmp, shots, Object.hasOwn(CLIP_SIZES, aspect) ? aspect : '16:9');
    return film;
  } catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); throw e; }
}

// montage intelligent : import et assemblage (montage.js)
const editor = require('./montage')({ FFMPEG, HAS_FFMPEG, ffmpeg, fail, clean, today, store, filmStore, films, makePoster: (f, i) => makePoster(f, i), VIDEOS, PHOTOS,
  mine: comptes.mine, mark: comptes.mark, paying: comptes.paying, jobs: () => jobs, photos: () => photos, songs, songFolder: musicStore.folder, voices, voiceFolder: voiceStore.folder });
const transform = require('./transforme')({ fail, editor, ffmpeg, ready: HAS_FFMPEG, jobs: () => jobs, save, today, comptes, xai, key: KEY, folder: VIDEOS,
  model: process.env.XAI_EDIT_MODEL || 'grok-imagine-video', spent: spentToday, cap: () => DAILY_CAP, capFail: () => capFail(),
  check: text => { if (NUDE.test(text.replace(bareLimbs, '')) || SKIMPY.test(text)) throw fail('Demande refusée : pas de nudité, de tenue dénudée ni de contenu sexuel.'); } });
const agent = require('./agent')({ fail, engines: lyricEngines, xai, key: () => KEY, textModel: TEXT_MODEL, parseJson, comptes, styles: Object.keys(IMAGE_STYLES), aspects: IMAGE_ASPECTS });
const series = require('./series')({ fail, clean, today, store, comptes, spent: spentToday, cap: () => DAILY_CAP, capFail: (...a) => capFail(...a), key: KEY, base: BASE, xai, askJson, jobs, saveJobs: save, looks: LOOKS, rules: DIALOGUE_SHORT, promptMax: VIDEO_PROMPT_MAX });
const subtitling = require('./soustitres')({ ffmpeg, fail, clean, today, fal: falQueue, falKey: FAL_KEY, write: lyricText, parseJson, capNow: () => DAILY_CAP, spent: spentToday, capFail, budget: comptes.budget, mine: comptes.mine, mark: comptes.mark,
  editor, films, filmStore, makePoster: (f, i) => makePoster(f, i), records: subStore.list, save: subStore.save });

function remove(kind, { id }) {
  const [list, persist, folder] = kind === 'voix' ? [voices, voiceStore.save, voiceStore.folder]
    : kind === 'scenario' ? [scripts.list, scripts.save, scripts.folder]
    : kind === 'musique' ? [songs, musicStore.save, musicStore.folder]
    : kind === 'montage' ? [films, filmStore.save, filmStore.folder] : [jobs, () => save(), VIDEOS];
  const item = list.find(x => x.id === id && !x.deleted && comptes.mine(x));
  if (!item) throw fail('Élément inconnu.', 404);
  for (const f of [item.file, item.poster, item.sound]) if (f) fs.rmSync(path.join(folder, f), { force: true });
  item.deleted = true; delete item.file; delete item.sound; persist(); // le coût reste compté
  return { ok: true };
}

async function generate({ prompt, duration, resolution, aspect, image, look = 'chaud' }) {
  duration = Number(duration);
  if (!prompt || !prompt.trim()) throw fail('Prompt vide.');
  if (!Number.isInteger(duration) || duration < 1 || duration > 15) throw fail('Durée : 1 à 15 secondes.');
  if (!Object.hasOwn(RATES, resolution)) throw fail('Résolution : 480p, 720p ou 1080p.');
  if (!knownAspect(aspect)) throw fail('Format inconnu.');
  if (CROPPED[aspect] && !HAS_FFMPEG) throw fail('Ce format demande l’outil de montage, absent du serveur.');
  if (image && !/^data:image\/(png|jpeg|webp);base64,/.test(image)) throw fail('Image PNG, JPEG ou WebP attendue.');
  if (!Object.hasOwn(LOOKS, look)) throw fail('Ambiance inconnue.');
  let finalPrompt = prompt.trim();
  if (LOOKS[look] && !finalPrompt.includes(LOOKS[look])) finalPrompt += ' ' + LOOKS[look];
  const rules = [DIALOGUE_RULES, DIALOGUE_SHORT].find(r => finalPrompt.length + r.length + 2 <= VIDEO_PROMPT_MAX);
  if (!rules) throw fail('Prompt trop long : raccourcissez-le (environ 3700 caractères au plus).');
  const price = cost(duration, resolution, !!image);
  comptes.budget(price);
  if (spentToday() + price > DAILY_CAP + 1e-9) throw capFail();

  const job = { id: Date.now().toString(36), day: today(), ...comptes.mark(), prompt: finalPrompt, duration, resolution, aspect,
    hasImage: !!image, cost: KEY ? price : 0, status: 'en cours', simulation: !KEY, started: Date.now() };
  jobs.unshift(job); save(); // réservé avant l'appel pour que le plafond tienne
  if (!KEY) { job.status = 'simulé'; save(); return job; }
  try {
    const body = { model: VIDEO_MODEL, prompt: `${job.prompt}\n\n${rules}`, duration, resolution };
    // avec une image déjà recadrée au format 4:5 ou 5:4, la vidéo suit l'image
    if (!image || !CROPPED[aspect]) body.aspect_ratio = CROPPED[aspect] || aspect;
    if (image) body.image = { url: image };
    job.requestId = (await xai('/videos/generations', body)).request_id;
  } catch (e) {
    job.status = 'échec'; job.error = e.message;
    if (/code 4\d\d/.test(e.message)) job.cost = 0; // demande refusée : rien à compter
    if (/code 429/.test(e.message)) job.deleted = true; // simple attente : pas d'échec à garder dans les projets
    save(); throw fail(e.message, 502);
  }
  save(); return job;
}

// le serveur suit lui-même les vidéos : elles se terminent même application fermée ou téléphone en veille
setInterval(() => {
  if (!KEY) return;
  for (const job of jobs) if (job.status === 'en cours' && job.requestId && !job.deleted && Date.now() - parseInt(job.id, 36) < 864e5) refresh(job.id).catch(e => console.error('Suivi vidéo', job.id, e.message));
}, Number(process.env.VIDEO_POLL_MS) || 10000).unref();

// format lisible par tous les téléphones : H.264 « main », AAC, 30 images/s au plus, lecture dès le début
// (recadre au passage les formats 4:5 et 5:4 ; sans effet si la vidéo l'a déjà)
async function makePlayable(folder, item) {
  if (!HAS_FFMPEG || !item.file) return;
  const source = path.join(folder, item.file), out = source.replace(/\.mp4$/, '-mobile.mp4');
  const [w, h] = Object.hasOwn(CROPPED, item.aspect || '') ? item.aspect.split(':').map(Number) : [];
  const vf = w ? `crop='min(iw,trunc(ih*${w}/${h}/2)*2)':'min(ih,trunc(iw*${h}/${w}/2)*2)'` : 'scale=trunc(iw/2)*2:trunc(ih/2)*2';
  try {
    await ffmpeg(['-i', source, '-map', '0:v:0', '-map', '0:a:0?', '-vf', `${vf},fps=fps='min(30,source_fps)'`,
      '-c:v', 'libx264', '-profile:v', 'main', '-level', '4.0', '-preset', 'veryfast', '-crf', '22', '-maxrate', '5M', '-bufsize', '10M', '-pix_fmt', 'yuv420p', '-threads', '2',
      '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '128k', '-movflags', '+faststart', out]);
    if (item.deleted) return fs.rmSync(out, { force: true });
    fs.renameSync(out, source);
    item.compat = true;
  } catch (e) {
    console.error('Conversion', e.message); fs.rmSync(out, { force: true });
    if (w) item.error = 'Recadrage impossible : la vidéo est gardée dans son format d’origine.';
  }
  await makePoster(folder, item);
}
// vignette fixe : un petit téléphone ne peut pas ouvrir douze lecteurs vidéo à la fois
async function makePoster(folder, item) {
  if (!HAS_FFMPEG || !item.file) return;
  const poster = item.file.replace(/\.mp4$/, '.jpg');
  try {
    await ffmpeg(['-i', path.join(folder, item.file), '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '4', path.join(folder, poster)]);
    if (item.deleted) fs.rmSync(path.join(folder, poster), { force: true });
    else item.poster = poster;
  } catch (e) { console.error('Vignette', e.message); }
}

// deux visites pendant le téléchargement ne doivent pas le lancer deux fois
const refreshing = new Map();
function refresh(id) {
  if (!refreshing.has(id)) refreshing.set(id, fetchVideo(id).finally(() => refreshing.delete(id)));
  return refreshing.get(id);
}

async function fetchVideo(id) {
  const job = jobs.find(j => j.id === id);
  if (!job) throw fail('Séquence inconnue.', 404);
  if (job.deleted || job.status !== 'en cours' || !job.requestId) return job;
  const data = await xai(`/videos/${encodeURIComponent(job.requestId)}`);
  if (data.status === 'done' && data.video?.respect_moderation === false) {
    job.status = 'échec'; job.error = 'Refusée par le filtre de contenu du service.'; transform.drop(job);
  } else if (data.status === 'done' && data.video?.url) {
    const r = await fetch(data.video.url, { signal: AbortSignal.timeout(180000) });
    if (!r.ok) throw fail(`Téléchargement impossible (${r.status}).`, 502);
    const bytes = Buffer.from(await r.arrayBuffer());
    if (job.deleted) return job; // supprimée pendant le téléchargement
    job.rendered ||= Date.now(); job.step = 'préparation'; // l'IA a fini, reste à préparer le fichier
    job.file = `sequence-${job.id}.mp4`; // les liens xAI sont temporaires : on garde le fichier
    fs.writeFileSync(path.join(VIDEOS, job.file), bytes);
    await transform.finish(job);
    await makePlayable(VIDEOS, job);
    job.status = 'prêt'; delete job.step;
    if (job.started) {
      job.times = { ia: Math.round((job.rendered - job.started) / 1000), prep: Math.round((Date.now() - job.rendered) / 1000) };
      console.log(`Vidéo ${job.id} prête : IA ${job.times.ia} s, préparation ${job.times.prep} s (${job.duration} s, ${job.resolution})`);
    }
  } else if (['failed', 'expired'].includes(data.status)) {
    job.status = 'échec'; job.error = data.error?.message || data.status; transform.drop(job);
  }
  save(); return job;
}

function readJson(req, max = 15e6) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > max) { reject(fail('Fichier trop gros (10 Mo max).', 413)); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks))); } catch { reject(fail('Requête invalide.')); } });
  });
}

// connexion par mot de passe puis cookie signé valable 30 jours ; blocage après 10 échecs en 15 minutes.
// Le cookie est signé avec le mot de passe : le changer déconnecte tous les appareils.
const SESSION_DAYS = 30;
const failures = new Map();
// lisibles sans connexion : nécessaires à l'installation sur le téléphone
const PUBLIC = new Set(['/img/logo.jpg', '/manifest.webmanifest', '/img/icon-180.png', '/img/icon-192.png', '/img/icon-512.png',
  '/mentions-legales', '/cgu', '/cgv', '/confidentialite']);
const LEGAL = { '/mentions-legales': 'mentions', '/cgu': 'cgu', '/cgv': 'cgv', '/confidentialite': 'confidentialite' };
const hash = s => crypto.createHash('sha256').update(s).digest();
const sign = expiry => crypto.createHmac('sha256', hash('session:' + PASSWORD)).update(String(expiry)).digest('hex');
const sessionCookie = (value, maxAge) => `session=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${process.env.RENDER ? '; Secure' : ''}`;
const newSession = () => { const expiry = Date.now() + SESSION_DAYS * 86400e3; return sessionCookie(`${expiry}.${sign(expiry)}`, SESSION_DAYS * 86400); };

function authorized(req) {
  const m = String(req.headers.cookie || '').match(/(?:^|;\s*)session=(\d+)\.([a-f0-9]{64})/);
  return !!m && Number(m[1]) > Date.now() && crypto.timingSafeEqual(Buffer.from(m[2], 'hex'), Buffer.from(sign(m[1]), 'hex'));
}

// une seule page pour le mot de passe unique et pour les comptes clients
const EYE = `<button type="button" id="eye" aria-label="Afficher le mot de passe" aria-pressed="false"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/><path id="slash" d="M4 4l16 16" style="display:none"/></svg></button>`;
const EYE_JS = `const eye=document.getElementById('eye'),field=document.getElementById('password');
eye.onclick=()=>{const show=field.type==='password';field.type=show?'text':'password';eye.setAttribute('aria-pressed',show);eye.setAttribute('aria-label',show?'Masquer le mot de passe':'Afficher le mot de passe');document.getElementById('slash').style.display=show?'':'none'};
field.form.onsubmit=()=>{field.type='password'};`;
const passwordField = (autocomplete, label = 'Mot de passe', min = 0) => `<label for="password">${label}</label><div class="field"><input id="password" name="password" type="password" autocomplete="${autocomplete}" autocapitalize="off" spellcheck="false" required${min ? ` minlength="${min}" maxlength="72"` : ''}>${EYE}</div>`;
const emailField = `<label for="email">Adresse e-mail</label><input id="email" name="email" type="email" autocomplete="email" autocapitalize="off" spellcheck="false" required maxlength="200">`;
// retour d'un lien reçu par e-mail : le jeton est après « # », seul le navigateur le voit
const LINK_JS = `const h=new URLSearchParams(location.hash.slice(1)),token=h.get('access_token'),msg=document.querySelector('[role=status]');
if(location.hash)history.replaceState(null,'',location.pathname);
const send=async password=>{msg.textContent='Connexion…';const r=await fetch('/auth/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,password})}).then(r=>r.json()).catch(()=>({error:'Connexion impossible, réessayez.'}));if(r.ok)location.replace('/');else msg.textContent=r.error;};
if(h.get('error'))msg.textContent='La connexion n’a pas abouti : lien expiré, déjà utilisé, ou accès refusé.';
else if(token&&h.get('type')==='recovery'){document.getElementById('entry').hidden=true;const f=document.getElementById('renew');f.hidden=false;f.onsubmit=e=>{e.preventDefault();send(f.querySelector('input').value);};}
else if(token)send();`;

const GOOGLE_G = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="#4285f4" d="M22.6 12.3c0-.8-.1-1.5-.2-2.2H12v4.2h5.9a5 5 0 0 1-2.2 3.3v2.7h3.6c2.1-1.9 3.3-4.8 3.3-8z"/><path fill="#34a853" d="M12 23c3 0 5.5-1 7.3-2.7l-3.6-2.7c-1 .7-2.2 1.1-3.7 1.1-2.9 0-5.3-1.9-6.2-4.5H2.1v2.8A11 11 0 0 0 12 23z"/><path fill="#fbbc05" d="M5.8 14.2a6.6 6.6 0 0 1 0-4.4V7H2.1a11 11 0 0 0 0 10z"/><path fill="#ea4335" d="M12 5.4c1.6 0 3.1.6 4.2 1.7l3.2-3.2A11 11 0 0 0 2.1 7l3.7 2.8C6.7 7.2 9.1 5.4 12 5.4z"/></svg>';
const googleButton = `<a class="google" href="/connexion/google">${GOOGLE_G}<span>Continuer avec Google</span></a><p class="legal">En continuant, vous confirmez avoir 18 ans ou plus et accepter les <a href="/cgu" target="_blank">CGU</a> et les <a href="/cgv" target="_blank">CGV</a>. Vos données : <a href="/confidentialite" target="_blank">politique de confidentialité</a>.</p>`;

function loginPage(view, { message = '', ok = false, min = 10, google = false } = {}) {
  const title = { password: 'Connexion', login: 'Connexion', signup: 'Créer un compte', forgot: 'Mot de passe oublié', unsubscribe: 'Désinscription' }[view];
  const status = `<p role="status"${ok ? ' class="ok"' : ''}>${message}</p>`;
  const form = (action, body) => `<form method="post" action="${action}" id="entry"><img src="/img/logo.jpg" alt="FideliA Studio AI">${body}<nav style="font-size:13px;text-align:center"><a href="/mentions-legales">Mentions légales</a> · <a href="/cgu">CGU</a> · <a href="/cgv">CGV</a> · <a href="/confidentialite">Confidentialité</a></nav></form>`;
  const body = view === 'password' ? form('/connexion', `
<input type="hidden" name="username" value="fidelia" autocomplete="username">${passwordField('current-password')}
<button>Se connecter</button>${status}`)
    : view === 'login' ? form('/connexion', `<h1>Connexion</h1>${emailField}${passwordField('current-password')}
<button>Se connecter</button>${status}${google ? googleButton : ''}<div class="links"><a href="/inscription">Créer un compte</a><a href="/oubli">Mot de passe oublié ?</a></div>`)
      + `<form id="renew" hidden><h1>Nouveau mot de passe</h1><input type="password" autocomplete="new-password" placeholder="${min} caractères au moins" aria-label="Nouveau mot de passe" required minlength="${min}" maxlength="72"><button>Enregistrer</button></form>`
    : view === 'signup' ? form('/inscription', `<h1>Créer un compte</h1>${emailField}${passwordField('new-password', `Mot de passe (${min} caractères au moins)`, min)}
<label class="tick"><input type="checkbox" name="accord" value="oui" required><span>J’ai 18 ans ou plus et j’accepte les <a href="/cgu" target="_blank">conditions d’utilisation</a> et les <a href="/cgv" target="_blank">conditions de vente</a>. Mes données : <a href="/confidentialite" target="_blank">politique de confidentialité</a>.</span></label>
<label class="tick"><input type="checkbox" name="nouveautes" value="oui"><span>Je souhaite recevoir les nouveautés et les offres par e-mail (facultatif).</span></label>
<button>Créer mon compte</button>${status}${google ? googleButton : ''}<div class="links"><a href="/connexion">J’ai déjà un compte</a></div>`)
    : view === 'unsubscribe' ? `<form method="post" id="entry"><h1>Ne plus recevoir les nouveautés ?</h1><button>Confirmer la désinscription</button><div class="links"><a href="/">Retour à l’application</a></div></form>`
    : form('/oubli', `<h1>Mot de passe oublié</h1>${emailField}
<button>Recevoir un lien</button>${status}<div class="links"><a href="/connexion">Retour à la connexion</a></div>`);
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · FideliA Studio AI</title><meta name="robots" content="noindex"><link rel="manifest" href="/manifest.webmanifest"><link rel="icon" href="/img/icon-192.png"><link rel="apple-touch-icon" href="/img/icon-180.png"><meta name="theme-color" content="#0d1019"><meta name="apple-mobile-web-app-title" content="FideliA">
<style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0d1019;color:#f2f3f7;font:15px system-ui,sans-serif;padding:16px}
form{width:100%;max-width:340px;display:flex;flex-direction:column;gap:14px;background:#141926;border:1px solid #c8922f;border-radius:16px;padding:22px}
img{width:100%;border-radius:10px;background:#000}input:not([type=checkbox]),button{font:inherit;min-height:48px;border-radius:10px;padding:0 14px}
input{background:#0b0d14;color:#f2f3f7;border:1px solid #3a4256}
a{color:#f6c760}h1{font-size:19px;margin:0}.ok{color:#7ee2a8}.tick{display:flex;gap:10px;align-items:flex-start;font-size:13px;line-height:1.45}.tick input{width:22px;height:22px;flex:none}.links{display:flex;justify-content:space-between;gap:12px;font-size:14px}.google{display:flex;align-items:center;justify-content:center;gap:10px;min-height:48px;border-radius:10px;background:#fff;color:#1f1f1f;font-weight:600;text-decoration:none}p.legal{color:#aab1c3;font-size:12px;text-align:center}[hidden]{display:none!important}button{border:1px solid #fff0b8;background:linear-gradient(180deg,#ffe9a8,#f6c760 48%,#d99b35 53%,#f3c465);color:#17130a;font-weight:800;cursor:pointer}p{margin:0;color:#ffc857}.field{position:relative}.field input{width:100%;padding-right:56px}#eye{position:absolute;right:0;top:0;width:52px;height:100%;min-height:0;padding:0;display:flex;align-items:center;justify-content:center;background:none;border:0;color:#f6c760}</style></head><body>
${body}
<script>if(document.getElementById('eye')){${EYE_JS}}${view === 'login' ? LINK_JS : ''}</script></body></html>`;
}

async function login(req, res) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',').pop().trim();
  const page = (status, message) => { res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(loginPage('password', { message })); };
  if (req.method !== 'POST') return page(200, '');
  let body = '';
  for await (const chunk of req) { body += chunk; if (body.length > 2000) return page(413, 'Requête trop longue.'); }
  let f = failures.get(ip);
  if (f && Date.now() - f.since > 15 * 60e3) { failures.delete(ip); f = null; }
  if (f && f.count >= 10) return page(429, 'Trop de tentatives. Réessayez dans 15 minutes.');
  if (!crypto.timingSafeEqual(hash(new URLSearchParams(body).get('password') || ''), hash(PASSWORD))) {
    failures.set(ip, { since: f?.since || Date.now(), count: (f?.count || 0) + 1 });
    return page(401, 'Mot de passe incorrect.');
  }
  failures.delete(ip);
  res.writeHead(303, { 'Set-Cookie': newSession(), Location: '/' }); res.end();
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

// tableau de bord : réglages appliqués dès leur enregistrement
const admin = require('./admin')({ env: process.env, data: DATA, comptes, fail, clean, purge: id => purge(id),
  items: () => STORES.filter(([name]) => name !== 'scenarios' && name !== 'series').map(([name, list]) => [name, list()]), conso: () => conso,
  onSettings: s => { DAILY_CAP = s.plafondJour ?? DEFAULT_CAP; editor.setClientQuota(s.quotaClientMo); } });
// achat de crédits et abonnement
const paiements = require('./paiements')({ env: process.env, data: DATA, comptes, fail, mail: admin.mail });
// pages publiques pour les moteurs de recherche
const seo = require('./seo')({ packs: require('./paiements').PACKS, pro: require('./paiements').PRO, sales: () => paiements.salesOpen(),
  welcome: () => admin.settings.bienvenue ?? Math.max(0, Math.floor(Number(process.env.CREDITS_BIENVENUE) || 0)) });
// ce que les comptes suivent : débits, solde et suppression d'un compte
const STORES = [
  ['video', () => jobs, save, VIDEOS], ['photo', () => photos, savePhotos, PHOTOS], ['voix', () => voices, voiceStore.save, voiceStore.folder],
  ['musique', () => songs, musicStore.save, musicStore.folder], ['montages', () => films, filmStore.save, filmStore.folder],
  ['soustitres', () => subStore.list, subStore.save, subStore.folder], ['scenarios', () => scripts.list, scripts.save, scripts.folder],
  ['importes', () => editor.all(), editor.save, editor.folder], ['series', () => series.list, series.save, series.folder]];
for (const [name, list, persist] of STORES) comptes.track(name, list, persist);
// suivi de la consommation par service, pour le tableau de bord
const conso = require('./conso')({ file: path.join(DATA, 'consommation.json'), today, fail, mail: admin.mail, adminEmail: String(process.env.ADMIN_EMAIL || '').trim(), elevenKey: ELEVEN_KEY,
  urls: { xai: BASE, openai: OPENAI_URL, gemini: GEMINI_URL, elevenlabs: ELEVEN_URL, ace: ACE_URL, fal: FAL_URL },
  keys: { xai: !!KEY, openai: !!OPENAI_KEY, gemini: !!GEMINI_KEY, elevenlabs: !!ELEVEN_KEY, ace: !!ACE_KEY, fal: !!FAL_KEY },
  stores: () => STORES.map(([name, list]) => [name, list()]) });

// compte supprimé : fichiers et textes effacés ; seuls restent les coûts, pour le plafond et les comptes
function purge(userId) {
  for (const [name, list, persist, folder] of STORES) {
    for (const item of list()) {
      if (item.owner !== userId) continue;
      if (name === 'photo' || name === 'series') fs.rmSync(path.join(folder, item.id), { recursive: true, force: true });
      for (const f of [item.file, item.poster, item.sound]) if (f) fs.rmSync(path.join(folder, f), { force: true });
      if (item.cost) item.api = require('./conso').providerOf(name, item) || undefined; // le service reste connu, sans le contenu
      for (const k of Object.keys(item)) if (!['id', 'day', 'cost', 'kind', 'api'].includes(k)) delete item[k];
      item.deleted = true; item.cost ||= 0; if (name === 'photo') item.files = [];
    }
    persist();
  }
  admin.forgetRecipient(userId);
}

const shown = x => !x.deleted && comptes.mine(x);
// fonction à laquelle appartient une demande, pour pouvoir la fermer aux clients
const FEATURE_ROUTES = [[/^\/api\/(generer|transformer|image-video|scenario|series)/, 'video'], [/^\/api\/(photo|image)$/, 'photo'], [/^\/api\/voix/, 'voix'], [/^\/api\/(musique|paroles)/, 'musique'],
  [/^\/api\/clip/, 'clip'], [/^\/api\/(montage|media\/importer)/, 'montage'], [/^\/api\/soustitres/, 'soustitres']];
const closedFeature = pathname => !/\/supprimer$/.test(pathname) && FEATURE_ROUTES.some(([route, name]) => route.test(pathname) && admin.settings.fermees.includes(name));
const maintenancePage = message => `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Maintenance · FideliA Studio AI</title></head><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;text-align:center;background:#0d1019;color:#f2f3f7;font:16px system-ui,sans-serif;padding:24px"><div><img src="/img/logo.jpg" alt="FideliA Studio AI" style="max-width:320px;width:100%;border-radius:10px"><h1>Maintenance en cours</h1><p>${message.replace(/[&<>]/g, c => `&#${c.charCodeAt(0)};`)}</p><form method="post" action="/deconnexion"><button style="font:inherit;min-height:48px;padding:0 20px;border-radius:10px">Se déconnecter</button></form></div></body></html>`;
// un fichier n'est servi qu'à son propriétaire
const owns = (list, test) => !comptes.enabled || list.some(x => !x.deleted && test(x) && comptes.mine(x));
const named = name => x => x.file === name || x.poster === name;
const TEXT_ROUTES = new Set(['/api/enrichir', '/api/scenario', '/api/scenario/reecrire', '/api/scenario/detail', '/api/paroles', '/api/soustitres/traduire', '/api/clip/analyse', '/api/series/dialogue']);

http.createServer(async (req, res) => {
  const send = (status, data, type = 'application/json') => {
    res.writeHead(status, { 'Content-Type': type }); res.end(type === 'application/json' ? JSON.stringify(data) : data);
  };
  try {
    if (req.url === '/sante') return send(200, { ok: true, version: String(process.env.RENDER_GIT_COMMIT || 'local').slice(0, 7) });
    // Stripe n'a pas de session : sa signature fait foi (accepté même en maintenance)
    if (req.url === '/webhooks/stripe' && req.method === 'POST') return await paiements.webhook(req, res);
    if (seo.handle(req, res)) return;
    if (comptes.enabled) {
      const page = req.url.split('?')[0]; // au retour d'un paiement, l'adresse porte des paramètres
      if (await comptes.route(req, res)) return;
      if (PUBLIC.has(req.url)) return await comptes.run(null, () => serve(req, res, send));
      const user = await comptes.authenticate(req);
      if (!user) {
        if (seo.landing(req, res)) return;
        if (page === '/' || page === '/admin') { res.writeHead(303, { Location: '/connexion' }); return res.end(); }
        return send(401, { error: 'Session expirée, reconnectez-vous.' });
      }
      if (admin.settings.maintenance && !user.admin) {
        const message = admin.settings.message || 'L’application revient très vite.';
        if (page === '/') return send(503, maintenancePage(message), 'text/html; charset=utf-8');
        return send(503, { error: `Maintenance en cours. ${message}` });
      }
      if (req.url === '/api/etat') res.setHeader('Set-Cookie', comptes.session(user)); // prolonge la session à chaque visite
      return await comptes.run(user, () => serve(req, res, send));
    }
    if (PASSWORD) {
      if (req.url === '/connexion') return await login(req, res);
      if (req.url === '/deconnexion' && req.method === 'POST') { res.writeHead(303, { 'Set-Cookie': sessionCookie('', 0), Location: '/connexion' }); return res.end(); }
      if (!authorized(req) && !PUBLIC.has(req.url)) {
        if (req.url === '/') { res.writeHead(303, { Location: '/connexion' }); return res.end(); }
        return send(401, { error: 'Session expirée, reconnectez-vous.' });
      }
      if (req.url === '/api/etat') res.setHeader('Set-Cookie', newSession()); // prolonge la session à chaque visite
    }
    // sans mot de passe : usage local uniquement, on refuse les autres noms d'hôte
    else if (![`localhost:${PORT}`, `127.0.0.1:${PORT}`].includes(req.headers.host)) return send(403, { error: 'Accès refusé.' });
    await serve(req, res, send);
  } catch (e) { send(e.status || 500, { error: e.message }); }
}).listen(PORT, PASSWORD || comptes.enabled ? '0.0.0.0' : '127.0.0.1', () => console.log(`FideliA Studio AI : http://localhost:${PORT} ${KEY ? '' : '(mode simulation)'}`));

// la demande, une fois l'identité vérifiée
async function serve(req, res, send) {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'POST') {
      if (comptes.paying() && closedFeature(url.pathname)) return send(503, { error: 'Cette fonction est momentanément indisponible.' });
      // envoi direct d'un fichier depuis l'appareil ; l'en-tête particulier empêche un autre site de le déclencher
      if (url.pathname === '/api/media/importer') return send(200, await editor.upload(req));
      if (!String(req.headers['content-type']).startsWith('application/json')) return send(415, { error: 'JSON attendu.' });
      const body = await readJson(req, ['/api/clip', '/api/montage', '/api/soustitres/incruster'].includes(req.url) ? 30e6 : 15e6);
      if (TEXT_ROUTES.has(url.pathname)) comptes.budget(0); // services offerts : réservés aux comptes qui ont des crédits
      if (comptes.enabled) {
        if (url.pathname === '/api/compte/supprimer') { const out = await comptes.remove(body); res.setHeader('Set-Cookie', comptes.logout()); return send(200, out); }
        if (url.pathname === '/api/compte/preferences') return send(200, await comptes.preferences(body));
        if (url.pathname === '/api/paiement/commander') return send(200, await paiements.order(body));
        if (url.pathname === '/api/paiement/verifier') return send(200, await paiements.verify(body));
        if (url.pathname === '/api/paiement/resilier') return send(200, await paiements.cancel());
        if (url.pathname === '/api/paiement/retracter') return send(200, await paiements.withdraw(body));
        if (url.pathname === '/api/admin/retractation' && comptes.current().admin) return send(200, paiements.withdrawalDone(body));
        if (url.pathname.startsWith('/api/admin/')) return send(200, await admin.handle('POST', url, body));
      }
      if (url.pathname === '/api/enrichir') return send(200, await enrich(body));
      if (url.pathname === '/api/agent') return send(200, await agent.reply(body));
      if (url.pathname === '/api/image-video') return send(200, await createImage(body));
      if (url.pathname === '/api/generer') return send(200, await generate(body));
      if (url.pathname === '/api/transformer') return send(200, await transform.start(body));
      if (url.pathname === '/api/series/enregistrer') return send(200, series.record(body));
      if (url.pathname === '/api/series/supprimer') return send(200, series.drop(body));
      if (url.pathname === '/api/series/dialogue') return send(200, await series.write(body));
      if (url.pathname === '/api/series/episode') return send(200, await series.episode(body));
      if (url.pathname === '/api/series/voix' || url.pathname === '/api/voix/ecouter') return send(200, await series.sample(body));
      if (url.pathname === '/api/series/element') return send(200, series.addElement(body));
      if (url.pathname === '/api/series/element/supprimer') return send(200, series.dropElement(body));
      if (url.pathname === '/api/scenario') return send(200, await writeScript(body));
      if (url.pathname === '/api/scenario/detail') return send(200, await detailScript(body));
      if (url.pathname === '/api/scenario/sequence') return send(200, updateScene(body));
      if (url.pathname === '/api/scenario/reecrire') return send(200, await rewritePrompt(body));
      if (url.pathname === '/api/voix') return send(200, await speak(body));
      if (url.pathname === '/api/voix/importer') return send(200, await importVoice(body));
      if (url.pathname === '/api/voix/cloner') return send(200, await cloneVoice(body));
      if (url.pathname === '/api/voix/clone/supprimer') return send(200, await deleteClone(body));
      if (url.pathname === '/api/paroles') return send(200, await writeLyrics(body));
      if (url.pathname === '/api/musique') return send(200, await newSong(body));
      if (url.pathname === '/api/montage') return send(200, editor.newFilm(body));
      if (url.pathname === '/api/soustitres/transcrire') return send(200, await subtitling.transcribe(body));
      if (url.pathname === '/api/soustitres/traduire') return send(200, await subtitling.translate(body));
      if (url.pathname === '/api/soustitres/incruster') return send(200, subtitling.burn(body));
      if (url.pathname === '/api/media/supprimer') return send(200, editor.removeMedia(body));
      if (url.pathname === '/api/clip') return send(200, await newClip(body));
      if (url.pathname === '/api/clip/analyse') return send(200, await analyseClip(body));
      const del = url.pathname.match(/^\/api\/(sequence|voix|scenario|musique|montage)\/supprimer$/);
      if (del) return send(200, remove(del[1], body));
      if (url.pathname === '/api/photo') return send(200, newPhoto(body));
      if (url.pathname === '/api/image') return send(200, newImage(body));
      if (url.pathname === '/api/photo/supprimer') return send(200, deletePhoto(body));
    }
    if (url.pathname === '/api/etat') return send(200, { simulation: !KEY, cap: DAILY_CAP, spent: comptes.paying() ? 0 : spentToday(), account: comptes.current() && comptes.summary(), announce: comptes.enabled ? admin.settings.annonce : '', closed: comptes.paying() ? admin.settings.fermees : [], rates: RATES, imageFee: IMAGE_FEE, transformRates: transform.rates, jobs: jobs.filter(shown), scripts: scripts.list.filter(shown), voices: voices.filter(shown), voiceRate: VOICE_RATE, cloneRate: ELEVEN_RATE, songs: songs.filter(shown), musicPrice: MUSIC_PRICE, musicLongPrice: MUSIC_LONG_PRICE, studioRate: STUDIO_RATE, clipRate: CLIP_RATE, scenePrice: ACE_PRICE, musicReady: !!GEMINI_KEY, films: films.filter(shown), series: series.list.filter(shown), seriesInfo: series.info, montageReady: HAS_FFMPEG, media: editor.list().filter(shown), mediaUsage: editor.usage(), transcripts: subtitling.list(), sttPrice: subtitling.price, photoSimulation: !OPENAI_KEY && !GEMINI_KEY, photoPrice: photoPrice(), photoPrice2k: photoPrice('2k'), hdPrice: FAL_KEY ? HD_PRICE : 0, cutPrice: FAL_KEY ? CUT_PRICE : 0, imagePrices: OPENAI_KEY ? Object.fromEntries(Object.entries(IMAGE_SIZES).map(([k, v]) => [k, v[1]])) : null, imagePrice: OPENAI_KEY ? IMAGE_RESERVE : 0, photos: photos.filter(shown).map(({ colorError, model, ...p }) => ({ ...p, error: p.error && /gemini|openai|chatgpt/i.test(p.error) ? 'La retouche a échoué.' : p.error })) });
    if (url.pathname === '/api/voix/clones') return send(200, await listClones());
    if (comptes.enabled && url.pathname === '/api/compte') return send(200, await comptes.account());
    if (comptes.enabled && url.pathname === '/api/paiement') return send(200, paiements.offer());
    if (comptes.enabled && url.pathname === '/api/admin/retractations' && comptes.current().admin) return send(200, paiements.withdrawals());
    if (comptes.enabled && url.pathname.startsWith('/api/admin/')) return send(200, await admin.handle('GET', url));
    if (comptes.enabled && ['/admin', '/admin.js'].includes(url.pathname)) {
      if (!comptes.current()?.admin) { res.writeHead(303, { Location: '/' }); return res.end(); }
      const script = url.pathname === '/admin.js';
      return send(200, fs.readFileSync(path.join(__dirname, 'public', script ? 'admin.js' : 'admin.html')), script ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8');
    }
    if (url.pathname.startsWith('/api/sequence/')) {
      const id = url.pathname.split('/').pop();
      if (!jobs.some(j => j.id === id && comptes.mine(j))) throw fail('Séquence inconnue.', 404);
      return send(200, await refresh(id));
    }
    if (url.pathname.startsWith('/videos/') && url.pathname.endsWith('.mp4')) {
      const file = path.join(VIDEOS, path.basename(url.pathname));
      if (owns(jobs, named(path.basename(file))) && fs.existsSync(file)) return sendVideo(req, res, file);
    }
    const audio = url.pathname.match(/^\/voix\/(voix-[a-z0-9]+\.mp3)$/);
    if (audio) {
      const file = path.join(voiceStore.folder, audio[1]);
      if (owns(voices, named(audio[1])) && fs.existsSync(file)) return sendVideo(req, res, file, 'audio/mpeg');
    }
    const poster = url.pathname.match(/^\/(videos|montages)\/((?:sequence|film)-[a-z0-9]+\.jpg)$/);
    if (poster) {
      const file = path.join(poster[1] === 'videos' ? VIDEOS : filmStore.folder, poster[2]);
      if (owns(poster[1] === 'videos' ? jobs : films, named(poster[2])) && fs.existsSync(file)) return send(200, fs.readFileSync(file), 'image/jpeg');
    }
    const imported = url.pathname.match(/^\/importes\/(media-[a-z0-9]+\.(mp4|m4a|jpg|png))$/);
    if (imported) {
      const file = path.join(editor.folder, imported[1]), type = { mp4: 'video/mp4', m4a: 'audio/mp4', jpg: 'image/jpeg', png: 'image/png' }[imported[2]];
      if (owns(editor.all(), named(imported[1])) && fs.existsSync(file)) return /^(mp4|m4a)$/.test(imported[2]) ? sendVideo(req, res, file, type) : send(200, fs.readFileSync(file), type);
    }
    const media = url.pathname.match(/^\/(musique\/chanson-[a-z0-9]+\.(mp3|wav)|montages\/film-[a-z0-9]+\.mp4)$/);
    if (media) {
      const file = path.join(DATA, media[1]);
      const [dir, name] = media[1].split('/');
      if (owns(dir === 'musique' ? songs : films, named(name)) && fs.existsSync(file)) return sendVideo(req, res, file, { mp3: 'audio/mpeg', wav: 'audio/wav' }[media[2]] || 'video/mp4');
    }
    const actor = url.pathname.match(/^\/series\/([a-z0-9]+)\/([a-f0-9]+-[a-f0-9]+\.(jpg|png|webp))$/);
    if (actor) {
      const file = series.photo(actor[1], actor[2]);
      if (file && fs.existsSync(file)) return send(200, fs.readFileSync(file), `image/${actor[3] === 'jpg' ? 'jpeg' : actor[3]}`);
    }
    const asset = url.pathname.match(/^\/img\/([a-z0-9]+)\.jpg$/);
    if (asset) {
      const file = path.join(__dirname, 'public', 'img', asset[1] + '.jpg');
      if (fs.existsSync(file)) return send(200, fs.readFileSync(file), 'image/jpeg');
    }
    const photo = url.pathname.match(/^\/photos\/([a-z0-9]+)\/(original|naturel|fidele|studio|couleurs|edition|modification|restauration|hd|detourage)\.(jpg|png|webp)$/);
    if (photo) {
      const file = path.join(PHOTOS, photo[1], `${photo[2]}.${photo[3]}`);
      if (owns(photos, p => p.id === photo[1]) && fs.existsSync(file)) return send(200, fs.readFileSync(file), `image/${photo[3] === 'jpg' ? 'jpeg' : photo[3]}`);
    }
    if (url.pathname === '/manifest.webmanifest') return send(200, fs.readFileSync(path.join(__dirname, 'public', 'manifest.webmanifest')), 'application/manifest+json');
    const icon = url.pathname.match(/^\/img\/(icon-(?:180|192|512))\.png$/);
    if (icon) return send(200, fs.readFileSync(path.join(__dirname, 'public', 'img', icon[1] + '.png')), 'image/png');
    if (url.pathname === '/montage.js') return send(200, fs.readFileSync(path.join(__dirname, 'public', 'montage.js')), 'text/javascript; charset=utf-8');
    if (url.pathname === '/soustitres.js') return send(200, fs.readFileSync(path.join(__dirname, 'public', 'soustitres.js')), 'text/javascript; charset=utf-8');
    if (url.pathname === '/studio.js') return send(200, fs.readFileSync(path.join(__dirname, 'public', 'studio.js')), 'text/javascript; charset=utf-8');
    if (url.pathname === '/scenario.js') return send(200, fs.readFileSync(path.join(__dirname, 'public', 'scenario.js')), 'text/javascript; charset=utf-8');
    if (url.pathname === '/compte.js') return send(200, fs.readFileSync(path.join(__dirname, 'public', 'compte.js')), 'text/javascript; charset=utf-8');
    if (url.pathname === '/transforme.js') return send(200, fs.readFileSync(path.join(__dirname, 'public', 'transforme.js')), 'text/javascript; charset=utf-8');
    if (url.pathname === '/agent.js') return send(200, fs.readFileSync(path.join(__dirname, 'public', 'agent.js')), 'text/javascript; charset=utf-8');
    if (url.pathname === '/series.js') return send(200, fs.readFileSync(path.join(__dirname, 'public', 'series.js')), 'text/javascript; charset=utf-8');
    if (url.pathname === '/enhance.js') return send(200, fs.readFileSync(path.join(__dirname, 'public', 'enhance.js')), 'text/javascript; charset=utf-8');
    if (url.pathname === '/logo.jpg') return send(200, fs.readFileSync(path.join(__dirname, 'public', 'logo.jpg')), 'image/jpeg');
    if (Object.hasOwn(LEGAL, url.pathname)) return send(200, fs.readFileSync(path.join(__dirname, 'public', 'legal', LEGAL[url.pathname] + '.html')), 'text/html; charset=utf-8');
    if (url.pathname === '/') return send(200, fs.readFileSync(path.join(__dirname, 'public', 'index.html')), 'text/html; charset=utf-8');
    send(404, { error: 'Introuvable.' });
}

// vidéos faites avant cette version : converties une par une au démarrage
(async () => {
  for (const job of [...jobs]) if (job.file && !job.compat && !job.deleted) { await makePlayable(VIDEOS, job); save(); }
  for (const film of [...films]) if (film.file && !film.poster && !film.deleted) { await makePoster(filmStore.folder, film); filmStore.save(); }
})().catch(e => console.error('Conversion', e.message));
