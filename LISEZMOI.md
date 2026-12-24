# FideliA Studio AI : séquence express et studio photo

## Lancer (sur votre ordinateur)
1. Installez Node.js 20 ou plus récent (nodejs.org).
2. Ouvrez un terminal dans ce dossier et tapez : `node server.js`
3. Ouvrez http://localhost:3000

Sans clé, l'application tourne en **mode simulation** : aucune vidéo, aucun frais.

## Passer en réel
1. Créez une clé API sur console.x.ai (la facturation API est distincte d'un abonnement Grok).
2. Copiez `.env.example` en `.env` et collez la clé. Ne partagez jamais ce fichier.
3. Relancez `node server.js`.

## À savoir
- Plafond quotidien : `PLAFOND_JOUR_USD` dans `.env`. Il porte sur les vidéos, pas sur la préparation du prompt.
- Les coûts affichés sont des estimations : comparez avec la facture xAI.
- Les vidéos sont enregistrées dans le dossier `videos`.
- La dictée dépend du navigateur (Chrome ou Edge), qui peut envoyer l'audio à son service de reconnaissance.
- Un seul utilisateur. En ligne, `APP_PASSWORD` est obligatoire.

## Studio photo
- Clé Gemini (facturation activée) : `GEMINI_API_KEY` dans `.env`. Sans clé : simulation, l'original seul est affiché.
- Deux propositions par photo ; les photos sont dans le dossier `photos` jusqu'à suppression.
- Sur smartphone, utilisez la version en ligne (voir ci-dessous).

## Mettre en ligne sur Render
1. Sur render.com : New > Blueprint, choisissez le dépôt `fideliastudio` et la branche `version-1`.
2. Saisissez `APP_PASSWORD` (long et unique) puis, si vous les avez, `XAI_API_KEY` et `GEMINI_API_KEY`.
3. Vérifiez le prix de l'offre et du disque avant de valider.
4. Ouvrez l'adresse https fournie. Identifiant libre, mot de passe : `APP_PASSWORD`.

## Nouvelle interface

Menu latéral, scénario IA (Grok), voix de narration (Grok TTS, 15 $ par million de caractères), galeries paginées et suppression des médias. Musique, montage et abonnement : à venir.

## Musique et montage

Musique : paroles par Grok, chansons par Lyria 3.5 (clé Gemini, 0,08 $ par chanson). Montage : ffmpeg sur le serveur, films 720p dans le dossier montages du disque.

## Couleurs ChatGPT (Studio Photo)

Variable OPENAI_API_KEY. ChatGPT sert de modèle de couleurs ; les tons sont reportés dans le navigateur sur la photo de Gemini, sans la redessiner.

Connexion : page /connexion, session de 30 jours, bouton « Se déconnecter » dans le menu.

Installation sur téléphone : manifest.webmanifest et icônes dans public/img/. Android : menu Chrome > Installer l'application. iPhone : Safari > Partager > Sur l'écran d'accueil.

Studio Photo : une seule photo améliorée, en 4K (repli en 2K si refusé), 0,50 $ réservés par photo. Le prompt maître est dans prompts/photo.md. Remplace les anciennes deux propositions et la combinaison des couleurs.

Studio Photo : public/studio.js contient la Caméra Pro (modes, grille, niveau, retardateur, réglages matériels selon le téléphone), l'AI Photo Lab (retouche locale gratuite, options IA, export JPEG/PNG/WebP/TIFF) et le mode FideliA AI Smart. Non disponible : suivi visage/yeux, HDR, sortie 8K.

Mode par défaut : amélioration fidèle (public/enhance.js), calculée sur le téléphone, gratuite, sans contenu inventé. L'IA créative (prompt maître) est une option payante avec avertissement.
