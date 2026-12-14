# Extension Chrome Cortex

Envoie dans l'inbox du wiki ce que le navigateur affiche : un article derrière un paywall, un post LinkedIn, une newsletter. Le texte est lu dans la page rendue, donc connecté : Cortex n'a pas à retélécharger l'URL (qui lui serait refusée). L'URL reste l'origine de la source (`url` du front-matter, dédoublonnage).

## Installation

1. `bun extension/build.ts` (copie Readability, Turndown et les icônes ; déjà fait dans le dépôt, à refaire après une mise à jour des dépendances).
2. `chrome://extensions` → activer le **mode développeur** → **Charger l'extension non empaquetée** → choisir le dossier `extension/`.
3. Clic droit sur l'icône → **Options** : saisir l'adresse de Cortex : l'URL publique (ex. `https://cortex.example.org`), ou une adresse du LAN, puis **Enregistrer**. Chrome demande l'accès à ce serveur : l'accepter.
4. **Se connecter** : ouvrir cette adresse dans le même navigateur et se connecter à Cortex (et au SSO devant lui, Authelia par exemple). L'extension envoie avec les cookies de session du navigateur ; sans session, elle affiche « Connexion requise » avec l'adresse à ouvrir.

## Espaces

Sur une instance à plusieurs espaces, la fenêtre et le panneau du mode bloc proposent un sélecteur d'**espace** (liste de `GET /api/spaces`, espaces en lecture seule exclus). Par défaut : le dernier espace utilisé, sinon l'espace par défaut du serveur ; l'envoi va à `/s/<espace>/share/api`. Le clic droit → **Envoyer la sélection** utilise le dernier espace utilisé. Sur une instance à un seul espace (ou un ancien serveur), pas de sélecteur : l'envoi va à `/share/api`. Après l'envoi, le message nomme l'espace et lie sa page **File d'attente** (`/s/<espace>/queue/`), où les entrées en échec s'affichent.

## Utilisation

- **Page entière** : icône de la barre d'outils, note facultative (pourquoi tu la gardes), **Envoyer la page**. Le contenu principal est extrait avec Readability (sur une copie du DOM) puis converti en Markdown ; si la page n'est pas un article (fil, application), tout le corps de la page est envoyé.
- **Sélection** : sélectionner du texte, clic droit → **Envoyer la sélection à Cortex**. Le HTML sélectionné est converti en Markdown, liens et images en URL absolues, avec l'URL de la page. Pas de note dans ce cas.
- **Bloc** : pour un seul post, commentaire ou section de newsletter dans une page qui en contient plusieurs (fil LinkedIn, X, Reddit…). Lancer le mode avec le bouton **Choisir un bloc** de la fenêtre, le clic droit → **Choisir un bloc à envoyer**, ou le raccourci **Alt+Maj+C** (modifiable dans `chrome://extensions/shortcuts`). Le bloc sous la souris est entouré (il s'ajuste sur le conteneur de post le plus proche : `article`, `[role=article]`, `[data-urn]`, `shreddit-post`, `li` ou `section` assez fournis…) ; **↑ / ↓** (ou **Alt + molette**) l'élargit ou le réduit au parent ou à l'enfant ; **Entrée** ou **clic** le choisit, **Échap** annule. Un petit panneau permet alors d'ajouter une note puis d'**Envoyer** (**Ctrl+Entrée**) ; le résultat s'y affiche. Le bloc est converti en Markdown (boutons et icônes retirés, liens et images absolus, images « data: » retirées).
  - **URL du bloc** : si le bloc contient le lien permanent de son post (LinkedIn `/feed/update/urn:li:activity:…`, ou un `data-urn` / `data-id` `urn:li:(activity|share|ugcPost):<n>` sur le bloc, ses enfants ou ses ancêtres, X `/utilisateur/status/…` autour d'une date, Bluesky, Mastodon `/@utilisateur/123`, commentaire Reddit), c'est cette URL qui est envoyée : Cortex le classe en `social` (X, Bluesky, Mastodon, LinkedIn) et dédoublonne par post. Sinon, c'est l'URL de la page. Les motifs sont dans `PERMALINKS` (`lib.js`) ; un lien vers un autre site que la page (un tweet intégré dans un article) est ignoré.
- **Titre** : pour un bloc (et une sélection sur un réseau social), le titre vient du bloc : son premier titre, sinon sa première ligne qui ressemble à une phrase (4 mots au moins ; noms, « Suivre », compteurs et dates ignorés), coupée à 80 caractères sur une limite de mot. Jamais le titre de l'onglet. La page entière garde le titre de la page.
- **Résultat** : message dans la fenêtre pour la page ; pour la sélection (et l'échec du démarrage du mode bloc), pastille « OK » (ou « ! » avec la raison en info-bulle) sur l'icône pendant quelques secondes.

Ensuite `cortex inbox` (ou la CI du dépôt de notes) ingère le fichier.

## Bookmarklet (Chrome Android, sans appli)

Même capture fine d'un bloc que l'extension, depuis le téléphone, sans rien installer : un favori `javascript:` qui porte tout son code (Turndown, `capture.js`, les motifs de permalien de `lib.js`, `snap` de `picker.js`, plus `mobile.js` pour l'interface tactile). Rien n'est chargé depuis le serveur : une page https comme LinkedIn ne peut pas joindre un serveur http du LAN (contenu mixte, CSP).

1. Ouvrir `<serveur de partage>/share/bookmarklet` sur le téléphone (lien depuis la page de partage) : la page donne le code, avec l'adresse du serveur déduite de la requête (`Host`, `X-Forwarded-Proto`, ou `SHARE_PUBLIC_URL` pour la forcer derrière un proxy).
2. **Copier le bookmarklet**, créer un favori quelconque, le modifier : nom **cortex**, URL = le code collé.
3. Sur la page à capturer : taper **cortex** dans la barre d'adresse, toucher la suggestion du favori. Toucher un bloc (les liens ne sont plus suivis), **Agrandir** / **Réduire** pour ajuster, **Envoyer** : un nouvel onglet ouvre l'appli de partage avec texte, titre et URL (permalien du post) préremplis ; ajouter la note, envoyer.

Le bloc voyage dans le fragment (`#`) de l'URL de l'appli de partage, qui n'arrive jamais au serveur (pas de limite de longueur de requête côté proxy). Au-delà de 60 000 caractères, le texte est tronqué avec une mention visible. Le bundle est construit au premier appel du serveur (`scripts/bookmarklet.ts`, `Bun.build` depuis `node_modules`), sans étape de build.

## Limites

- **Connexion** : l'envoi se fait avec la session du navigateur (`credentials: include`). Un espace privé exige d'être membre ; une redirection (session SSO expirée), un 401 ou un 403 donnent le message « Connexion requise ». L'extension ne suit pas les redirections. Le serveur répond aux origines `chrome-extension://…` (CORS), à aucune autre.
- Les liens contenus dans le texte envoyé ne sont pas suivis (contrairement aux posts reconnus par `cortex add`).
- Une URL déjà présente dans le wiki n'est pas ajoutée une deuxième fois (ni son nouveau texte).
- Mode bloc : le sélecteur ne couvre que la page principale (pas les iframes) ; une page qui double son texte pour l'accessibilité (texte masqué) peut l'envoyer en double.
- Les images « data: » sont retirées ; pas de Firefox (Manifest V3 de Chrome).
