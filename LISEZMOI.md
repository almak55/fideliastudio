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
- Version locale pour un seul utilisateur : ne pas la mettre en ligne en l'état.

## Studio photo
- Clé Gemini (facturation activée) : `GEMINI_API_KEY` dans `.env`. Sans clé : simulation, l'original seul est affiché.
- Deux propositions par photo ; les photos sont dans le dossier `photos` jusqu'à suppression.
- L'appareil photo depuis un smartphone demandera une mise en ligne en HTTPS avec mot de passe (pas encore fait).
