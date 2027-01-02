// Scénario long : thème et précisions → un prompt par séquence (3 à 15 s) → une image par séquence → les vidéos
'use strict';
(() => {
  const sLook = $('sLook');
  // « Documentaire » et « Reportage » se choisissent dans le type : l'ambiance ne les répète pas
  sLook.append(el('option', { value: 'auto', textContent: 'Automatique' }),
    ...[...$('look').options].filter(o => !['documentaire', 'reportage'].includes(o.value)).map(o => el('option', { value: o.value, textContent: o.textContent })));
  const lookFor = type => sLook.value !== 'auto' ? sLook.value : { documentaire: 'documentaire', reportage: 'reportage', film: 'chaud', serie: 'chaud', publicite: 'chaud', dessin: 'dessin', evenement: 'chaud' }[type] || 'naturel';
  let working = false; // une seule fabrication à la fois

  // le thème saisi est gardé sur l'appareil : un rechargement de la page ne l'efface plus
  try { $('subject').value ||= localStorage.getItem('scenario-theme') || ''; } catch {}
  $('subject').addEventListener('input', () => { try { localStorage.setItem('scenario-theme', $('subject').value); } catch {} });

  // réécrire le texte de départ avec les retouches, la consigne et les réglages choisis
  let before = '';
  const setSubject = value => { $('subject').value = value; $('subject').dispatchEvent(new Event('input', { bubbles: true })); };
  const rewrite = data => api('/api/scenario/reecrire', data).then(r => r.text);
  $('sChange').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('sRewrite').click(); } });
  $('sRewrite').onclick = async () => {
    const note = $('sRewriteMsg'), text = $('subject').value;
    if (!text.trim()) { note.textContent = 'Écrivez d’abord votre texte.'; return; }
    $('sRewrite').disabled = true; note.textContent = 'Réécriture en cours…';
    try {
      const next = await rewrite({ text, changes: $('sChange').value, kind: 'sujet', type: $('type').value, durations: chosenSeconds(), aspect: $('sAspect').value });
      if ($('subject').value !== text) note.textContent = 'Le texte a changé entre-temps : relancez la réécriture.';
      else { before = text; setSubject(next); $('sChange').value = ''; $('sUndo').hidden = false; note.textContent = 'Nouveau prompt prêt. Relisez-le, puis générez le scénario.'; }
    } catch (e) { note.textContent = e.message; }
    $('sRewrite').disabled = false;
  };
  $('sUndo').onclick = () => { setSubject(before); $('sUndo').hidden = true; $('sRewriteMsg').textContent = 'Texte précédent rétabli.'; };
  const previous = new Map(); // ancien prompt d'une séquence, pour pouvoir y revenir
  function sceneRewrite(id, i, prompt) {
    const change = el('input', { maxLength: 1000, placeholder: 'Que voulez-vous changer ? (facultatif)' });
    change.setAttribute('aria-label', `Modification de la séquence ${i + 1}`);
    const key = `${id}:${i}`;
    const act = button('✨ Réécrire ce prompt', async () => {
      const text = prompt.value;
      act.disabled = true; act.textContent = 'Réécriture…';
      try {
        const next = await rewrite({ text, changes: change.value, kind: 'sequence', duration: seconds(scriptOf(id).scenes[i]) });
        previous.set(key, text); await patchScene(id, i, { prompt: next }); showScript(id);
      } catch (e) { alert(e.message); act.disabled = false; act.textContent = '✨ Réécrire ce prompt'; }
    });
    return el('div', { className: 'row rewrite' }, change, act, previous.has(key) && button('Revenir au précédent', async () => {
      try { await patchScene(id, i, { prompt: previous.get(key) }); previous.delete(key); showScript(id); } catch (e) { alert(e.message); }
    }));
  }

  // durées : une par séquence, de 3 à 15 secondes
  const lengths = new Array(30).fill(10);
  const chosenSeconds = () => lengths.slice(0, Number($('scenes').value));
  const seconds = x => x.duration || 10; // les anciens scénarios n'ont que des séquences de 10 s
  const sum = list => list.reduce((a, b) => a + b, 0);
  const clock = t => t < 60 ? `${t} s` : `${Math.floor(t / 60)} min${t % 60 ? ` ${t % 60} s` : ''}`;
  const span = (list, i) => `${sum(list.slice(0, i))}–${sum(list.slice(0, i + 1))} s`;
  const durationOptions = () => Array.from({ length: 13 }, (_, k) => el('option', { value: String(k + 3), textContent: `${k + 3} s` }));
  for (let n = 1; n <= 30; n++) $('scenes').append(el('option', { value: String(n), textContent: n > 1 ? `${n} séquences` : '1 séquence' }));
  $('scenes').value = '6';
  $('sAll').append(el('option', { value: '', textContent: 'Au choix' }), ...durationOptions());
  $('sAll').onchange = () => { if ($('sAll').value) { lengths.fill(Number($('sAll').value)); renderSlots(); estimate(); } };
  const videoCost = (s, length) => length * state.rates[s.resolution] + state.imageFee;
  const estimate = () => {
    if (!state) return;
    const n = Number($('scenes').value), total = sum(chosenSeconds().map(d => videoCost({ resolution: $('sResolution').value }, d)));
    $('sEstimate').textContent = `Estimation : images ${prix((n * state.imagePrice), 2)} au maximum, vidéos ${prix(total, 2)}` + (client() ? ` · solde : ${creditCount(state.account.credits)}.` : ` · plafond du jour ${state.cap} $ (dépensé : ${prix(state.spent, 2)}).`);
  };
  // images et durées choisies avant la génération : une case par séquence
  const picked = new Array(30).fill(null);
  function setPick(i, file) {
    if (picked[i]) URL.revokeObjectURL(picked[i].url);
    picked[i] = file ? { blob: file, url: URL.createObjectURL(file) } : null;
  }
  function choose(multiple, then) {
    const input = el('input', { type: 'file', accept: 'image/*', multiple });
    input.onchange = () => then([...input.files]);
    input.click();
  }
  function renderSlots() {
    const n = Number($('scenes').value), ratio = $('sAspect').value.replace(':', ' / ');
    $('sSlots').replaceChildren(...Array.from({ length: n }, (_, i) => {
      const box = el('button', { type: 'button', style: `aspect-ratio:${ratio}`, onclick: () => choose(false, ([f]) => { if (f) { setPick(i, f); renderSlots(); } }) },
        picked[i] ? el('img', { src: picked[i].url, alt: `Image de la séquence ${i + 1}` }) : el('span', { textContent: '+ Image' }));
      box.setAttribute('aria-label', `Choisir l’image de la séquence ${i + 1}`);
      const length = el('select', { onchange: () => { lengths[i] = Number(length.value); $('sAll').value = ''; renderSlots(); estimate(); $('sSlots').querySelectorAll('select')[i].focus(); } }, ...durationOptions());
      length.value = String(lengths[i]); length.setAttribute('aria-label', `Durée de la séquence ${i + 1}`);
      return el('div', { className: 'slot' }, box, el('span', { textContent: `Séquence ${i + 1} · ${span(lengths, i)}` }), length,
        picked[i] && button('Retirer', () => { setPick(i, null); renderSlots(); }));
    }));
    $('sTotal').textContent = `Durée totale : ${clock(sum(chosenSeconds()))}`;
  }
  $('sMany').onclick = () => choose(true, files => {
    const free = Array.from({ length: Number($('scenes').value) }, (_, i) => i).filter(i => !picked[i]);
    files.slice(0, free.length).forEach((f, k) => setPick(free[k], f));
    renderSlots();
    if (files.length > free.length) alert(`${files.length - free.length} image(s) en trop : il restait ${free.length} case(s) libre(s).`);
  });
  for (const id of ['scenes', 'sAspect']) $(id).addEventListener('change', renderSlots);
  renderSlots();
  for (const id of ['scenes', 'sResolution']) $(id).addEventListener('change', estimate);
  $('subject').addEventListener('focus', estimate);

  const scriptOf = id => state.scripts.find(x => x.id === id);
  async function patchScene(id, index, data) {
    await api('/api/scenario/sequence', { id, index, ...data });
    await load();
  }
  // une seule écriture à la fois par scénario ; la raison d'un arrêt reste affichée dans sa fenêtre
  const writing = new Map(), problems = new Map();
  function refreshWindow(id) { // sans effacer un texte en cours de saisie
    const d = $('detail');
    if (d.open && d.dataset.script === id && !(d.contains(document.activeElement) && document.activeElement.tagName === 'TEXTAREA')) showScript(id);
  }
  function writePrompts(id, say) {
    if (!writing.has(id)) {
      problems.delete(id);
      writing.set(id, runPrompts(id, say).then(() => writing.delete(id), e => { writing.delete(id); problems.set(id, e.message); refreshWindow(id); throw e; }));
    }
    return writing.get(id);
  }
  async function runPrompts(id, say) {
    let s = scriptOf(id);
    while (s.scenes.some(x => !x.prompt)) {
      say(`Prompts : ${s.scenes.filter(x => x.prompt).length} sur ${s.scenes.length}…`);
      for (let attempt = 1; ; attempt++) {
        try { await api('/api/scenario/detail', { id }); break; }
        catch (e) { // redémarrage du serveur : on patiente et on reprend où on en était
          if (attempt === 4 || !/redémarre|Connexion au serveur/.test(e.message)) throw e;
          say('Le serveur redémarre, reprise dans 30 secondes…');
          await new Promise(r => setTimeout(r, 30000));
        }
      }
      await load(); s = scriptOf(id);
      refreshWindow(id);
    }
  }

  async function dataUrl(url, aspect) { // recadrée au format de la vidéo
    const r = await fetch(url);
    if (!r.ok) throw new Error('Image introuvable.');
    return crop(await r.blob(), aspect);
  }
  async function crop(blob, aspect) {
    const bmp = await createImageBitmap(blob), [a, b] = aspect.split(':').map(Number);
    const w = Math.min(bmp.width, bmp.height * a / b), h = w * b / a, k = Math.min(1, 1920 / Math.max(w, h));
    const cv = el('canvas', { width: Math.round(w * k), height: Math.round(h * k) });
    cv.getContext('2d').drawImage(bmp, (bmp.width - w) / 2, (bmp.height - h) / 2, w, h, 0, 0, cv.width, cv.height);
    return cv.toDataURL('image/jpeg', 0.92);
  }
  async function makeImage(id, i) {
    const s = scriptOf(id);
    const job = await api('/api/image-video', { prompt: s.scenes[i].prompt, aspect: s.aspect || '16:9', look: s.look || 'documentaire' });
    await patchScene(id, i, { image: job.url });
  }
  function pickImage(id, i) {
    const input = el('input', { type: 'file', accept: 'image/*' });
    input.onchange = async () => {
      try {
        const data = await crop(input.files[0], scriptOf(id).aspect || '16:9');
        const job = await api('/api/photo', { image: data, local: true });
        await patchScene(id, i, { image: `/photos/${job.id}/${job.files[0].file}` });
        showScript(id);
      } catch (e) { alert(e.message); }
    };
    input.click();
  }
  async function makeVideo(id, i) {
    const s = scriptOf(id), x = s.scenes[i];
    // pas de musique par séquence : elle changerait à chaque raccord
    const job = await api('/api/generer', { prompt: `${x.prompt}\nAucune musique : uniquement les voix prévues et les bruits de la scène.`, duration: seconds(x), resolution: s.resolution || '720p', aspect: s.aspect || '16:9', look: s.look || 'documentaire',
      image: x.image ? await dataUrl(x.image, s.aspect || '16:9') : null });
    await patchScene(id, i, { videoId: job.id });
  }

  const sleep = seconds => new Promise(r => setTimeout(r, seconds * 1000));
  // le service vidéo limite le nombre de vidéos en cours selon le solde : on les fait une par une
  async function makeVideoAndWait(id, i, say) {
    for (let attempt = 1; ; attempt++) {
      try { await makeVideo(id, i); break; }
      catch (e) {
        if (attempt === 10 || !/vidéos en cours/.test(e.message)) throw e;
        say(`Séquence ${i + 1} : une vidéo est encore en cours, nouvel essai dans 30 secondes…`);
        await sleep(30);
      }
    }
    const jobId = scriptOf(id).scenes[i].videoId;
    for (let n = 0; n < 90; n++) { // 15 minutes au plus
      await load();
      const job = state.jobs.find(j => j.id === jobId);
      if (job?.status !== 'en cours') {
        if (job?.status === 'échec') throw Object.assign(new Error(job.error || 'échec'), { skip: true });
        return;
      }
      say(`Séquence ${i + 1} : vidéo en cours de création… Gardez l’application ouverte.`);
      await sleep(10);
      try { await api('/api/sequence/' + jobId); } catch {} // coupure passagère : on redemandera
    }
    throw new Error(`La vidéo ${i + 1} n’est pas terminée : relancez plus tard.`);
  }

  async function batch(id, todo, question, label, step) {
    if (working) return alert('Une génération est déjà en cours.');
    if (!todo.length) return alert('Rien à générer : tout est déjà fait.');
    if (!confirm(question)) return;
    working = true;
    const say = t => { const m = $('detail').querySelector('.batch'); if (m) m.textContent = t; $('scriptMsg').textContent = t; };
    let done = 0; const refused = [];
    try {
      for (const i of todo) {
        say(`${label} ${done + refused.length + 1} sur ${todo.length}… Gardez l’application ouverte.`);
        try { await step(i, say); done++; }
        catch (e) { if (!e.skip && !/filtre de contenu/.test(e.message)) throw e; refused.push(i + 1); } // un refus n'arrête pas les autres
        if ($('detail').open) showScript(id);
      }
      say(refused.length ? `${label} : ${done} sur ${todo.length}. Refus du service pour la séquence ${refused.join(', ')} : adoucissez son prompt ou choisissez une image dans « Ma galerie ».` : `${label} : ${done} sur ${todo.length}, terminé.`);
    } catch (e) { say(`Arrêt après ${done} sur ${todo.length} : ${e.message}`); }
    working = false;
  }

  const videoOf = x => x.videoId && state.jobs.find(j => j.id === x.videoId && !['échec'].includes(j.status));
  const duree = s => s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
  function videoStatus(job) {
    if (job.status !== 'en cours') return `Vidéo : ${job.status}${job.times ? ` (IA ${duree(job.times.ia)}, préparation ${duree(job.times.prep)})` : ''}`;
    const since = job.started ? ` depuis ${duree(Math.max(0, Math.round((Date.now() - job.started) / 1000)))}` : '';
    return job.step ? `Vidéo : préparation du fichier${since}…` : `Vidéo : l’IA la fabrique${since}…`;
  }
  // au-delà de 15 minutes, on laisse la possibilité de relancer
  const running = job => job?.status === 'en cours' && (!job.started || Date.now() - job.started < 15 * 60e3);
  const videoTag = job => el('video', { src: `/videos/${job.file}`, controls: true, playsInline: true, preload: 'none', poster: job.poster ? `/videos/${job.poster}` : '' });
  setInterval(() => { // la fenêtre ouverte suit ses vidéos sans rien effacer de ce qu'on y écrit
    if (!$('detail').open) return;
    for (const line of $('detail').querySelectorAll('small[data-job]')) {
      const job = state.jobs.find(j => j.id === line.dataset.job);
      if (!job) continue;
      line.textContent = videoStatus(job);
      if (job.status === 'en cours') continue;
      delete line.dataset.job;
      const panel = line.parentElement, redo = panel.querySelector('button[data-redo]');
      if (redo) redo.disabled = false;
      if (job.file && !panel.querySelector('video')) line.after(videoTag(job));
    }
  }, 2000);
  const fullText = s => [s.title, s.univers && `UNIVERS\n${s.univers}`, ...s.scenes.map((x, i) => `SÉQUENCE ${i + 1} (${span(s.scenes.map(seconds), i)}) – ${x.title}\nNarration : ${x.narration}\n${x.prompt}`)].filter(Boolean).join('\n\n');

  window.showScript = id => {
    const s = scriptOf(id);
    if (!s) return;
    const scroll = $('detail').scrollTop, note = $('detail').querySelector('.batch')?.textContent || '';
    const missingImages = s.scenes.map((x, i) => i).filter(i => !s.scenes[i].image && s.scenes[i].prompt);
    const written = s.scenes.filter(x => x.prompt).length;
    $('detail').dataset.script = id;
    const missingVideos = s.scenes.map((x, i) => i).filter(i => !videoOf(s.scenes[i]));
    const ready = s.scenes.map(videoOf).filter(j => j && j.file);
    open(s.title,
      el('p', { textContent: `${s.scenes.length} séquences, ${clock(sum(s.scenes.map(seconds)))} · ${s.aspect || '16:9'} · ${s.resolution || '720p'} · images : ${s.scenes.filter(x => x.image).length}, vidéos prêtes : ${ready.length}` }),
      el('p', { className: 'msg batch', textContent: note }),
      written < s.scenes.length && el('p', { className: 'msg writing', textContent: writing.has(id) ? `Écriture des prompts en cours : ${written} sur ${s.scenes.length}…`
        : `${problems.has(id) ? `Écriture arrêtée : ${problems.get(id)} ` : ''}Prompts écrits : ${written} sur ${s.scenes.length}. Touchez « Terminer les prompts ».` }),
      el('div', { className: 'row' },
        written < s.scenes.length && !writing.has(id) && button('Terminer les prompts', async () => {
          const done = writePrompts(id, () => {}); showScript(id);
          try { await done; showScript(id); } catch (e) { alert(e.message); } }, 'gold'),
        button('1. Créer toutes les images manquantes', () => batch(id, missingImages,
          `Créer ${missingImages.length} image(s) pour environ ${prix((missingImages.length * state.imagePrice), 2)} au maximum ?`, 'Image', i => makeImage(id, i)), 'gold'),
        button('2. Générer toutes les vidéos', () => batch(id, missingVideos.filter(i => s.scenes[i].prompt),
          `Générer ${missingVideos.length} vidéo(s) pour environ ${prix(sum(missingVideos.map(i => videoCost({ resolution: s.resolution || '720p' }, seconds(s.scenes[i])))), 2)} ?` + (missingImages.length ? ` ${missingImages.length} séquence(s) n’ont pas d’image.` : ''), 'Vidéo', (i, say) => makeVideoAndWait(id, i, say)), 'gold'),
        button('3. Assembler le film', () => {
          if (!ready.length) return alert('Aucune vidéo prête pour le moment.');
          $('detail').close();
          assembleVideos(ready.map(j => j.id), s.title, s.aspect);
        }),
        button('Narration en voix', () => { $('voiceText').value = s.scenes.map(x => x.narration).join('\n\n'); $('detail').close(); go('voix'); }),
        button('Copier le prompt complet', () => navigator.clipboard.writeText(fullText(s)).then(() => alert('Prompt complet copié.'), () => alert('Copie impossible sur cet appareil.')))),
      ...s.scenes.map((x, i) => {
        // pas de seconde vidéo payante tant que la première est en cours
        const redo = (b, job) => { b.dataset.redo = '1'; b.disabled = running(job); return b; };
        const statusLine = job => { const line = el('small', { textContent: videoStatus(job) }); if (job.status === 'en cours') line.dataset.job = job.id; return line; };
        const prompt = el('textarea', { rows: 6, value: x.prompt, style: 'width:100%', placeholder: writing.has(id) ? 'Prompt en cours d’écriture…' : 'Prompt pas encore écrit : touchez « Terminer les prompts ».' }); prompt.setAttribute('aria-label', `Prompt de la séquence ${i + 1}`);
        prompt.onchange = () => patchScene(id, i, { prompt: prompt.value }).catch(e => alert(e.message));
        const length = el('select', { onchange: () => patchScene(id, i, { duration: Number(length.value) }).then(() => { $('detail').dataset.changed = `${id}:${i}`; showScript(id); }, e => alert(e.message)) }, ...durationOptions());
        length.value = String(seconds(x)); length.setAttribute('aria-label', `Durée de la séquence ${i + 1}`);
        const job = videoOf(x), one = (label, fn) => button(label, async e => { const b = e.target; b.disabled = true; b.textContent = 'Patientez…'; try { await fn(); showScript(id); } catch (err) { alert(err.message); b.disabled = false; b.textContent = label; } });
        return el('div', { className: 'panel', style: 'margin-top:10px' },
          el('b', { textContent: `${i + 1}. ${x.title} (${span(s.scenes.map(seconds), i)})` }), el('div', { textContent: x.narration }),
          el('label', { className: 'field' }, 'Durée de la séquence', length),
          $('detail').dataset.changed === `${id}:${i}` && el('small', { textContent: job ? 'Durée modifiée : réécrivez le prompt si besoin, puis refaites la vidéo.' : 'Durée modifiée : réécrivez le prompt si besoin.' }), prompt, x.prompt && sceneRewrite(id, i, prompt),
          x.image && el('img', { src: x.image, alt: `Image de la séquence ${i + 1}`, loading: 'lazy' }),
          el('div', { className: 'row' }, button('🖼️ Ma galerie', () => pickImage(id, i)),
            x.prompt && one(x.image ? '✨ Refaire l’image' : '✨ Créer l’image', async () => { if (confirm(`Créer l’image pour environ ${prix(state.imagePrice, 2)} au maximum ?`)) await makeImage(id, i); }),
            x.prompt && redo(one(job ? 'Refaire la vidéo' : 'Générer la vidéo', async () => { if (confirm(`Générer la vidéo pour environ ${prix(videoCost({ resolution: s.resolution || '720p' }, seconds(x)), 2)} ?`)) await makeVideo(id, i); }), job)),
          job && statusLine(job),
          job && job.file && job.status !== 'en cours' && videoTag(job));
      }),
      el('div', { className: 'row' }, button('Supprimer le scénario', () => remove('/api/scenario/supprimer', s.id, 'ce scénario'), 'danger')));
    $('detail').scrollTop = scroll;
  };

  $('write').onclick = () => run($('write'), 'scriptMsg', async () => {
    const n = Number($('scenes').value), chosen = picked.slice(0, n), durations = chosenSeconds(), auto = $('sAuto').checked;
    const toCreate = auto ? chosen.filter(p => !p).length : 0;
    if (toCreate && !confirm(`Après les prompts, créer ${toCreate} image(s) pour environ ${prix((toCreate * state.imagePrice), 2)} au maximum ?`)) return '';
    const say = t => { $('scriptMsg').textContent = t; };
    say('Écriture du plan…');
    const s = await api('/api/scenario', { subject: $('subject').value, type: $('type').value, scenes: n, durations, aspect: $('sAspect').value, look: lookFor($('type').value) });
    await api('/api/scenario/sequence', { id: s.id, index: 0, resolution: $('sResolution').value });
    await load();
    let problem = ''; const refused = [];
    try {
      for (let i = 0; i < s.scenes.length; i++) {
        if (!chosen[i]) continue;
        say(`Envoi de l’image ${i + 1}…`);
        const job = await api('/api/photo', { image: await crop(chosen[i].blob, s.aspect), local: true });
        await patchScene(s.id, i, { image: `/photos/${job.id}/${job.files[0].file}` });
        setPick(i, null);
      }
      renderSlots();
      await writePrompts(s.id, say);
      if (auto) for (let i = 0; i < s.scenes.length; i++) {
        if (scriptOf(s.id).scenes[i].image) continue;
        say(`Création de l’image ${i + 1} sur ${s.scenes.length}… Gardez l’application ouverte.`);
        try { await makeImage(s.id, i); }
        catch (e) { if (!/filtre de contenu/.test(e.message)) throw e; refused.push(i + 1); } // un refus n'arrête pas les autres
      }
    } catch (e) { problem = `Scénario enregistré, mais arrêté : ${e.message}`; }
    if (refused.length) problem += ` Image refusée par le filtre de contenu pour la séquence ${refused.join(', ')}.`;
    showScript(s.id); estimate();
    if (scriptOf(s.id).blind) problem += ' Vos images n’ont pas pu être lues : vérifiez que les prompts leur correspondent.';
    return problem.trim() || 'Scénario complet enregistré dans « Mes projets ».';
  });
})();
