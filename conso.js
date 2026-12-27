// Consommation par service d'IA : dépense (calculée par l'application), appels, refus, solde estimé et alerte.
'use strict';
const fs = require('fs');

const NAMES = { xai: 'Grok (xAI)', openai: 'OpenAI', gemini: 'Gemini', elevenlabs: 'ElevenLabs', ace: 'ACE Music', fal: 'fal.ai' };
const XAI_VOICES = ['eve', 'ara', 'rex', 'sal', 'leo'];

// quel service a produit cet élément (les éléments anciens n'ont pas le champ « api »)
function providerOf(store, x) {
  if (x.api) return x.api;
  if (store === 'video' || store === 'series') return 'xai';
  if (store === 'photo') {
    const files = (x.files || []).map(f => f.name);
    if (files.includes('hd') || files.includes('detourage')) return 'fal';
    return files.includes('fidele') ? 'gemini' : 'openai';
  }
  if (store === 'voix') return !x.voice || x.voice === 'personnelle' || XAI_VOICES.includes(x.voice) ? 'xai' : 'elevenlabs';
  if (store === 'musique') return x.engine === 'studio' ? 'elevenlabs' : x.engine === 'scene' ? 'ace' : 'gemini';
  if (store === 'montages') return x.kind === 'clip' ? 'fal' : null;
  if (store === 'soustitres') return 'fal';
  return null;
}

module.exports = function conso({ file, urls, keys = {}, stores, today, fail, elevenKey, mail, adminEmail }) {
  let data = { days: {}, soldes: {}, seuil: 5 };
  try { data = { ...data, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { /* premier démarrage */ }
  let timer;
  const write = () => { clearTimeout(timer); timer = null; fs.writeFileSync(file, JSON.stringify(data)); };
  const later = () => { if (!timer) { timer = setTimeout(write, 2000); timer.unref(); } };

  // ---------- appels : chaque envoi à un service est compté au passage ----------
  const bases = Object.entries(urls).sort((a, b) => b[1].length - a[1].length);
  const real = global.fetch;
  global.fetch = async function (url, options) {
    const address = String(url?.url || url), method = String(options?.method || 'GET').toUpperCase();
    const found = method === 'POST' && bases.find(([, base]) => address.startsWith(base + '/'));
    if (!found) return real.apply(this, arguments);
    const note = refused => {
      const day = data.days[today()] ||= {}, d = day[found[0]] ||= { appels: 0, refus: 0, textes: 0 };
      d.appels++; if (refused) d.refus++; if (address.includes('/chat/completions')) d.textes++;
      later();
    };
    try { const r = await real.apply(this, arguments); note(!r.ok); return r; }
    catch (e) { note(true); throw e; }
  };

  // ---------- dépenses ----------
  function spending() {
    const from = n => new Date(Date.now() - n * 86400e3).toLocaleDateString('fr-CA');
    const limits = { jour: today(), semaine: from(6), mois: from(29) };
    const out = Object.fromEntries(Object.keys(NAMES).map(k => [k, { jour: 0, semaine: 0, mois: 0, total: 0 }]));
    for (const [store, list] of stores()) for (const x of list) {
      const p = x.cost && providerOf(store, x);
      if (!p || !out[p]) continue;
      out[p].total += x.cost;
      for (const [period, start] of Object.entries(limits)) if (x.day >= start) out[p][period] += x.cost;
    }
    return out;
  }

  function report() {
    const spent = spending(), since = new Date(Date.now() - 29 * 86400e3).toLocaleDateString('fr-CA');
    const services = Object.entries(NAMES).map(([id, nom]) => {
      const calls = { appels: 0, refus: 0, textes: 0 };
      for (const [day, byService] of Object.entries(data.days)) if (day >= since && byService[id]) for (const k of Object.keys(calls)) calls[k] += byService[id][k] || 0;
      const s = data.soldes[id];
      const reste = s ? Math.round((s.montant - (spent[id].total - s.base)) * 100) / 100 : null;
      return { id, nom, jour: spent[id].jour, semaine: spent[id].semaine, mois: spent[id].mois, ...calls,
        solde: reste, plein: s ? Math.max(s.plein ?? s.montant, reste, 0) : null, cle: keys[id] !== false, depuis: s?.jour || null, bas: reste !== null && reste <= data.seuil };
    });
    return { services, seuil: data.seuil, alerteMail: mail.ready() && !!adminEmail, depuis: Object.keys(data.days).sort()[0] || null };
  }

  // montant : le solde lu chez le fournisseur (« solde ») ou une recharge à ajouter (« recharge »)
  function setBalance({ service, mode, montant, seuil }) {
    if (seuil !== undefined) {
      const v = Number(seuil);
      if (!(v >= 0 && v <= 10000)) throw fail('Seuil d’alerte : un montant en dollars.');
      data.seuil = v; for (const s of Object.values(data.soldes)) delete s.prevenu;
    } else {
      if (!Object.hasOwn(NAMES, service)) throw fail('Service inconnu.');
      const v = Number(String(montant ?? '').replace(',', '.'));
      if (mode === 'effacer') delete data.soldes[service];
      else {
        if (!['solde', 'recharge'].includes(mode) || String(montant ?? '').trim() === '' || !(v >= 0 && v <= 1e6)) throw fail('Indiquez un montant en dollars.');
        const old = data.soldes[service];
        const total = spending()[service].total;
        // « plein » : ce qui restait juste après la dernière saisie, repère de la jauge
        data.soldes[service] = mode === 'recharge' && old ? { ...old, montant: old.montant + v, plein: Math.max(0, old.montant - (total - old.base)) + v, jour: today(), prevenu: false }
          : { montant: v, base: total, plein: v, jour: today() };
      }
    }
    write();
    check();
    return report();
  }

  // solde bas : un seul e-mail par service, jusqu'à la prochaine recharge
  function check() {
    if (!mail.ready() || !adminEmail) return;
    for (const s of report().services) {
      const kept = data.soldes[s.id];
      if (!s.bas || !kept || kept.prevenu) continue;
      kept.prevenu = true; write();
      mail.send(adminEmail, `Solde bas : ${s.nom}`, `Le solde estimé de ${s.nom} est de ${s.solde.toFixed(2)} $ (seuil : ${data.seuil} $).\n\nRechargez le compte chez le fournisseur, puis notez la recharge dans le tableau de bord, rubrique « Consommation ».`)
        .catch(e => { kept.prevenu = false; console.error('Alerte solde', e.message); });
    }
  }
  setInterval(check, 10 * 60e3).unref();

  // abonnement ElevenLabs : lu chez le fournisseur, si la clé en a le droit
  async function elevenQuota() {
    if (!elevenKey) return { absent: true };
    try {
      const r = await real(urls.elevenlabs + '/v1/user/subscription', { headers: { 'xi-api-key': elevenKey }, signal: AbortSignal.timeout(15000) });
      if (r.status === 401 || r.status === 403) return { erreur: 'Votre clé n’a pas le droit de lire l’abonnement. Sur elevenlabs.io, ouvrez la clé API et accordez « User » en lecture.' };
      if (!r.ok) return { erreur: `ElevenLabs ne répond pas (code ${r.status}).` };
      const d = await r.json();
      return { offre: d.tier, utilises: d.character_count, limite: d.character_limit, renouvellement: d.next_character_count_reset_unix ? d.next_character_count_reset_unix * 1000 : null };
    } catch { return { erreur: 'ElevenLabs ne répond pas.' }; }
  }

  return { summary: () => report(), report: async () => ({ ...report(), elevenlabs: await elevenQuota() }), setBalance: async body => ({ ...setBalance(body), elevenlabs: await elevenQuota() }) };
};
module.exports.providerOf = providerOf;
