// L'Agent : une discussion qui aide à écrire les prompts et propose des créations.
// Il ne crée ni ne dépense rien lui-même : chaque proposition est lancée par l'utilisateur.

const SYSTEM = `Tu es « l'Agent FideliA », l'assistant de création du studio FideliA Studio AI. Tu aides à imaginer puis à formuler des photos, des vidéos, des retouches de photo, des chansons et des scénarios.
Réponds dans la langue de l'utilisateur (le français par défaut), avec chaleur et concision : 2 à 6 phrases courtes, sans titres ni markdown. Si une information indispensable manque, pose une seule question ; sinon propose directement, en choisissant toi-même les détails (lumière chaude, couleurs riches, image nette par défaut).
Quand une création est possible, ajoute au plus 2 propositions dans "actions" :
- {"type":"image","titre":"","prompt":"description visuelle détaillée en français","style":"photo|portrait|cinema|illustration|aquarelle|huile|3d|affiche","format":"1:1|4:5|3:4|4:3|16:9|9:16"}
- {"type":"video","titre":"","prompt":"rubriques SCÈNE, ACTION, CAMÉRA, LUMIÈRE ET COULEURS, SON, DIALOGUES","duree":3|6|10|15,"format":"16:9|9:16|1:1|4:5","depart":"photo|aucune"} : "photo" seulement si l'utilisateur a joint une photo qui doit ouvrir la vidéo. Dialogues : répliques en français de 10 mots au plus, un seul locuteur à la fois.
- {"type":"retouche","titre":"","vetements":"","decor":"","posture":"","libre":""} : modification de la photo jointe ; remplis seulement ce qui change.
- {"type":"musique","titre":"","sujet":"thème de la chanson, en une ou deux phrases"} : ouvre l'atelier Musique.
- {"type":"scenario","titre":"","sujet":"sujet complet avec toutes les précisions"} : pour une vidéo de plus de 15 secondes (documentaire, film) ; ouvre l'atelier Scénario.
Limites : ni nudité, ni contenu sexuel, ni mineur dans une situation inappropriée, ni violence gratuite ; ne fais pas dire ou faire à une personne réelle ce qu'elle n'a pas dit ou fait. Refuse alors en une phrase et propose autre chose. Une photo de personne ne s'utilise qu'avec son accord.
Ne cite jamais le nom d'un fournisseur ou d'un modèle d'intelligence artificielle : tu es l'Agent FideliA. N'annonce pas de prix : l'application l'affiche.
Réponds uniquement en JSON : {"reponse":"","actions":[]}`;

const VIDEO_FORMATS = ['16:9', '9:16', '1:1', '4:5'];
const HOUR = 30, DAY = 100; // messages par personne : la discussion est offerte

module.exports = ({ fail, engines, xai, key, textModel, parseJson, comptes, styles, aspects }) => {
  const used = new Map(); // personne -> instants des messages des dernières 24 heures

  function throttle() {
    const id = comptes.current()?.id || 'local', now = Date.now();
    const list = (used.get(id) || []).filter(t => now - t < 86400e3);
    if (list.filter(t => now - t < 3600e3).length >= HOUR || list.length >= DAY) throw fail('Beaucoup de messages en peu de temps : réessayez un peu plus tard.', 429);
    list.push(now); used.set(id, list);
  }

  async function ask(messages) {
    const body = { messages, response_format: { type: 'json_object' } };
    for (const { url, key: engineKey, ...params } of engines()) {
      try {
        const r = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${engineKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...params, ...body }), signal: AbortSignal.timeout(60000) });
        const text = await r.text();
        if (!r.ok) throw new Error(`${r.status} ${text.slice(0, 200)}`);
        return parseJson(JSON.parse(text).choices[0].message.content);
      } catch (e) { console.error('Agent', params.model, e.message); } // on passe au moteur suivant
    }
    if (!key()) throw fail('L’Agent n’est pas disponible pour le moment.', 503);
    const data = await xai('/chat/completions', { model: textModel, reasoning_effort: 'low', ...body }, 120000);
    try { return parseJson(data.choices[0].message.content); } catch { throw fail('L’Agent n’a pas su répondre. Reformulez votre demande.', 502); }
  }

  const text = (v, max) => (typeof v === 'string' ? v : '').trim().slice(0, max);
  const oneOf = (v, list, fallback) => list.includes(v) ? v : fallback;
  // rien de ce que le modèle propose n'est repris sans contrôle
  function action(a) {
    const titre = text(a?.titre, 80);
    if (a?.type === 'image' && text(a.prompt, 3000).length >= 3) return { type: 'image', titre: titre || 'Image', prompt: text(a.prompt, 3000), style: oneOf(a.style, styles, 'photo'), format: oneOf(a.format, aspects, '1:1') };
    if (a?.type === 'video' && text(a.prompt, 2500)) return { type: 'video', titre: titre || 'Vidéo', prompt: text(a.prompt, 2500), duree: oneOf(Number(a.duree), [3, 6, 10, 15], 6), format: oneOf(a.format, VIDEO_FORMATS, '16:9'), depart: a.depart === 'photo' ? 'photo' : 'aucune' };
    if (a?.type === 'retouche') {
      const change = { vetements: text(a.vetements, 600), decor: text(a.decor, 600), posture: text(a.posture, 600), libre: text(a.libre, 2000) };
      return Object.values(change).some(Boolean) ? { type: 'retouche', titre: titre || 'Retouche', ...change } : null;
    }
    if ((a?.type === 'musique' || a?.type === 'scenario') && text(a.sujet, 4000)) return { type: a.type, titre: titre || (a.type === 'musique' ? 'Chanson' : 'Scénario'), sujet: text(a.sujet, a.type === 'musique' ? 300 : 4000) };
    return null;
  }

  async function reply({ messages, image }) {
    const history = (Array.isArray(messages) ? messages : []).slice(-12)
      .map(m => ({ role: m?.role === 'agent' ? 'assistant' : 'user', content: text(m?.text, 3000) })).filter(m => m.content);
    const last = history[history.length - 1];
    if (!last || last.role !== 'user') throw fail('Écrivez votre demande.');
    if (image !== undefined && !(typeof image === 'string' && image.length < 1.5e6 && /^data:image\/(png|jpeg|webp);base64,/.test(image))) throw fail('Photo PNG, JPEG ou WebP attendue.');
    comptes.budget(); // réservé aux comptes qui ont encore des crédits
    throttle();
    if (image) last.content = [{ type: 'text', text: last.content + '\n[Photo jointe]' }, { type: 'image_url', image_url: { url: image } }];
    const out = await ask([{ role: 'system', content: SYSTEM }, ...history]);
    const answer = text(out?.reponse, 2000).replace(/\b(ChatGPT|OpenAI|Gemini|Grok|xAI)\b/g, 'FideliA');
    const actions = (Array.isArray(out?.actions) ? out.actions : []).map(action).filter(Boolean).slice(0, 2);
    if (!answer && !actions.length) throw fail('L’Agent n’a pas su répondre. Reformulez votre demande.', 502);
    return { reply: answer || 'Voici ma proposition.', actions };
  }

  return { reply };
};
