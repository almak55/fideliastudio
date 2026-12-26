// Pages publiques lues par les moteurs de recherche : accueil, une page par service,
// robots.txt et sitemap.xml. Elles ne contiennent que des fonctions réellement disponibles.
const fs = require('fs');
const path = require('path');

const SITE = 'https://fideliastudio.fr'; // adresse officielle, la seule à référencer
const NAME = 'FideliA Studio AI';
const UPDATED = '2026-12-26';

const PAGES = {
  '/video-ia': {
    nav: 'Vidéo', card: 'Documentaires, films et séries', title: 'Créer une vidéo avec l’IA : documentaire, film, série',
    description: 'Créez en ligne des documentaires, des films et des séries avec l’IA : scénario découpé en séquences, photo vers vidéo, personnages suivis d’un épisode à l’autre.',
    h1: 'Créer une vidéo avec l’IA',
    intro: 'Partez d’une idée, d’un texte ou d’une photo. Le studio prépare le scénario, génère les séquences et les assemble.',
    sections: [
      ['Un documentaire à partir de votre sujet', 'Décrivez votre thème et choisissez la durée, de 30 secondes à 5 minutes. Le scénario est découpé en séquences de 10 secondes, que vous pouvez relire et modifier. Vous pouvez fournir vos propres images pour chaque séquence ou les laisser créer.'],
      ['De la photo à la vidéo', 'Importez une photo et décrivez ce qui doit se passer : elle devient le début de la séquence. Les formats vont du plein écran 16:9 au vertical 9:16 pour les réseaux sociaux.'],
      ['Films et séries avec les mêmes personnages', 'Dans un projet, vous définissez vos personnages : prénom, apparence, vêtements, voix et photo. Ces informations sont reprises à chaque épisode, pour garder la cohérence d’une scène à l’autre.'],
      ['Narration, musique et montage', 'Ajoutez une voix de narration, un fond musical, des transitions, des textes et des sous-titres, puis exportez la vidéo.'],
    ],
    faq: [['Quelle est la durée maximale d’une vidéo ?', 'Une séquence dure jusqu’à 15 secondes. Un scénario documentaire peut aller jusqu’à 5 minutes, par séquences assemblées.'],
      ['Puis-je utiliser la photo d’une autre personne ?', 'Uniquement la photo d’un adulte qui vous a donné son accord.']],
  },
  '/chanson-ia': {
    nav: 'Chanson', card: 'En français, lingala, lari, créole…', title: 'Créer une chanson IA en lingala, créole ou français',
    description: 'Composez une chanson avec l’IA : rumba congolaise, kompas, zouk, afrobeat, gospel… Paroles en français, lingala, lari, créole, et voix homme, femme ou chœur.',
    h1: 'Créer une chanson avec l’IA',
    intro: 'Écrivez vos paroles ou faites-les proposer, choisissez le style, les voix et les langues, puis écoutez.',
    sections: [
      ['Les rythmes d’Afrique et des Caraïbes', 'Rumba congolaise, soukous, ndombolo, coupé-décalé, makossa, afrobeat, amapiano, zouk, kompas haïtien, kizomba, gospel, et aussi pop, rap, R&B ou musique de film. Vous pouvez mélanger deux styles.'],
      ['Plusieurs langues dans une même chanson', 'Français, lingala, lari, kituba, tshiluba, swahili, wolof, bambara, créole haïtien, créole antillais, anglais, espagnol et d’autres. Chaque chanteur peut avoir ses propres langues. La prononciation par l’IA n’est pas toujours parfaite : écoutez et ajustez les paroles.'],
      ['Des voix et des instruments à votre goût', 'Chanteur homme, femme, duo ou chœur, chanté ou parlé, âge et timbre. Choisissez aussi les instruments et la durée, jusqu’à 5 minutes.'],
      ['Pour un anniversaire, un mariage, un hommage', 'Indiquez l’occasion, les prénoms et le message : la chanson est écrite autour d’eux.'],
    ],
    faq: [['Puis-je écrire moi-même les paroles ?', 'Oui. Vous pouvez saisir votre texte ou le faire proposer puis le corriger avant de créer la musique.'],
      ['Puis-je utiliser la chanson pour mon activité ?', 'Les conditions d’utilisation vous cèdent les droits que FideliA détient sur les résultats, y compris pour un usage commercial, sous réserve de leur respect.']],
  },
  '/photo-ia': {
    nav: 'Photo', card: 'Retouche, tenue, décor', title: 'Retouche photo IA : changer tenue et décor',
    description: 'Retouchez vos photos en ligne avec l’IA : améliorer la qualité, changer la tenue ou le décor avec une phrase, supprimer le fond, agrandir en 2K ou 4K.',
    h1: 'Retoucher une photo avec l’IA',
    intro: 'Importez une photo depuis votre téléphone ou prenez-la directement, puis dites ce que vous voulez changer.',
    sections: [
      ['Modifier avec une phrase', 'Changez les vêtements, l’environnement ou la posture en l’écrivant simplement. Vérifiez toujours le résultat : l’IA peut modifier des détails.'],
      ['Supprimer ou remplacer le fond', 'Détourez la personne et placez-la sur un fond uni, sur l’un de vos décors ou sur un décor créé par l’IA.'],
      ['Améliorer et agrandir', 'Lumière, couleurs, netteté, réduction du bruit, et sortie en 2K ou 4K.'],
    ],
    faq: [['Faut-il savoir utiliser un logiciel de retouche ?', 'Non. Les réglages se choisissent par boutons et les modifications se décrivent avec des mots.']],
  },
  '/clip-musical-ia': {
    nav: 'Clip', card: 'Votre chanson et vos photos', title: 'Clip musical IA avec vos photos',
    description: 'Transformez votre chanson et les photos des chanteurs en clip vidéo : la musique est découpée en séquences, chaque passage est illustré puis assemblé.',
    h1: 'Créer un clip musical avec vos photos',
    intro: 'Importez votre morceau et les photos des artistes. Le studio prépare les séquences et assemble le clip.',
    sections: [
      ['La chanson découpée en passages', 'Introduction, couplets chantés par l’un ou l’autre, refrains en chœur, parties instrumentales : vous vérifiez le découpage et corrigez si besoin.'],
      ['Une photo par passage', 'Associez à chaque passage la photo du chanteur ou du décor. Chaque séquence vidéo est créée à partir de votre image.'],
      ['Un clip prêt à partager', 'Les séquences sont montées sur votre musique. La synchronisation des lèvres n’est pas garantie sur tous les plans.'],
    ],
    faq: [['Quels fichiers audio puis-je importer ?', 'Les formats courants, comme MP3 ou AAC. Vous devez avoir le droit d’utiliser la chanson.']],
  },
  '/sous-titrage-video': {
    nav: 'Sous-titres', card: 'Automatique, avec traduction', title: 'Sous-titrer une vidéo en ligne, avec traduction',
    description: 'Ajoutez des sous-titres à vos vidéos : transcription automatique en français, anglais, lingala, swahili, puis traduction (créole haïtien compris) et choix du style.',
    h1: 'Sous-titrer une vidéo',
    intro: 'Importez une vidéo : la parole est transcrite, vous corrigez, traduisez et choisissez l’apparence du texte.',
    sections: [
      ['Transcription automatique', 'Français, anglais, lingala, swahili, espagnol, portugais, italien, allemand et arabe. Relisez toujours le texte, surtout pour les noms propres et les langues peu écrites.'],
      ['Traduction', 'Vers le français, l’anglais, le lingala, le swahili, le créole haïtien, l’espagnol, le portugais, l’italien, l’allemand ou l’arabe.'],
      ['Des styles pour les réseaux sociaux', 'Choisissez la police, la couleur et la position, puis exportez la vidéo avec les sous-titres incrustés.'],
    ],
    faq: [['Puis-je corriger les sous-titres ?', 'Oui, chaque ligne est modifiable avant l’export.']],
  },
};

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const json = data => `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;

const CSS = `*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;background:#0d1019;color:#f2f3f7;font:17px/1.6 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
a{color:#f6c760}.wrap{max-width:1040px;margin:0 auto;padding:0 18px}
header{display:flex;align-items:center;justify-content:space-between;gap:12px;padding-top:14px;padding-bottom:14px}
.brand{font-weight:800;font-size:19px;color:#f2f3f7;text-decoration:none}.brand b{color:#f6c760}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:52px;padding:0 24px;border-radius:12px;font-weight:800;text-decoration:none;background:linear-gradient(180deg,#ffe9a8,#f6c760 55%,#d99b35);color:#1b1503}
.btn.ghost{background:none;border:1px solid #6b7390;color:#f2f3f7}header .btn{min-height:44px;padding:0 16px;font-size:15px}
.cta{display:flex;flex-wrap:wrap;gap:12px;margin:22px 0 8px}
h1{font-size:clamp(30px,6.4vw,50px);line-height:1.12;letter-spacing:-.015em;margin:22px 0 12px;max-width:18em}
h2{font-size:clamp(22px,4vw,30px);line-height:1.2;margin:48px 0 10px}h3{font-size:19px;margin:0 0 6px}
p{margin:0 0 12px;max-width:66ch}.lead{font-size:19px;color:#c9cfdd}
img{display:block;width:100%;height:auto;border-radius:16px}
.screen{margin:22px 0 0;border:1px solid #c8922f;border-radius:18px;overflow:hidden;background:#000}.screen img{border-radius:0}
.list{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));margin-top:16px;padding:0;list-style:none}
.list li,.list>a{background:#141926;border:1px solid #2b3247;border-radius:14px;padding:18px}
.list>a{text-decoration:none;color:#f2f3f7;display:block}.list>a:hover,.list>a:focus-visible{border-color:#f6c760}.list p{color:#aab1c3;margin:0;font-size:16px}
ol.steps{padding-left:22px}ol.steps li{margin:0 0 10px}
.rhythms{font-size:clamp(20px,4.2vw,30px);font-weight:800;line-height:1.5;color:#f6c760}.rhythms span{color:#f2f3f7}
details{border-bottom:1px solid #2b3247;padding:6px 0}summary{cursor:pointer;font-weight:700;min-height:44px;display:flex;align-items:center}
footer{margin-top:56px;border-top:1px solid #2b3247;padding:22px 0 40px;font-size:15px;color:#aab1c3}
footer nav{display:flex;flex-wrap:wrap;gap:6px 18px;margin-bottom:12px}
:focus-visible{outline:3px solid #f6c760;outline-offset:3px}
@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}}`;

module.exports = ({ welcome, sales, packs, pro }) => {
  const images = {};
  for (const [name, type] of [['partage.jpg', 'image/jpeg'], ['banniere.webp', 'image/webp'], ['camera.webp', 'image/webp']]) {
    images['/img/seo/' + name] = [fs.readFileSync(path.join(__dirname, 'public', 'img', 'seo', name)), type];
  }

  function layout(route, { title, description, body, data, script = '' }) {
    const url = SITE + (route === '/' ? '/' : route);
    return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(description)}"><link rel="canonical" href="${url}">
<meta property="og:type" content="website"><meta property="og:locale" content="fr_FR"><meta property="og:site_name" content="${NAME}"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(description)}"><meta property="og:url" content="${url}"><meta property="og:image" content="${SITE}/img/seo/partage.jpg"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image">
<link rel="manifest" href="/manifest.webmanifest"><link rel="icon" href="/img/icon-192.png"><link rel="apple-touch-icon" href="/img/icon-180.png"><meta name="theme-color" content="#0d1019">
${data.map(json).join('')}<style>${CSS}</style>${script}</head><body>
<header class="wrap"><a class="brand" href="/">Fideli<b>A</b> Studio AI</a><a class="btn ghost" href="/connexion">Se connecter</a></header>
<main class="wrap">${body}</main>
<footer><div class="wrap"><nav aria-label="Services">${Object.entries(PAGES).map(([p, x]) => `<a href="${p}">${x.nav}</a>`).join('')}<a href="/inscription">Créer un compte</a></nav>
<nav aria-label="Informations légales"><a href="/mentions-legales">Mentions légales</a><a href="/cgu">Conditions d’utilisation</a><a href="/cgv">Conditions de vente</a><a href="/confidentialite">Confidentialité</a></nav>
<p>${NAME} est édité par FideliA, à Dammarie-lès-Lys (France). Contact : <a href="mailto:fidelia77190@gmail.com">fidelia77190@gmail.com</a></p></div></footer></body></html>`;
  }

  const faqBlock = list => `<h2>Questions fréquentes</h2>${list.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join('')}`;
  const signup = () => {
    const free = welcome();
    return `<div class="cta"><a class="btn" href="/inscription">Créer mon compte</a></div>${free ? `<p>${free} crédits offerts à l’inscription. Réservé aux personnes de 18 ans et plus.</p>` : '<p>Réservé aux personnes de 18 ans et plus.</p>'}`;
  };
  const crumbs = (route, name) => ({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
    { '@type': 'ListItem', position: 1, name: 'Accueil', item: SITE + '/' }, { '@type': 'ListItem', position: 2, name, item: SITE + route }] });

  function prices() {
    if (!sales()) return 'Les tarifs seront affichés à l’ouverture des ventes.';
    const list = Object.values(packs).map(p => `${p.credits} crédits pour ${p.eur} €`).join(', ');
    return `Packs : ${list}. Abonnement Pro : ${pro.credits} crédits par mois pour ${pro.eur} €, résiliable en ligne.`;
  }

  function home() {
    const free = welcome();
    const faq = [['Qu’est-ce que FideliA Studio AI ?', 'Un studio de création en ligne : vidéos, photos, voix, chansons, clips, montage et sous-titres avec l’aide de l’IA.'],
      ['Faut-il installer une application ?', 'Non. Le studio fonctionne dans le navigateur d’un téléphone ou d’un ordinateur, et peut être ajouté à l’écran d’accueil.'],
      ['Combien ça coûte ?', `Chaque création consomme des crédits, et son prix est affiché avant que vous la lanciez. ${free ? `${free} crédits sont offerts à l’inscription. ` : ''}${prices()}`],
      ['Les créations m’appartiennent-elles ?', 'Vous gardez vos droits sur ce que vous fournissez, et FideliA vous cède les droits qu’elle détient sur les résultats, selon les conditions d’utilisation.']];
    return layout('/', {
      title: `${NAME} : vidéos, photos et chansons IA`,
      description: 'Studio IA en ligne : documentaires et séries, retouche photo, chansons en lingala, créole ou français, clips, montage et sous-titres. Sur téléphone et ordinateur.',
      data: [{ '@context': 'https://schema.org', '@type': 'Organization', name: 'FideliA', url: SITE + '/', logo: SITE + '/img/icon-512.png', email: 'fidelia77190@gmail.com' },
        { '@context': 'https://schema.org', '@type': 'WebSite', name: NAME, url: SITE + '/', inLanguage: 'fr' },
        { '@context': 'https://schema.org', '@type': 'WebApplication', name: NAME, url: SITE + '/', applicationCategory: 'MultimediaApplication', operatingSystem: 'Web', inLanguage: 'fr' }],
      // un lien reçu par e-mail ou un retour de connexion arrive parfois ici : on le transmet
      script: '<script>if(/access_token=|error=/.test(location.hash))location.replace("/connexion"+location.hash)</script>',
      body: `<div class="screen"><img src="/img/seo/banniere.webp" width="1100" height="498" alt="FideliA Studio AI : caméra, clap, pellicule et globe centré sur l’Afrique" fetchpriority="high"></div>
<h1>Le studio IA pour créer vos vidéos, photos et chansons</h1>
<p class="lead">De l’imagination au cinéma : écrivez votre idée, ajoutez vos photos, et composez documentaires, séries, clips et musiques depuis votre téléphone.</p>
${signup()}
<h2>Que voulez-vous créer ?</h2>
<div class="list">${Object.entries(PAGES).map(([p, x]) => `<a href="${p}"><h3>${x.h1}</h3><p>${x.card}</p></a>`).join('')}</div>
<p style="margin-top:14px">Le studio propose aussi la voix de narration et le montage (transitions, textes, pistes audio).</p>
<h2>Vos rythmes et vos langues</h2>
<p class="rhythms">Rumba congolaise <span>·</span> Ndombolo <span>·</span> Kompas <span>·</span> Zouk <span>·</span> Afrobeat <span>·</span> Gospel</p>
<p>Chantez en français, en lingala, en lari, en créole ou dans plusieurs langues à la fois. <a href="/chanson-ia">Voir la création de chansons</a></p>
<h2>Comment ça marche</h2>
<ol class="steps"><li>Créez votre compte et confirmez votre adresse e-mail.</li><li>Choisissez un atelier et décrivez votre idée, avec vos photos si vous le souhaitez.</li><li>Vérifiez le prix en crédits, lancez la création, puis téléchargez le résultat.</li></ol>
<div class="screen"><img src="/img/seo/camera.webp" width="1100" height="525" alt="Cadreur filmant un paysage de fleuve au coucher du soleil" loading="lazy"></div>
${faqBlock(faq)}
<h2>Prêt à tourner ?</h2>${signup()}`,
    });
  }

  function service(route) {
    const p = PAGES[route];
    return layout(route, {
      title: `${p.title} | FideliA`, description: p.description, data: [crumbs(route, p.h1)],
      body: `<h1>${p.h1}</h1><p class="lead">${p.intro}</p>${signup()}
${p.sections.map(([h, t]) => `<h2>${h}</h2><p>${t}</p>`).join('')}
${faqBlock(p.faq)}
<h2>Commencer</h2>${signup()}
<h2>Les autres ateliers</h2><div class="list">${Object.entries(PAGES).filter(([r]) => r !== route).map(([r, x]) => `<a href="${r}"><h3>${x.h1}</h3><p>${x.card}</p></a>`).join('')}</div>`,
    });
  }

  const robots = `User-agent: *\nDisallow: /api/\nDisallow: /admin\nDisallow: /auth/\n\nSitemap: ${SITE}/sitemap.xml\n`;
  const sitemap = () => `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${['/', ...Object.keys(PAGES), '/mentions-legales', '/cgu', '/cgv', '/confidentialite']
    .map(p => `<url><loc>${SITE}${p}</loc><lastmod>${UPDATED}</lastmod></url>`).join('\n')}\n</urlset>\n`;

  function send(req, res, status, type, body, cache) {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': cache, ...(req.headers.cookie !== undefined && { Vary: 'Cookie' }) });
    res.end(req.method === 'HEAD' ? undefined : body);
  }
  // l'adresse technique de l'hébergeur renvoie vers le nom de domaine : une seule adresse à référencer
  function moved(req, res, route) {
    if (!/\.onrender\.com$/i.test(String(req.headers.host || ''))) return false;
    res.writeHead(301, { Location: SITE + route }); res.end();
    return true;
  }

  // pages identiques pour tous ; renvoie true si la demande est traitée
  function handle(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    const route = req.url.split('?')[0];
    if (route === '/robots.txt') return send(req, res, 200, 'text/plain; charset=utf-8', robots, 'public, max-age=3600'), true;
    if (route === '/sitemap.xml') return send(req, res, 200, 'application/xml; charset=utf-8', sitemap(), 'public, max-age=3600'), true;
    if (Object.hasOwn(images, route)) return send(req, res, 200, images[route][1], images[route][0], 'public, max-age=604800'), true;
    if (Object.hasOwn(PAGES, route)) return moved(req, res, route) || (send(req, res, 200, 'text/html; charset=utf-8', service(route), 'public, max-age=600'), true);
    return false;
  }

  // accueil des visiteurs sans session (les membres, eux, arrivent dans le studio)
  function landing(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    const [route, query = ''] = req.url.split('?');
    const asked = new URLSearchParams(query);
    if (route !== '/' || asked.has('app') || asked.has('paiement')) return false;
    return moved(req, res, '/') || (send(req, res, 200, 'text/html; charset=utf-8', home(), 'private, no-cache'), true);
  }

  return { handle, landing, PAGES };
};
