// Montage intelligent : import de vidéos, sons et images, puis assemblage par ffmpeg.
// Les plans sont préparés un par un et les transitions calculées deux à deux : la mémoire reste basse sur un petit serveur.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const FPS = 25, SPF = 48000 / FPS; // échantillons audio par image
const MAX_UPLOAD = 250e6, MAX_TOTAL = (Number(process.env.MEDIA_MAX_MB) || 300) * 1e6;
const MAX_SECONDS = 600;
// peu de mémoire : le serveur n'a que 512 Mo (un fil de décodage, peu d'images d'avance à l'encodage)
const LOW = ['-x264-params', 'rc-lookahead=10:sync-lookahead=0'], ONE = ['-threads', '1'], CALM = ['-filter_threads', '1', '-filter_complex_threads', '1'];
const SIZES = { '16:9': [1280, 720], '9:16': [720, 1280], '1:1': [720, 720], '4:5': [720, 900] };
const TRANSITIONS = { fondu: 'fade', noir: 'fadeblack', blanc: 'fadewhite', flou: 'hblur', glisse: 'slideleft', volet: 'wipeleft', cercle: 'circleopen', dissolution: 'dissolve', zoom: 'zoomin' };
const FILTERS = {
  cinema: 'eq=contrast=1.08:saturation=0.92,colorbalance=bs=.06:bm=-.03:rh=.06', noir: 'hue=s=0,eq=contrast=1.1', chaud: 'colorbalance=rm=.08:bm=-.08',
  froid: 'colorbalance=bm=.08:rm=-.06', vif: 'eq=saturation=1.35:contrast=1.06', vintage: 'curves=preset=vintage',
};
const CORNERS = { 'haut-gauche': ['M', 'M'], 'haut-droite': ['W-w-M', 'M'], 'bas-gauche': ['M', 'H-h-M'], 'bas-droite': ['W-w-M', 'H-h-M'], centre: ['(W-w)/2', '(H-h)/2'] };
const SPLITS = ['gauche', 'droite', 'haut', 'bas'];
const SIZES_PIP = { petit: 0.28, moyen: 0.4, grand: 0.56 };

const num = (v, min, max, fallback) => { const n = v === undefined || v === null || v === '' ? fallback : Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback; };
// volumes en pourcentage (100 = dosage automatique)
const gain = (v, max) => num(v, 0, max, 100) / 100;
const t3 = v => Number(v).toFixed(3);

// le format est reconnu à ses premiers octets et imposé à ffmpeg : un fichier ne peut pas se faire passer pour une liste d'autres fichiers
function demuxer(head) {
  const at = (from, text) => head.toString('latin1', from, from + text.length) === text;
  if (at(4, 'ftyp')) return /^(heic|heix|mif1|msf1|avif)/.test(head.toString('latin1', 8, 12)) ? 'heic' : 'mov';
  if (at(4, 'moov') || at(4, 'mdat') || at(4, 'wide')) return 'mov';
  if (head.readUInt32BE(0) === 0x1a45dfa3) return 'matroska';
  if (at(0, 'OggS')) return 'ogg';
  if (at(0, 'fLaC')) return 'flac';
  if (at(0, '#!AMR')) return 'amr';
  if (at(0, 'RIFF')) return at(8, 'WAVE') ? 'wav' : at(8, 'AVI ') ? 'avi' : at(8, 'WEBP') ? 'webp_pipe' : null;
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpeg_pipe';
  if (head.readUInt32BE(0) === 0x89504e47) return 'png_pipe';
  if (head[0] === 0xff && (head[1] & 0xf6) === 0xf0) return 'aac';
  if (at(0, 'ID3') || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0)) return 'mp3';
  return null;
}

module.exports = function montage(ctx) {
  const { FFMPEG, HAS_FFMPEG, ffmpeg, fail, clean, today, store, filmStore, films, makePoster } = ctx;
  const mediaStore = store('importes'), media = mediaStore.list;
  for (const m of media) if (m.status === 'en cours') { m.status = 'échec'; m.error = 'Préparation interrompue : importez à nouveau ce fichier.'; }

  const describe = (file, format) => new Promise(resolve => execFile(FFMPEG, ['-hide_banner', '-protocol_whitelist', 'file', ...(format ? ['-f', format] : []), '-i', file], (err, out, log) => {
    const d = String(log).match(/Duration: (\d+):(\d+):([\d.]+)/), size = String(log).match(/Video:.*?, (\d{2,5})x(\d{2,5})/);
    resolve({ video: /Stream #.*Video:/.test(log), audio: /Stream #.*Audio:/.test(log), duration: d ? d[1] * 3600 + d[2] * 60 + Number(d[3]) : 0, width: size ? Number(size[1]) : 0, height: size ? Number(size[2]) : 0 });
  }));

  // ---------- import ----------
  const used = (keepOnly = () => true) => media.reduce((s, m) => s + (m.deleted || !keepOnly(m) ? 0 : m.bytes || 0), 0);
  // un client a sa propre part de la place, pour qu'aucun ne remplisse le disque à lui seul
  let clientQuota = null; // Mo, fixé depuis le tableau de bord
  const setClientQuota = mo => { clientQuota = mo; };
  const clientTotal = () => Math.min(MAX_TOTAL, (clientQuota ?? (Number(process.env.MEDIA_CLIENT_MAX_MB) || 100)) * 1e6);
  const usage = () => ctx.paying() ? { used: used(ctx.mine), max: clientTotal() } : { used: used(), max: MAX_TOTAL };
  let queue = Promise.resolve(); // une seule tâche lourde à la fois (préparation d'un import ou montage)
  const later = task => { queue = queue.then(task).catch(e => console.error('Montage', e.message)); };

  async function prepare(item, raw, format) {
    try {
      const source = [...CALM, ...ONE, '-protocol_whitelist', 'file', '-f', format, '-i', raw];
      const info = await describe(raw, format);
      let file;
      if (item.kind === 'video') {
        if (!info.video) throw new Error('Ce fichier ne contient pas de vidéo.');
        file = `media-${item.id}.mp4`;
        await ffmpeg([...source, '-map', '0:v:0', '-map', '0:a:0?', '-t', String(MAX_SECONDS), '-vf', `scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,fps=${FPS}`,
          '-c:v', 'libx264', '-profile:v', 'main', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', ...LOW, '-threads', '2', '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '160k', '-map_metadata', '-1', '-movflags', '+faststart', path.join(mediaStore.folder, file)]);
      } else if (item.kind === 'audio') {
        if (!info.audio) throw new Error('Ce fichier ne contient pas de son.');
        file = `media-${item.id}.m4a`;
        await ffmpeg([...source, '-map', '0:a:0', '-t', '900', '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '192k', '-map_metadata', '-1', '-movflags', '+faststart', path.join(mediaStore.folder, file)]);
      } else {
        const png = format === 'png_pipe' || format === 'webp_pipe'; // la transparence est gardée (logos)
        file = `media-${item.id}.${png ? 'png' : 'jpg'}`;
        await ffmpeg([...source, '-frames:v', '1', '-vf', "scale='min(1920,iw)':'min(1920,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2", '-map_metadata', '-1', ...(png ? [] : ['-q:v', '3']), path.join(mediaStore.folder, file)]);
      }
      if (item.deleted) return fs.rmSync(path.join(mediaStore.folder, file), { force: true });
      item.file = file; item.bytes = fs.statSync(path.join(mediaStore.folder, file)).size;
      if (item.kind !== 'image') item.duration = Math.round((await describe(path.join(mediaStore.folder, file))).duration * 10) / 10;
      if (item.kind === 'video') await makePoster(mediaStore.folder, item);
      item.status = 'prêt';
    } catch (e) { item.status = 'échec'; item.error = e.message.startsWith('Montage impossible') ? 'Ce fichier n’a pas pu être lu.' : e.message; }
    finally { fs.rmSync(raw, { force: true }); mediaStore.save(); }
  }

  async function upload(req) {
    if (!HAS_FFMPEG) throw fail('Outil de montage (ffmpeg) absent du serveur.');
    const kind = req.headers['x-media-type'];
    if (!['video', 'audio', 'image'].includes(kind)) throw fail('Type de fichier inconnu.');
    let name; try { name = clean(decodeURIComponent(req.headers['x-nom'] || ''), 80); } catch { name = ''; }
    const mine = usage();
    const full = () => fail(`Espace d’import plein (${mine.max / 1e6} Mo) : supprimez d’anciens imports.`, 413);
    if (used() >= MAX_TOTAL || mine.used >= mine.max) throw full();
    if (Number(req.headers['content-length']) > MAX_UPLOAD) throw fail('Fichier trop gros (250 Mo au plus).', 413);
    const id = Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36);
    const raw = path.join(os.tmpdir(), `fidelia-import-${id}`);
    try {
      await new Promise((resolve, reject) => {
        const out = fs.createWriteStream(raw);
        let size = 0;
        req.on('data', c => { size += c.length; if (size > MAX_UPLOAD) { reject(fail('Fichier trop gros (250 Mo au plus).', 413)); req.destroy(); } });
        req.on('aborted', () => reject(fail('Envoi interrompu.')));
        out.on('error', reject); out.on('finish', resolve);
        req.pipe(out);
      });
      const head = Buffer.alloc(16), fd = fs.openSync(raw, 'r');
      fs.readSync(fd, head, 0, 16, 0); fs.closeSync(fd);
      const format = demuxer(head);
      if (format === 'heic') throw fail('Photo HEIC non prise en charge : enregistrez-la en JPEG.');
      if (!format || (kind === 'image') !== format.endsWith('_pipe')) throw fail('Format de fichier non reconnu (MP4, MOV, WebM, MP3, M4A, AAC, WAV, OGG, JPEG, PNG).');
      const item = { id, ...ctx.mark(), kind, name: name || `Import ${media.length + 1}`, status: 'en cours', bytes: fs.statSync(raw).size };
      media.unshift(item); mediaStore.save();
      later(() => prepare(item, raw, format));
      return item;
    } catch (e) { fs.rmSync(raw, { force: true }); throw e; }
  }

  function removeMedia({ id }) {
    const item = media.find(m => m.id === id && !m.deleted && ctx.mine(m));
    if (!item) throw fail('Élément inconnu.', 404);
    for (const f of [item.file, item.poster]) if (f) fs.rmSync(path.join(mediaStore.folder, f), { force: true });
    item.deleted = true; delete item.file; delete item.poster; mediaStore.save();
    return { ok: true };
  }

  // ---------- recherche des fichiers ----------
  function resolve(ref, types) {
    const { kind, id, name } = ref || {};
    let found = null;
    if (kind === 'video') { const j = ctx.jobs().find(x => x.id === id && ctx.mine(x) && !x.deleted && x.file); if (j) found = { file: path.join(ctx.VIDEOS, j.file), type: 'video' }; }
    else if (kind === 'photo') { const p = ctx.photos().find(x => x.id === id && ctx.mine(x) && !x.deleted); if (p && [p.original, ...p.files.map(f => f.file)].includes(name)) found = { file: path.join(ctx.PHOTOS, p.id, name), type: 'image' }; }
    else if (kind === 'import') { const m = media.find(x => x.id === id && ctx.mine(x) && !x.deleted && x.status === 'prêt'); if (m) found = { file: path.join(mediaStore.folder, m.file), type: m.kind }; }
    else if (kind === 'song') { const s = ctx.songs.find(x => x.id === id && ctx.mine(x) && !x.deleted && x.file); if (s) found = { file: path.join(ctx.songFolder, s.file), type: 'audio' }; }
    else if (kind === 'film') { const f = films.find(x => x.id === id && ctx.mine(x) && !x.deleted && x.file); if (f) found = { file: path.join(filmStore.folder, f.file), type: 'video' }; }
    else if (kind === 'voice') { const v = ctx.voices.find(x => x.id === id && ctx.mine(x) && !x.deleted && x.file); if (v) found = { file: path.join(ctx.voiceFolder, v.file), type: 'audio' }; }
    if (!found || !types.includes(found.type)) throw fail('Un élément choisi n’existe plus.');
    return found;
  }

  // ---------- réglages reçus : tout est borné ou choisi dans une liste ----------
  const list = (v, max, what) => { const a = Array.isArray(v) ? v : []; if (a.length > max) throw fail(`${what} : ${max} au plus.`); return a; };

  function settings(body) {
    const clips = list(body.clips, 60, 'Plans');
    if (!clips.length) throw fail('Choisissez de 1 à 60 plans.');
    const t = body.transition || {};
    const [w, h] = SIZES[body.aspect] || SIZES['16:9'], k = body.quality === '1080' ? 1.5 : 1;
    const o = {
      w: w * k, h: h * k, seconds: num(body.seconds, 1, 30, 6), ambiance: !!body.ambiance,
      voiceGain: gain(body.volumes?.voice, 200), musicGain: gain(body.volumes?.music, 300), clipGain: gain(body.volumes?.clips, 200),
      transition: { type: Object.hasOwn(TRANSITIONS, t.type) ? t.type : 'coupe', frames: Math.round(num(t.duration, 0.2, 2, 0.5) * FPS) },
      fadeStart: !!body.fadeStart, fadeEnd: !!body.fadeEnd, normalize: !!body.normalize, duck: !!body.duck,
      musicIn: num(body.musicFade?.in, 0, 15, 1.5), musicOut: num(body.musicFade?.out, 0, 15, 3),
      voice: body.voice ? resolve({ kind: 'voice', id: body.voice }, ['audio']).file : null,
      music: body.music ? resolve({ kind: 'song', id: body.music }, ['audio']).file : null,
    };
    o.clips = clips.map(c => {
      const source = resolve(c, ['video', 'image']);
      return { ...source, start: num(c.start, 0, MAX_SECONDS, 0), end: num(c.end, 0, MAX_SECONDS, 0), speed: num(c.speed, 0.25, 4, 1),
        length: num(c.length, 1, 60, 0), fit: ['fill', 'blur', 'bars'].includes(c.fit) ? c.fit : 'fill', filter: Object.hasOwn(FILTERS, c.filter) ? c.filter : null,
        rotate: [90, 180, 270].includes(Number(c.rotate)) ? Number(c.rotate) : 0, mirror: !!c.mirror, stabilize: !!c.stabilize, enhance: !!c.enhance,
        zoom: !!c.zoom, volume: gain(c.volume, 300), mute: !!c.mute, denoise: !!c.denoise, clarity: !!c.clarity, silences: !!c.silences,
        fadeIn: num(c.fadeIn, 0, 10, 0), fadeOut: num(c.fadeOut, 0, 10, 0),
        transition: c.transition === 'coupe' || Object.hasOwn(TRANSITIONS, c.transition) ? c.transition : null };
    });
    o.overlays = list(body.overlays, 4, 'Superpositions').map(v => {
      const source = resolve(v, ['video', 'image']);
      return { ...source, position: Object.hasOwn(CORNERS, v.position) || SPLITS.includes(v.position) || v.position === 'fondu' ? v.position : 'bas-droite',
        size: SIZES_PIP[v.size] || SIZES_PIP.moyen, at: num(v.at, 0, MAX_SECONDS, 0), from: num(v.from, 0, MAX_SECONDS, 0), duration: num(v.duration, 0.5, MAX_SECONDS, 5),
        sound: !!v.sound, chroma: !!v.chroma };
    });
    o.texts = list(body.texts, 20, 'Textes').map(x => {
      const m = String(x?.image || '').match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
      const data = m && Buffer.from(m[1], 'base64');
      if (!data || data.length < 24 || data.readUInt32BE(0) !== 0x89504e47 || data.length > 3e6) throw fail('Un texte n’a pas pu être lu.');
      return { data, at: num(x.at, 0, MAX_SECONDS, 0), duration: num(x.duration, 0.5, MAX_SECONDS, 4) };
    });
    o.tracks = list(body.tracks, 6, 'Pistes audio').map(x => ({ ...resolve(x, ['audio']), at: num(x.at, 0, MAX_SECONDS, 0), from: num(x.from, 0, 900, 0),
      volume: gain(x.volume, 300), fadeIn: num(x.fadeIn, 0, 15, 0), fadeOut: num(x.fadeOut, 0, 15, 0), loop: !!x.loop, duck: !!x.duck,
      denoise: !!x.denoise, normalize: !!x.normalize, clarity: !!x.clarity, echo: !!x.echo }));
    return o;
  }

  // ---------- préparation d'un plan : image (sans son) et son (WAV), à la même durée exacte ----------
  const DENOISE = 'afftdn=nr=14:nf=-30', CLARITY = 'highpass=f=80,equalizer=f=3000:t=q:w=1:g=3,acompressor=threshold=-20dB:ratio=3:makeup=2';
  const tempo = speed => { const chain = []; let s = speed; while (s < 0.5) { chain.push('atempo=0.5'); s /= 0.5; } while (s > 2) { chain.push('atempo=2'); s /= 2; } if (Math.abs(s - 1) > 0.001) chain.push(`atempo=${t3(s)}`); return chain; };
  const INTER = ['-r', String(FPS), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '17', '-pix_fmt', 'yuv420p', ...LOW, '-threads', '2', '-an'];

  async function speech(file, start, length) { // les passages à garder quand on retire les silences
    const log = await ffmpeg(['-protocol_whitelist', 'file', '-ss', t3(start), '-t', t3(length), '-i', file, '-vn', '-af', 'silencedetect=noise=-35dB:d=0.6', '-f', 'null', '-']);
    const quiet = [];
    for (const m of String(log).matchAll(/silence_(start|end): (-?[\d.]+)/g)) if (m[1] === 'start') quiet.push([Math.max(0, Number(m[2])), length]); else if (quiet.length) quiet.at(-1)[1] = Number(m[2]);
    const keep = [];
    let from = 0;
    for (const [a, b] of quiet) { if (a + 0.15 - from > 0.3) keep.push([from, a + 0.15]); from = Math.max(from, b - 0.15); }
    if (length - from > 0.3) keep.push([from, length]);
    return keep.length && quiet.length ? keep.slice(0, 80) : null;
  }

  async function prepareClip(clip, o, out, wav) {
    const { w, h } = o;
    const fit = clip.fit === 'blur' ? `split[x][y];[x]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},boxblur=20:2[bg];[y]scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2`
      : clip.fit === 'bars' ? `scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`
        : `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}`;
    const turn = [clip.rotate === 90 && 'transpose=1', clip.rotate === 180 && 'hflip,vflip', clip.rotate === 270 && 'transpose=2', clip.mirror && 'hflip'].filter(Boolean);
    const look = [clip.enhance && 'eq=contrast=1.05:saturation=1.1,unsharp=5:5:0.7', clip.filter && FILTERS[clip.filter], 'setsar=1'].filter(Boolean);
    let sound = null, frames;
    if (clip.type === 'image') {
      const seconds = clip.length || o.seconds, n = Math.round(seconds * FPS);
      const zoom = `scale=${w * 2}:${h * 2}:force_original_aspect_ratio=increase,crop=${w * 2}:${h * 2},zoompan=z='1+0.12*on/${n}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${n}:s=${w}x${h}:fps=${FPS}`;
      const still = clip.fit === 'fill' ? zoom : `${fit},zoompan=z=1:d=${n}:s=${w}x${h}:fps=${FPS}`;
      await ffmpeg([...CALM, '-protocol_whitelist', 'file', '-i', clip.file, '-filter_complex', `[0:v]${[...turn, still, ...look].join(',')}[v]`, '-map', '[v]', '-frames:v', String(n), ...INTER, out]);
      frames = n;
    } else {
      const info = await describe(clip.file);
      const start = Math.min(clip.start, Math.max(0, info.duration - 0.2));
      const end = clip.end > start + 0.2 ? Math.min(clip.end, info.duration) : info.duration;
      const length = end - start;
      const keep = clip.silences && info.audio ? await speech(clip.file, start, length) : null;
      const between = keep && keep.map(([a, b]) => `between(t,${t3(a)},${t3(b)})`).join('+');
      const seek = [...ONE, '-protocol_whitelist', 'file', '-ss', t3(start), '-t', t3(length), '-i', clip.file];
      const video = [clip.stabilize && 'deshake', ...turn, fit,
        clip.zoom && `scale=w='trunc(${w}*(1+0.12*min(t/${t3(length)},1))/2)*2':h=-2:eval=frame,crop=${w}:${h}`,
        ...look, `fps=${FPS}`, between && `select='${between}',setpts=N/(${FPS}*TB)`,
        clip.speed !== 1 && `setpts=(PTS-STARTPTS)/${t3(clip.speed)},fps=${FPS}`].filter(Boolean);
      await ffmpeg([...CALM, ...seek, '-filter_complex', `[0:v]${video.join(',')}[v]`, '-map', '[v]', ...INTER, out]);
      frames = Math.max(1, Math.round((await describe(out)).duration * FPS));
      if (info.audio && o.ambiance && !clip.mute) {
        const d = frames / FPS, fadeIn = Math.min(clip.fadeIn || 0.15, d / 2), fadeOut = Math.min(clip.fadeOut || 0.2, d / 2);
        const level = (o.voice ? 0.25 : 1) * o.clipGain * clip.volume; // le son des vidéos n'est baissé que sous une narration
        sound = [...seek, '-map', '0:a:0', '-af', ['aresample=48000', between && `aselect='${between}',asetpts=N/SR/TB`, ...tempo(clip.speed),
          clip.denoise && DENOISE, clip.clarity && CLARITY, `volume=${t3(level)}`, level > 1 && 'alimiter=limit=0.95',
          `afade=t=in:d=${t3(fadeIn)}`, `afade=t=out:st=${t3(d - fadeOut)}:d=${t3(fadeOut)}`, 'apad', `atrim=end_sample=${frames * SPF}`].filter(Boolean).join(',')];
      }
    }
    await ffmpeg([...(sound || ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-af', `atrim=end_sample=${frames * SPF}`]), '-ac', '2', '-ar', '48000', '-c:a', 'pcm_s16le', wav]);
    return { frames, sound: !!sound };
  }

  // ---------- assemblage ----------
  async function assemble(film, o) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fidelia-film-'));
    const at = name => path.join(tmp, name);
    // avancement en % : il ne recule jamais et n'atteint 100 qu'une fois le film prêt
    const advance = percent => { film.percent = Math.max(film.percent || 0, Math.min(99, Math.round(percent))); };
    const between = (from, to, length) => time => advance(from + (to - from) * Math.min(1, time / length));
    const step = (text, percent) => { film.progress = `en cours : ${text}`; advance(percent); filmStore.save(); };
    const FINAL = ['-r', String(FPS), '-c:v', 'libx264', '-profile:v', 'main', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', ...LOW, '-threads', '2', '-an'];
    try {
      const shots = [];
      let anySound = false, seconds = 0;
      for (const [i, clip] of o.clips.entries()) {
        step(`plan ${i + 1} sur ${o.clips.length}`, 2 + 43 * i / o.clips.length);
        const shot = await prepareClip(clip, o, at(`c${i}.mp4`), at(`c${i}.wav`));
        shots.push(shot); anySound ||= shot.sound; seconds += shot.frames / FPS;
        if (seconds > MAX_SECONDS + 30) throw new Error('Film trop long : 10 minutes au plus.');
      }
      // images partagées entre deux plans voisins
      const cross = shots.slice(0, -1).map((shot, i) => {
        const type = o.clips[i].transition || o.transition.type;
        const frames = type === 'coupe' ? 0 : Math.min(o.transition.frames, Math.floor((shot.frames - 1) / 2), Math.floor((shots[i + 1].frames - 1) / 2));
        return { type, frames: Math.max(0, frames) };
      });
      step('transitions', 45);
      const pictures = [], sounds = [];
      let total = 0;
      for (const [i, shot] of shots.entries()) {
        advance(45 + 20 * i / shots.length);
        const head = cross[i - 1]?.frames || 0, tail = cross[i]?.frames || 0, body = shot.frames - head - tail;
        await ffmpeg([...CALM, ...ONE, '-i', at(`c${i}.mp4`), '-vf', `trim=start_frame=${head}:end_frame=${shot.frames - tail},setpts=PTS-STARTPTS`, '-frames:v', String(body), ...FINAL, at(`p${i}.mp4`)]);
        await ffmpeg(['-i', at(`c${i}.wav`), '-af', `atrim=start_sample=${head * SPF}:end_sample=${(shot.frames - tail) * SPF},asetpts=PTS-STARTPTS`, '-c:a', 'pcm_s16le', at(`s${i}.wav`)]);
        pictures.push(`p${i}.mp4`); sounds.push(`s${i}.wav`); total += body;
        if (tail) {
          const from = shot.frames - tail, d = t3(tail / FPS);
          const join = effect => ffmpeg([...CALM, ...ONE, '-i', at(`c${i}.mp4`), ...ONE, '-i', at(`c${i + 1}.mp4`), '-filter_complex',
            `[0:v]trim=start_frame=${from},setpts=PTS-STARTPTS,fps=${FPS},settb=AVTB[a];[1:v]trim=end_frame=${tail},setpts=PTS-STARTPTS,fps=${FPS},settb=AVTB[b];[a][b]xfade=transition=${effect}:duration=${d}:offset=0[v]`,
            '-map', '[v]', '-frames:v', String(tail), ...FINAL, at(`t${i}.mp4`)]);
          const effect = TRANSITIONS[cross[i].type];
          await join(effect).catch(e => (effect === 'fade' ? Promise.reject(e) : join('fade'))); // effet inconnu d'un ffmpeg ancien
          await ffmpeg(['-i', at(`c${i}.wav`), '-i', at(`c${i + 1}.wav`), '-filter_complex',
            `[0:a]atrim=start_sample=${from * SPF},asetpts=PTS-STARTPTS,afade=t=out:d=${d}[x];[1:a]atrim=end_sample=${tail * SPF},afade=t=in:d=${d}[y];[x][y]amix=inputs=2:duration=first:normalize=0[a]`,
            '-map', '[a]', '-c:a', 'pcm_s16le', at(`x${i}.wav`)]);
          pictures.push(`t${i}.mp4`); sounds.push(`x${i}.wav`); total += tail;
        }
        fs.rmSync(at(`c${i - 1}.mp4`), { force: true }); // libère la place au fil de l'eau
      }
      total /= FPS;
      const join = async (files, out) => { fs.writeFileSync(at('liste.txt'), files.map(f => `file '${f}'`).join('\n')); await ffmpeg(['-f', 'concat', '-safe', '0', '-i', at('liste.txt'), '-c', 'copy', at(out)]); };
      await join(pictures, 'joint.mp4');
      await join(sounds, 'plans.wav');

      // superpositions, textes et fondus du film : une seule passe d'image
      let picture = at('joint.mp4');
      const overlays = o.overlays.filter(v => v.at < total);
      const texts = o.texts.filter(x => x.at < total);
      if (overlays.length || texts.length || o.fadeStart || o.fadeEnd) {
        step('textes et effets', 65);
        const inputs = [...CALM, ...ONE, '-i', picture], filters = [];
        let base = '[0:v]', n = 1, label = 0;
        const next = () => `[b${++label}]`;
        const { w, h } = o, margin = Math.round(Math.min(w, h) * 0.04);
        for (const v of overlays) {
          const length = Math.min(v.duration, total - v.at), end = v.at + length, when = `enable='between(t,${t3(v.at)},${t3(end)})'`;
          inputs.push(...ONE, '-protocol_whitelist', 'file', ...(v.type === 'image' ? ['-loop', '1', '-framerate', String(FPS)] : ['-ss', t3(v.from)]), '-t', t3(length), '-i', v.file);
          const split = SPLITS.includes(v.position), side = v.position === 'gauche' || v.position === 'droite';
          const box = split ? [side ? w / 2 : w, side ? h : h / 2] : v.position === 'fondu' ? [w, h] : null;
          // une incrustation tient dans un cadre : une vidéo verticale ne dépasse pas d'un film horizontal
          const shape = box ? `scale=${box[0]}:${box[1]}:force_original_aspect_ratio=increase,crop=${box[0]}:${box[1]}`
            : `scale=${Math.round(w * v.size / 2) * 2}:${Math.round(h * Math.min(0.9, v.size * 1.5) / 2) * 2}:force_original_aspect_ratio=decrease:force_divisible_by=2`;
          filters.push(`[${n}:v]fps=${FPS},${shape},setsar=1,format=yuva420p${v.chroma ? ',chromakey=0x00d000:0.22:0.08' : ''}${v.position === 'fondu' ? ',colorchannelmixer=aa=0.5' : ''},setpts=PTS-STARTPTS+${t3(v.at)}/TB[o${n}]`);
          let x = '0', y = '0';
          if (split) { // côte à côte : le plan principal est recadré au centre et glisse dans l'autre moitié
            const [bw, bh] = box, other = { gauche: [w / 2, 0], droite: [0, 0], haut: [0, h / 2], bas: [0, 0] }[v.position];
            const mine = { gauche: [0, 0], droite: [w / 2, 0], haut: [0, 0], bas: [0, h / 2] }[v.position];
            const a = next(), b = next(), half = next(), moved = next();
            filters.push(`${base}split${a}${b}`, `${b}crop=${bw}:${bh}:(iw-${bw})/2:(ih-${bh})/2${half}`, `${a}${half}overlay=${other[0]}:${other[1]}:${when}${moved}`);
            base = moved; [x, y] = mine;
          } else if (!box) [x, y] = CORNERS[v.position].map(c => c.replace(/M/g, String(margin)));
          const out = next();
          filters.push(`${base}[o${n}]overlay=x=${x}:y=${y}:eof_action=pass:${when}${out}`);
          base = out; n++;
        }
        for (const [i, x] of texts.entries()) {
          const length = Math.min(x.duration, total - x.at), fade = t3(Math.min(0.4, length / 3));
          fs.writeFileSync(at(`texte${i}.png`), x.data);
          inputs.push(...ONE, '-protocol_whitelist', 'file', '-f', 'image2', '-loop', '1', '-framerate', String(FPS), '-t', t3(length), '-i', at(`texte${i}.png`));
          const out = next();
          filters.push(`[${n}:v]scale=${w}:${h},format=rgba,fade=t=in:d=${fade}:alpha=1,fade=t=out:st=${t3(length - fade)}:d=${fade}:alpha=1,setpts=PTS-STARTPTS+${t3(x.at)}/TB[t${n}]`,
            `${base}[t${n}]overlay=0:0:eof_action=pass:enable='between(t,${t3(x.at)},${t3(x.at + length)})'${out}`);
          base = out; n++;
        }
        const fades = [o.fadeStart && 'fade=t=in:d=1', o.fadeEnd && `fade=t=out:st=${t3(Math.max(0, total - 1))}:d=1`].filter(Boolean);
        filters.push(`${base}${fades.length ? fades.join(',') : 'null'}[v]`);
        await ffmpeg([...inputs, '-filter_complex', filters.join(';'), '-map', '[v]', '-t', t3(total), ...FINAL, at('habille.mp4')], between(65, 92, total));
        picture = at('habille.mp4');
      }

      // mixage
      step('son', picture === at('joint.mp4') ? 70 : 92);
      const inputs = ['-i', picture, '-i', at('plans.wav')], filters = [], mix = [], ducked = [], keys = [];
      const FORMAT = 'aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo';
      let n = 2;
      const add = (input, chain, duck) => { inputs.push(...input); const tag = `[m${n}]`; filters.push(`[${n}:a]${[FORMAT, ...chain, 'apad'].join(',')}${tag}`); (duck ? ducked : mix).push(tag); n++; return tag; };
      filters.push(`[1:a]${FORMAT}[clips]`); keys.push('[clips]');
      if (o.voice) {
        const d = (await describe(o.voice)).duration;
        if (d > total + 0.5) film.note = `La narration dépasse l'image de ${Math.round(d - total)} s : ajoutez des plans.`;
        keys.push(add(['-i', o.voice], [`volume=${t3(o.voiceGain)}`]));
      }
      if (o.music) {
        const base = o.duck ? 0.7 : o.voice ? 0.18 : anySound ? 0.22 : 0.8;
        add(['-stream_loop', '-1', '-i', o.music], [`volume=${t3(base * o.musicGain)}`, o.musicIn && `afade=t=in:d=${t3(Math.min(o.musicIn, total / 2))}`,
          o.musicOut && `afade=t=out:st=${t3(Math.max(0, total - o.musicOut))}:d=${t3(o.musicOut)}`].filter(Boolean), o.duck);
      }
      for (const v of overlays) {
        if (!v.sound || v.type !== 'video' || !(await describe(v.file)).audio) continue;
        const length = Math.min(v.duration, total - v.at);
        add(['-protocol_whitelist', 'file', '-ss', t3(v.from), '-t', t3(length), '-i', v.file], [`afade=t=in:d=0.2`, `adelay=${Math.round(v.at * 1000)}:all=1`]);
      }
      for (const x of o.tracks) {
        if (x.at >= total) continue;
        const full = (await describe(x.file)).duration;
        const from = Math.min(x.from, Math.max(0, full - 0.5)), length = x.loop ? total - x.at : Math.min(full - from, total - x.at);
        add([...(x.loop ? ['-stream_loop', '-1'] : []), '-protocol_whitelist', 'file', '-ss', t3(from), '-t', t3(length), '-i', x.file],
          [x.denoise && DENOISE, x.clarity && CLARITY, x.normalize && 'loudnorm=I=-16:TP=-1.5,aresample=48000', x.echo && 'aecho=0.8:0.7:70:0.3', `volume=${t3(x.volume)}`,
            `atrim=end=${t3(length)}`, x.fadeIn && `afade=t=in:d=${t3(Math.min(x.fadeIn, length / 2))}`, x.fadeOut && `afade=t=out:st=${t3(Math.max(0, length - x.fadeOut))}:d=${t3(Math.min(x.fadeOut, length))}`,
            `adelay=${Math.round(x.at * 1000)}:all=1`].filter(Boolean), x.duck);
      }
      // « baisser sous les voix » : la piste se retire quand on parle (son des vidéos ou narration)
      if (ducked.length) {
        const copies = keys.map((k, i) => { filters.push(`${k}asplit[k${i}][u${i}]`); return `[u${i}]`; });
        const heard = keys.map((k, i) => `[k${i}]`);
        filters.push(`${copies.join('')}amix=inputs=${copies.length}:duration=longest:normalize=0,apad,asplit=${ducked.length}${ducked.map((_, i) => `[s${i}]`).join('')}`);
        ducked.forEach((tag, i) => { filters.push(`${tag}[s${i}]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=500[d${i}]`); mix.push(`[d${i}]`); });
        mix.unshift(...heard);
      } else mix.unshift(...keys);
      const sources = [...new Set(mix)];
      const master = [o.normalize && 'loudnorm=I=-16:TP=-1.5,aresample=48000', 'alimiter=limit=0.95'].filter(Boolean).join(',');
      filters.push(`${sources.join('')}amix=inputs=${sources.length}:duration=first:normalize=0,${master}[a]`);
      const output = path.join(filmStore.folder, `film-${film.id}.mp4`);
      await ffmpeg([...inputs, '-filter_complex', filters.join(';'), '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-ar', '48000', '-b:a', '160k', '-t', t3(total), '-movflags', '+faststart', output], between(film.percent, 99, total));
      if (film.deleted) fs.rmSync(output, { force: true });
      else { film.file = `film-${film.id}.mp4`; film.duration = Math.round(total); film.size = Math.round(fs.statSync(output).size / 1e5) / 10; await makePoster(filmStore.folder, film); }
      film.status = 'prêt';
    } catch (e) { film.status = 'échec'; film.error = e.message; console.error('Montage', e.message); }
    delete film.progress; delete film.percent;
    fs.rmSync(tmp, { recursive: true, force: true });
    filmStore.save();
  }

  function newFilm(body) {
    if (!HAS_FFMPEG) throw fail('Outil de montage (ffmpeg) absent du serveur.');
    if (films.some(f => f.kind !== 'clip' && f.status === 'en cours' && !f.deleted)) throw fail('Un montage est déjà en cours.');
    const o = settings(body);
    const film = { id: Date.now().toString(36), day: today(), ...ctx.mark(), title: clean(body.title, 120) || 'Mon film', cost: 0, status: 'en cours' };
    films.unshift(film); filmStore.save();
    later(() => assemble(film, o));
    return film;
  }

  return { newFilm, upload, removeMedia, resolve, later, probe: file => describe(file), folder: mediaStore.folder, list: () => media.filter(m => !m.deleted), all: () => media, save: () => mediaStore.save(), usage, setClientQuota };
};
