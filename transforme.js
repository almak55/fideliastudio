// Transformer une vidéo : un extrait de 8 secondes au plus, retouché par l'IA vidéo selon un texte.
'use strict';
const fs = require('fs');
const path = require('path');

const MAX_SECONDS = 8; // le service accepte 8,7 s au plus
// $ par seconde : vidéo rendue + 0,01 pour la vidéo envoyée (tarifs xAI de décembre 2026)
const RATES = { '480p': 0.06, '720p': 0.08 };
const SHORT = { '480p': 480, '720p': 720 }, LONG = { '480p': 854, '720p': 1280 };
const STYLES = {
  dessin: 'Transforme toute la vidéo en dessin animé en couleurs, traits nets et aplats doux.',
  manga: 'Transforme toute la vidéo dans le style d’un film d’animation japonais, décors peints.',
  peinture: 'Transforme toute la vidéo en peinture à l’huile animée, touches de pinceau visibles.',
  cinema: 'Donne à la vidéo un rendu de film de cinéma : lumière chaude, contraste, couleurs riches.',
  noir: 'Transforme la vidéo en film noir : noir et blanc contrasté, ombres marquées.',
  nuit: 'Fais passer la scène de nuit, avec un éclairage réaliste.',
  neige: 'Ajoute un temps de neige réaliste dans le décor.',
};
const RULES = 'Garde les mêmes personnes avec leur visage et leur identité, les mêmes gestes, le même cadrage et le même rythme. Ne change que ce qui est demandé. Aucune nudité, rien de sexuel.';

module.exports = function transforme(ctx) {
  const { fail, editor, ffmpeg, jobs, save, comptes, xai, folder } = ctx;
  // un redémarrage pendant la préparation : rien n'a été envoyé, rien n'est compté
  for (const j of jobs()) if (j.transform && j.status === 'en cours' && !j.requestId) {
    j.status = 'échec'; j.error = 'Préparation interrompue : relancez la transformation.'; j.cost = 0; drop(j);
  }

  function drop(job) { // le son d'origine mis de côté
    if (job.sound) fs.rmSync(path.join(folder, job.sound), { force: true });
    delete job.sound;
  }

  async function start({ source, from, prompt, style, quality, keepSound, consent }) {
    const asked = String(prompt || '').trim().slice(0, 1500);
    if (style && !Object.hasOwn(STYLES, style)) throw fail('Style inconnu.');
    if (!asked && !style) throw fail('Choisissez un style ou écrivez ce qu’il faut changer.');
    if (!Object.hasOwn(RATES, quality)) throw fail('Qualité : 480p ou 720p.');
    if (consent !== true) throw fail('Confirmez que les personnes filmées sont majeures et d’accord.');
    ctx.check(asked); // pas de nudité ni de contenu sexuel
    if (!ctx.ready) throw fail('L’outil de montage (ffmpeg) est absent du serveur.');
    const { file } = editor.resolve({ kind: source?.kind, id: source?.id }, ['video']);
    const info = await editor.probe(file);
    if (!info.video || !(info.duration >= 1) || !info.width) throw fail('Cette vidéo ne peut pas être lue, ou dure moins d’une seconde.');
    const begin = Math.max(0, Math.min(Number(from) || 0, info.duration - 1));
    const length = Math.round(Math.min(MAX_SECONDS, info.duration - begin) * 10) / 10;
    const price = Math.ceil(length * RATES[quality] * 100 - 1e-6) / 100;
    comptes.budget(price);
    if (ctx.spent() + price > ctx.cap() + 1e-9) throw ctx.capFail();

    const names = { dessin: 'Dessin animé', manga: 'Animation japonaise', peinture: 'Peinture', cinema: 'Cinéma', noir: 'Film noir', nuit: 'De nuit', neige: 'Sous la neige' };
    const job = { id: Date.now().toString(36), day: ctx.today(), ...comptes.mark(), transform: true, prompt: `Transformation : ${[names[style], asked].filter(Boolean).join(' · ')}`,
      asked, style: style || '', duration: Math.round(length), resolution: quality, hasImage: false, cost: ctx.key ? price : 0, status: 'en cours', simulation: !ctx.key };
    jobs().unshift(job); save(); // réservé avant l'appel pour que le plafond tienne
    if (!ctx.key) { job.status = 'simulé'; save(); return job; }

    const [w, h] = [info.width, info.height];
    const k = Math.min(1, SHORT[quality] / Math.min(w, h), LONG[quality] / Math.max(w, h));
    const even = v => Math.max(2, Math.round(v * k / 2) * 2);
    // la préparation passe dans la file du montage : une seule tâche lourde à la fois sur le serveur
    editor.later(async () => {
      const clip = path.join(folder, `extrait-${job.id}.mp4`);
      try {
        await ffmpeg(['-ss', String(begin), '-t', String(length), '-i', file, '-map', '0:v:0', '-map', '0:a:0?', '-vf', `scale=${even(w)}:${even(h)}`,
          '-c:v', 'libx264', '-profile:v', 'main', '-preset', 'veryfast', '-crf', '23', '-maxrate', '4M', '-bufsize', '8M', '-pix_fmt', 'yuv420p', '-threads', '2',
          '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '128k', '-movflags', '+faststart', clip]);
        if (keepSound && info.audio) {
          job.sound = `son-${job.id}.m4a`;
          await ffmpeg(['-i', clip, '-vn', '-c:a', 'copy', path.join(folder, job.sound)]);
        }
        if (job.deleted) return drop(job);
        const body = { model: ctx.model, prompt: `${[STYLES[style], asked].filter(Boolean).join('\n')}\n\n${RULES}`,
          video: { url: `data:video/mp4;base64,${fs.readFileSync(clip).toString('base64')}` } };
        job.requestId = (await xai('/videos/edits', body, 180000)).request_id;
        if (!job.requestId) throw new Error('Le service n’a pas accepté la vidéo.');
      } catch (e) {
        console.error('Transformation', e.message);
        job.status = 'échec'; job.error = e.message.startsWith('Montage impossible') ? 'Cette vidéo n’a pas pu être préparée.' : e.message;
        job.cost = 0; drop(job);
      } finally { fs.rmSync(clip, { force: true }); save(); }
    });
    return job;
  }

  // vidéo reçue : on remet le son d'origine (les images gardent le même rythme)
  async function finish(job) {
    if (!job.sound) return;
    const video = path.join(folder, job.file), out = video.replace(/\.mp4$/, '-son.mp4');
    try {
      await ffmpeg(['-i', video, '-i', path.join(folder, job.sound), '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', out]);
      fs.renameSync(out, video);
    } catch (e) { console.error('Son d’origine', e.message); fs.rmSync(out, { force: true }); job.error = 'Le son d’origine n’a pas pu être remis.'; }
    drop(job);
  }

  return { start, finish, drop, rates: RATES, maxSeconds: MAX_SECONDS };
};
