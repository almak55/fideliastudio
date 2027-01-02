// Projets de films et de séries : une fiche (histoire, lieux, ton, consignes) et des personnages fixes (photo, voix, mimiques),
// relus avant chaque séquence, puis un script validé envoyé mot pour mot au moteur vidéo (photos de référence + voix prédéfinies).
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MODEL = process.env.XAI_REFERENCE_MODEL || 'grok-imagine-video-1.5';
const RATES = { '480p': 0.08, '720p': 0.14 }; // $/s, mode « références »
const IMAGE_FEE = 0.01; // par image envoyée
const VOICES = { eve: 'femme', ara: 'femme', rex: 'homme', leo: 'homme', sal: 'neutre',
  ...Object.fromEntries(['zagan', 'orion', 'atlas', 'perseus', 'helix', 'sirius', 'cosmo', 'carina', 'luna', 'iris', 'helios', 'zenith', 'kepler', 'castor', 'altair', 'lux', 'naksh', 'rigel', 'celeste', 'ursa', 'lumen', 'aurora', 'liora'].map(id => [id, 'au choix'])) };
const ASPECTS = ['16:9', '9:16', '1:1'];
const UNITS = { serie: 'Épisode', film: 'Séquence' };
// au-delà, les répliques sont coupées ou déformées
const LIMITS = { 10: { words: 20, lines: 4 }, 15: { words: 32, lines: 6 } };
const MAX_CAST = 3; // une voix par personnage, trois voix au plus par vidéo
const MAX_CHARACTERS = 6, MAX_SERIES = 10, MAX_ELEMENTS = 30, MAX_USED = 4;
const KINDS = ['lieu', 'vehicule', 'objet'];
const SAMPLE = 'Bonjour, voici la voix de ce personnage. On se retrouve au prochain épisode ?';

const words = text => String(text).split(/\s+/).filter(w => /[\p{L}\p{N}]/u.test(w)).length;

module.exports = ({ fail, clean, today, store, comptes, spent, cap, capFail, key, base, xai, askJson, jobs, saveJobs, looks, rules, promptMax }) => {
  const data = store('series');
  const { list, folder, save } = data;
  const short = (v, max) => String(v ?? '').replace(/[«»"<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

  const find = id => {
    const series = list.find(s => s.id === id && !s.deleted && comptes.mine(s));
    if (!series) throw fail('Projet inconnu.', 404);
    return series;
  };
  const photoPath = (series, file) => path.join(folder, series.id, file);

  function decode(dataUrl) {
    const m = String(dataUrl).match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
    if (!m) throw fail('Image PNG, JPEG ou WebP attendue.');
    const bytes = Buffer.from(m[2], 'base64');
    if (bytes.length > 3e6) throw fail('Photo trop lourde (3 Mo au plus).');
    return { bytes, ext: m[1] === 'jpeg' ? 'jpg' : m[1] };
  }
  const asDataUrl = file => `data:image/${file.endsWith('.jpg') ? 'jpeg' : path.extname(file).slice(1)};base64,${fs.readFileSync(file).toString('base64')}`;

  // ---------- la série et ses personnages ----------
  function record({ id, kind, title, synopsis, look, aspect, setting, tone, guidelines, characters, consent }) {
    const existing = id ? find(id) : null;
    title = short(title, 80);
    if (!title) throw fail('Donnez un titre au projet.');
    if (!Object.hasOwn(UNITS, kind)) throw fail('Projet : un film ou une série.');
    if (!Object.hasOwn(looks, look)) throw fail('Ambiance inconnue.');
    if (!ASPECTS.includes(aspect)) throw fail('Format inconnu.');
    if (!Array.isArray(characters) || !characters.length || characters.length > MAX_CHARACTERS) throw fail(`De 1 à ${MAX_CHARACTERS} personnages.`);
    if (consent !== true) throw fail('Confirmez que les personnes photographiées sont majeures et d’accord.');
    if (!existing && comptes.paying() && list.filter(s => !s.deleted && comptes.mine(s)).length >= MAX_SERIES) throw fail(`${MAX_SERIES} projets au plus : supprimez-en un.`);

    const names = new Set(), photos = [];
    const next = characters.map(c => {
      const old = existing?.characters.find(o => o.id === c?.id);
      const name = short(c?.name, 30);
      if (!name) throw fail('Chaque personnage a besoin d’un prénom.');
      if (names.has(name.toLocaleLowerCase('fr'))) throw fail(`Deux personnages s’appellent « ${name} ».`);
      names.add(name.toLocaleLowerCase('fr'));
      if (!['femme', 'homme'].includes(c.gender)) throw fail(`${name} : choisissez le genre.`);
      const age = Number(c.age);
      if (!Number.isInteger(age) || age < 18 || age > 99) throw fail(`${name} : âge de 18 à 99 ans.`);
      if (!Object.hasOwn(VOICES, c.voice)) throw fail(`${name} : choisissez une voix.`);
      if (!c.photo && !old?.photo) throw fail(`${name} : ajoutez sa photo.`);
      const person = { id: old?.id || crypto.randomBytes(4).toString('hex'), name, gender: c.gender, age, voice: c.voice,
        role: short(c.role, 80), appearance: short(c.appearance, 150), clothes: short(c.clothes, 150), manners: short(c.manners, 150), photo: old?.photo };
      if (c.photo) photos.push({ person, ...decode(c.photo) });
      return person;
    });

    const series = existing || { id: Date.now().toString(36) + crypto.randomBytes(2).toString('hex'), day: today(), ...comptes.mark(), cost: 0, count: 0 };
    fs.mkdirSync(path.join(folder, series.id), { recursive: true });
    for (const { person, bytes, ext } of photos) {
      person.photo = `${person.id}-${crypto.randomBytes(3).toString('hex')}.${ext}`;
      fs.writeFileSync(photoPath(series, person.photo), bytes);
    }
    const kept = new Set(next.map(c => c.photo));
    for (const c of series.characters || []) if (c.photo && !kept.has(c.photo)) fs.rmSync(photoPath(series, c.photo), { force: true });
    Object.assign(series, { kind, title, synopsis: short(synopsis, 1500), look, aspect, setting: short(setting, 500), tone: short(tone, 150), guidelines: short(guidelines, 400), characters: next });
    if (!existing) list.unshift(series);
    save(); return series;
  }

  // ---------- lieux, véhicules et objets du projet, avec leur photo ----------
  function addElement({ id, kind, name, description, photo }) {
    const series = find(id);
    series.elements ||= [];
    name = short(name, 40);
    if (!name) throw fail('Donnez un nom (Obélisque, maison de Kévin…).');
    if (series.elements.some(e => e.name.toLocaleLowerCase('fr') === name.toLocaleLowerCase('fr'))) throw fail(`« ${name} » existe déjà dans ce projet.`);
    if (series.elements.length >= MAX_ELEMENTS) throw fail(`${MAX_ELEMENTS} lieux, véhicules et objets au plus par projet.`);
    if (!photo) throw fail('Ajoutez la photo.');
    const { bytes, ext } = decode(photo);
    const element = { id: crypto.randomBytes(4).toString('hex'), kind: KINDS.includes(kind) ? kind : 'objet', name, description: short(description, 150) };
    element.photo = `${element.id}-${crypto.randomBytes(3).toString('hex')}.${ext}`;
    fs.mkdirSync(path.join(folder, series.id), { recursive: true });
    fs.writeFileSync(photoPath(series, element.photo), bytes);
    series.elements.push(element); save();
    return element;
  }
  function dropElement({ id, element }) {
    const series = find(id);
    const found = (series.elements || []).find(e => e.id === element);
    if (!found) throw fail('Photo inconnue.', 404);
    fs.rmSync(photoPath(series, found.photo), { force: true });
    series.elements = series.elements.filter(e => e !== found); save();
    return { ok: true };
  }

  function drop({ id }) {
    const series = find(id);
    fs.rmSync(path.join(folder, series.id), { recursive: true, force: true });
    for (const k of Object.keys(series)) if (!['id', 'day', 'cost'].includes(k)) delete series[k];
    series.deleted = true; save();
    return { ok: true }; // les épisodes déjà créés restent dans les projets
  }

  // ---------- le script d'un épisode ----------
  function casting(series, cast) {
    const chosen = series.characters.filter(c => Array.isArray(cast) && cast.includes(c.id));
    if (chosen.length > MAX_CAST) throw fail(`${MAX_CAST} personnages au plus par vidéo.`);
    return chosen;
  }
  function props(series, elements) {
    const used = (series.elements || []).filter(e => Array.isArray(elements) && elements.includes(e.id));
    if (used.length > MAX_USED) throw fail(`${MAX_USED} photos de référence au plus par vidéo.`);
    return used;
  }
  const profile = c => [`${c.gender}, ${c.age} ans`, c.role && `caractère : ${c.role}`, c.appearance && `physique : ${c.appearance}`,
    c.clothes && `vêtements : ${c.clothes}`, c.manners && `mimiques : ${c.manners}`].filter(Boolean).join(' ; ');

  async function write({ id, cast, elements, subject, duration }) {
    const series = find(id), people = casting(series, cast), things = props(series, elements);
    const limit = LIMITS[duration];
    if (!limit) throw fail('Durée : 10 ou 15 secondes.');
    subject = String(subject || '').trim().slice(0, 1500);
    if (!subject) throw fail('Décrivez ce qui se passe dans la vidéo.');
    if (!key) throw fail('Clé Grok absente : écriture impossible.');
    const unit = UNITS[series.kind], name = id => series.characters.find(c => c.id === id)?.name || '';
    const before = jobs.filter(j => j.serieId === series.id && !j.deleted && j.status !== 'échec' && j.script).slice(0, 8).reverse()
      .map(j => `${unit} ${j.episode} : ${j.script.subject.slice(0, 200)} ${j.script.lines.map(l => `${name(l.who)} : « ${l.text} »`).join(' ').slice(0, 300)}`);
    const sheet = [`Projet : ${series.kind === 'film' ? 'film' : 'série'} « ${series.title} »`, series.synopsis && `Histoire : ${series.synopsis}`,
      series.setting && `Lieux et décors : ${series.setting}`, series.tone && `Ton : ${series.tone}`, series.guidelines && `Consignes du projet, à respecter absolument : ${series.guidelines}`,
      series.elements?.length && `Lieux, véhicules et objets du projet : ${series.elements.map(e => e.description ? `${e.name} (${e.description})` : e.name).join(' ; ').slice(0, 900)}`].filter(Boolean).join('\n');
    const system = `Tu écris une scène de ${series.kind === 'film' ? 'film' : 'série'} de ${duration} secondes, en français parlé et naturel. Lis d’abord toute la fiche du projet et ce qui a déjà été raconté, et reste cohérent avec eux. Réponds en JSON : {"decor": "...", "action": "...", "camera": "...", "lines": [{"who": "prénom", "text": "réplique"}]}.
Règles impératives : si le sujet ne demande aucune parole, "lines" est une liste vide ; seuls les personnages listés parlent ; quand l’action concerne un élément photographié, cite-le par son nom ; au plus ${limit.words} mots AU TOTAL dans les répliques et au plus ${limit.lines} répliques ; phrases courtes et complètes ; respecte le sujet à la lettre (mêmes faits, même issue), sans rien ajouter qui le change.
"action" décrit dans l'ordre les gestes, regards et mimiques de chaque personnage, conformes à leur fiche. "decor" et "camera" tiennent en une phrase chacun. N'écris aucune description physique ni de vêtements.`;
    const user = `${sheet}\nPersonnages :\n${people.map(c => `- ${c.name} : ${profile(c)}`).join('\n') || '(aucun)'}\n${things.length ? `Éléments avec photo :\n${things.map(e => `- ${e.name}${e.description ? ` : ${e.description}` : ''}`).join('\n')}\n` : ''}${before.length ? `Déjà raconté :\n${before.join('\n')}\n` : ''}Sujet à écrire maintenant : ${subject}`;
    const known = new Map(people.map(c => [c.name.toLocaleLowerCase('fr'), c.id]));
    let script;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const out = await askJson(system, attempt === 1 ? user : `${user}\n\nTa version précédente était trop longue : ${limit.words} mots de dialogue au maximum, compte-les.`);
      const lines = (Array.isArray(out.lines) ? out.lines : []).map(l => ({ who: known.get(short(l?.who, 30).toLocaleLowerCase('fr')), text: short(l?.text, 200) })).filter(l => l.who && l.text).slice(0, limit.lines);
      script = { decor: short(out.decor, 300), action: short(out.action, 400), camera: short(out.camera, 200), lines };
      if ((lines.length || script.action) && lines.reduce((s, l) => s + words(l.text), 0) <= limit.words) break;
    }
    if (!script.lines.length && !script.action) throw fail('Le script n’a pas pu être écrit, réessayez.', 502);
    return script;
  }

  // Le prompt est composé ici, sans réécriture par une IA : les répliques partent telles que validées.
  function compose(series, people, things, { decor, action, camera, lines }, pinned) {
    const first = pinned ? 1 : 0; // l'image de départ occupe <IMAGE_0>
    const talk = lines.length > 0;
    const who = new Map(people.map((c, i) => [c.id, { ...c, image: `<IMAGE_${first + i}>`, audio: `<AUDIO_${i}>` }]));
    return [
      pinned && 'La vidéo commence sur l’image <IMAGE_0>.',
      decor && `SCÈNE : ${decor}`,
      series.tone && `TON : ${series.tone}`,
      series.guidelines && `CONSIGNES DU PROJET : ${series.guidelines}`,
      people.length && 'PERSONNAGES (identité fixe d’un épisode à l’autre : même visage, mêmes vêtements, mêmes mimiques, même voix) :',
      ...[...who.values()].map(c => `- ${c.name}, visage de ${c.image}${talk ? `, voix de ${c.audio}` : ''} : ${profile(c)}.`),
      ...[[true, 'LIEUX (le décor reprend fidèlement la photo : même architecture, mêmes couleurs, même disposition) :'],
        [false, 'ÉLÉMENTS (à reproduire exactement d’après leur photo : même modèle, mêmes couleurs, mêmes détails) :']].flatMap(([place, heading]) => {
        const group = things.filter(e => (e.kind === 'lieu') === place); // le numéro d'image suit l'ordre d'envoi
        return group.length ? [heading, ...group.map(e => `- ${e.name} : ${place ? 'le lieu' : 'celui'} de <IMAGE_${first + people.length + things.indexOf(e)}>${e.description ? ` ; ${e.description}` : ''}.`)] : [];
      }),
      action && `ACTION : ${action}`,
      camera && `CAMÉRA : ${camera}`,
      looks[series.look] && `LUMIÈRE ET COULEURS : ${looks[series.look]}`,
      talk ? 'DIALOGUES (en français, mot pour mot, dans cet ordre, une seule personne parle à la fois) :' : 'DIALOGUES : aucun. Personne ne parle.',
      ...lines.map((l, i) => `${i + 1}. ${who.get(l.who).name} (${who.get(l.who).audio}) : « ${l.text} »`),
      `SON : ambiance naturelle du lieu ; aucune musique, aucun narrateur, aucune ${talk ? 'autre ' : ''}voix, aucun texte à l’écran.`,
    ].filter(Boolean).join('\n');
  }

  async function episode({ id, cast, elements, subject, decor, action, camera, lines, duration, resolution, scene }) {
    const series = find(id), people = casting(series, cast), things = props(series, elements);
    duration = Number(duration);
    const limit = LIMITS[duration];
    if (!limit) throw fail('Durée : 10 ou 15 secondes.');
    if (!Object.hasOwn(RATES, resolution)) throw fail('Qualité : 720p ou 480p.');
    const inCast = new Set(people.map(c => c.id));
    const spoken = (Array.isArray(lines) ? lines : []).map(l => ({ who: l?.who, text: short(l?.text, 200) })).filter(l => l.text);
    if (!spoken.length && !short(action, 400)) throw fail('Décrivez l’action ou écrivez une réplique.');
    if (!people.length && !things.length && !scene) throw fail('Choisissez un personnage, une photo de référence ou une photo de départ.');
    if (spoken.some(l => !inCast.has(l.who))) throw fail('Une réplique est attribuée à un personnage absent de l’épisode.');
    if (spoken.length > limit.lines) throw fail(`${limit.lines} répliques au plus pour ${duration} secondes.`);
    const total = spoken.reduce((s, l) => s + words(l.text), 0);
    if (total > limit.words) throw fail(`Dialogue trop long pour ${duration} secondes : ${total} mots, ${limit.words} au plus. Il serait coupé ou déformé.`);
    if (scene) decode(scene);
    const script = { subject: String(subject || '').trim().slice(0, 1500), decor: short(decor, 300), action: short(action, 400), camera: short(camera, 200), lines: spoken };
    const prompt = compose(series, people, things, script, !!scene);
    if (prompt.length + rules.length + 2 > promptMax) throw fail('Script trop long : raccourcissez les consignes, les fiches des personnages ou l’action.');
    const price = Math.round((duration * RATES[resolution] + (people.length + things.length + (scene ? 1 : 0)) * IMAGE_FEE) * 100) / 100;
    comptes.budget(price);
    if (spent() + price > cap() + 1e-9) throw capFail();

    const job = { id: Date.now().toString(36), day: today(), ...comptes.mark(), prompt, duration, resolution, aspect: series.aspect, hasImage: true,
      cost: key ? price : 0, status: 'en cours', simulation: !key, serieId: series.id, serie: series.title, unit: UNITS[series.kind], episode: series.count + 1,
      script: { ...script, cast: people.map(c => c.id), elements: things.map(e => e.id) } };
    const references = [...people, ...things].map(x => ({ url: asDataUrl(photoPath(series, x.photo)) }));
    jobs.unshift(job); saveJobs(); // réservé avant l'appel pour que le plafond tienne
    if (!key) { job.status = 'simulé'; series.count++; save(); saveJobs(); return job; }
    try {
      const body = { model: MODEL, prompt: `${prompt}\n\n${rules}`, duration, resolution, aspect_ratio: series.aspect,
        ...(references.length && { reference_images: references }), ...(spoken.length && { reference_audios: people.map(c => ({ voice_id: c.voice })) }), ...(scene && { image: { url: scene } }) };
      job.requestId = (await xai('/videos/generations', body, 180000)).request_id;
    } catch (e) {
      job.status = 'échec'; job.error = e.message;
      if (/code 4\d\d/.test(e.message)) job.cost = 0;
      if (/code 429/.test(e.message)) job.deleted = true;
      saveJobs(); throw fail(e.message, 502);
    }
    series.count++; save(); saveJobs(); return job;
  }

  // écoute d'une voix : un seul échantillon par voix, gardé sur le serveur
  async function sample({ voice }) {
    if (!Object.hasOwn(VOICES, voice)) throw fail('Voix inconnue.');
    const file = path.join(folder, `voix-${voice}.mp3`);
    if (!fs.existsSync(file)) {
      if (!key) throw fail('Clé Grok absente : voix impossible.');
      const r = await fetch(base + '/tts', { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: SAMPLE, voice_id: voice, language: 'fr' }), signal: AbortSignal.timeout(60000) });
      if (!r.ok) { console.error('Écoute de voix', r.status, (await r.text()).slice(0, 300)); throw fail('Cette voix ne peut pas être écoutée pour le moment.', 502); }
      fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
    }
    return { audio: `data:audio/mpeg;base64,${fs.readFileSync(file).toString('base64')}` };
  }

  // fichier demandé par le navigateur : seulement la photo d'un personnage de ses propres séries
  function photo(id, file) {
    const series = list.find(s => s.id === id && !s.deleted && comptes.mine(s));
    return series && [...series.characters, ...(series.elements || [])].some(x => x.photo === file) ? photoPath(series, file) : null;
  }

  return { list, folder, save, record, drop, addElement, dropElement, write, episode, sample, photo, info: { rates: RATES, imageFee: IMAGE_FEE, limits: LIMITS } };
};
