# vr3D — Configuration matérielle

Mis à jour le 19 décembre 2026.

## Résumé

vr3D est limité par la carte graphique, pas par le processeur. Le menu **Qualité graphique** (panneau Données) propose quatre niveaux : Nestor, Éco, Standard et Élevé. Un GPU intégré récent (Intel Iris Xe) tient 29 images/s en Éco ; une carte dédiée de milieu de gamme est recommandée pour 60 images/s en Élevé.

| | Minimum (≈ 30 i/s en 720p, Éco) | Recommandé (≈ 60 i/s en 1080p, Élevé) |
| --- | --- | --- |
| Carte graphique | GPU intégré récent : Intel Iris Xe, AMD Radeon 680M, Apple M1 | dédiée de milieu de gamme : RTX 3060, RTX 4060, RX 6600, Apple M2 Pro ou mieux |
| Processeur | 4 cœurs, 2017 ou plus récent | 6 cœurs ou plus, 2020 ou plus récent |
| Mémoire vive | 8 Go | 16 Go |
| Écran | 1280 × 720 | 1920 × 1080 |
| Navigateur | Chrome, Edge ou Firefox récent, WebGL 2 | idem, accélération matérielle activée |
| Connexion | 10 Mo au premier chargement | idem |

Le minimum est **mesuré** sur Iris Xe en Éco. Le recommandé est une **estimation** par rapport de puissance entre cartes, à confirmer (section « Limites et méthode de mesure »).

## Configuration minimale

Le minimum vise environ 30 images/s en 1280 × 720, en qualité Éco. Un Intel Iris Xe y arrive (29 i/s mesurées) ; en Standard, il tombe à 20 i/s et l'image devient saccadée.

- **Carte graphique** : un GPU intégré récent de la classe Intel Iris Xe (Core 11e génération et plus), AMD Radeon 680M (Ryzen 6000) ou Apple M1.
- **Fonctions graphiques** : WebGL 2 obligatoire. Le rendu dans des textures en virgule flottante (`EXT_color_buffer_float`) est utilisé quand il existe ; sinon l'océan se calcule en demi-précision.
- **Processeur** : 4 cœurs. Le calcul par image prend environ 7 ms sur un processeur de portable récent ; un processeur deux fois plus lent reste sous les 16 ms.
- **Mémoire vive** : 8 Go pour le système et le navigateur. L'application elle-même occupe environ 115 Mo de mémoire JavaScript, plus les textures en mémoire graphique.
- **Portables à deux GPU** : le navigateur prend souvent le GPU intégré par défaut. Il faut lui imposer le GPU dédié dans les réglages graphiques du système.

## Configuration recommandée

La configuration recommandée vise 60 images/s en 1920 × 1080, toutes options actives. Il faut pour cela environ 4 à 5 fois la puissance graphique d'un Iris Xe.

- **Carte graphique** : NVIDIA RTX 3060 ou RTX 4060, AMD RX 6600, Apple M2 Pro ou mieux.
- **Processeur** : 6 cœurs ou plus.
- **Mémoire vive** : 16 Go.
- **Écran 1440p ou 4K** : l'application monte au plus à 2 fois la résolution de l'écran logique. En 2560 × 1440, il faut compter environ 1,7 fois le temps du 1080p (mesuré sur Iris Xe : 61 ms contre 36 ms par image).

## Navigateurs

Tout navigateur qui gère WebGL 2 avec l'accélération matérielle peut afficher vr3D. Seul Chrome sous Linux a été essayé.

| Navigateur | État |
| --- | --- |
| Chrome, Edge (récents) | essayé sous Linux (Chrome) |
| Firefox (récent) | non essayé, WebGL 2 disponible |
| Safari 15 ou plus (macOS) | non essayé ; le rendu en virgule flottante est à vérifier |
| Tablettes et téléphones | non visés : maillage de la mer et ciel trop lourds |

- L'accélération matérielle doit être active. Si elle est désactivée, le navigateur dessine en logiciel et l'image devient très lente.
- Pour vérifier : `chrome://gpu` dans Chrome, ou `about:support` dans Firefox.

## Ce qui pèse sur le GPU

La surface de la mer coûte à elle seule environ 40 % du temps graphique en Élevé : c'est le premier levier. Le menu Qualité graphique regroupe les leviers ci-dessous ; le choix est mémorisé dans le navigateur, et Standard est le réglage par défaut.

| Élément | Ce qu'il calcule | Nestor | Éco | Standard | Élevé |
| --- | --- | --- | --- | --- | --- |
| Résolution | pixels dessinés, par rapport à l'écran logique | × 0,75 | × 1 | × 1,5 au plus | × 2 au plus |
| Surface de la mer | maillage déformé par les vagues | 192 × 192 | 320 × 320 | 480 × 480 | 640 × 640 |
| Ciel et nuages | pas de calcul des nuages par pixel | 16, image × 0,6 moyennée | 16, image × 0,6 moyennée | 16, image × 0,7 moyennée | 16, image × 0,8 moyennée |
| Ombres | ombre portée du soleil (bateau sur le pont et l'eau) | aucune | 1024 px | 2048 px | 2048 px |
| Sillage | carte vue du dessus | 256 px | 512 px | 1024 px | 1024 px |
| Océan FFT | 3 échelles de 256 × 256 | identique | identique | identique | identique |

- Le processeur n'est pas un frein : environ 7 ms par image, contre 25 à 60 ms pour le GPU sur Iris Xe.
- En Éco, la zone de mer fine autour du bateau rétrécit (≈ 80 m de rayon au lieu de 160 m) : les vagues lointaines sont un peu moins détaillées.
- À tous les niveaux, le ciel est calculé dans une image réduite puis moyenné sur environ 0,5 s : les nuages ne scintillent plus, pour un temps graphique équivalent (Iris Xe, 1024 × 768 : Éco 14 à 16 ms avant, 12 à 14 ms après ; Nestor 12 ms avant, 11 ms après).
- En Nestor, l'image est calculée aux trois quarts de la taille de la fenêtre puis agrandie par le navigateur : elle est un peu plus floue. Les ombres portées disparaissent.
- Levier non utilisé : l'océan FFT (environ 20 % du temps graphique en Éco). Le calculer une image sur deux ne gagnerait que 10 % et ferait saccader la mer. Le passer à 2 échelles ou à 128 × 128 demanderait de reconstruire la simulation des vagues.

## Afficher vr3D sur Nestor

Nestor (HP EliteDesk 800 G4, Core i7-8700, Intel UHD 630, Ubuntu Server) peut servir vr3D sans difficulté (section suivante). Pour l'**afficher** sur un écran branché à Nestor, il faut le niveau **Nestor** : l'UHD 630 est nettement moins puissant que l'Iris Xe mesuré ici.

| | Iris Xe (mesuré) | UHD 630 (estimé, × 3 environ) |
| --- | --- | --- |
| Éco, fenêtre 1280 × 720 | 17 à 25 ms par image | ≈ 55 à 75 ms (13 à 18 i/s) |
| Nestor, fenêtre 1280 × 720 | ≈ 0,7 × Éco : 12 à 14 ms | ≈ 35 à 45 ms (22 à 28 i/s) |

- Les chiffres UHD 630 sont une **estimation** par rapport de puissance : à confirmer en ouvrant vr3D sur Nestor.
- Garder une fenêtre de navigateur autour de 1280 × 720 : en plein écran 1920 × 1080, l'image compte 2,25 fois plus de pixels et le débit baisse d'environ un tiers.
- Ubuntu Server n'a pas d'interface graphique : il faut installer un environnement de bureau léger (ou un mode kiosque) et Chrome ou Firefox, avec l'accélération matérielle active (pilote Mesa `iris`, à vérifier dans `chrome://gpu`).

## Serveur d'hébergement

Le serveur ne fait que servir des fichiers statiques : un petit serveur virtuel suffit. Tout le calcul se fait dans le navigateur du spectateur.

| Besoin | Valeur |
| --- | --- |
| Logiciel | Docker, image `nginx:1.27-alpine` (`make demarrer`) |
| Processeur, mémoire | 1 cœur, 512 Mo |
| Disque | 10 Mo (site construit : environ 4 Mo, dont 2,3 Mo de modèles 3D) |
| Port | 8080 par défaut, HTTPS à placer devant (proxy) |
| Premier chargement d'un spectateur | ≈ 1 Mo de code + 0,4 à 0,6 Mo pour le modèle 3D du bateau affiché |
| Visites suivantes | quasi rien : code en cache 1 an, modèles en cache 1 jour |

- nginx compresse le code et les modèles (gzip). Les modèles sont déjà compressés à la source (meshopt et WebP, voir le README) : 8,0 Mo → 0,9 Mo pour l'IMOCA, 0,6 Mo transmis.
- Pour 1 000 nouveaux spectateurs, compter environ 1,5 à 2 Go de trafic sortant.
- Les clés d'API ne doivent pas être servies dans le code : un relais côté serveur sera nécessaire pour les API privées (voir [l'annuaire des API](API.md)).

## Limites et méthode de mesure

Une seule machine a été mesurée : un portable Intel Raptor Lake (20 threads, 61 Go de mémoire), avec Chrome qui utilisait le GPU intégré Iris Xe. Sa carte dédiée RTX 4060 Laptop n'a pas pu servir au navigateur et n'est pas mesurée.

| Qualité | Résolution de rendu | Triangles | Images/s (Iris Xe) | Temps GPU par image |
| --- | --- | --- | --- | --- |
| Éco | 1280 × 720 | 376 000 | 29 | 25 ms |
| Standard | 1920 × 1080 | 637 000 | 20 | 36 ms |
| Élevé | 2560 × 1440 | 996 000 | 14 | 61 ms |
| Nestor | 960 × 540 | 160 000 | — | ≈ 0,7 × Éco |

- Scène mesurée : IMOCA en simulation, vue Tactique, de jour, 18 nds de vent, mer de 1,8 m, 20 % de nuages, faune active.
- Images/s comptées sur 3 s ; temps GPU par requête de minuterie WebGL ; temps processeur en chronométrant la boucle d'animation (≈ 7 ms).
- Mesures faites sur un écran à densité double (résolution logique 1280 × 720). La configuration recommandée en est déduite par rapport de puissance entre cartes : elle est à confirmer sur une RTX 3060.
- Le niveau Nestor a été mesuré plus tard, dans une autre série où Éco tournait plus vite (17 à 19 ms). Dans la même scène, Nestor prend 0,69 à 0,73 fois le temps d'Éco : seul ce rapport est reporté. D'une série à l'autre, les temps varient de 20 à 30 % (position de la caméra, nuages, état du navigateur).
- À mesurer ensuite : vr3D sur Nestor lui-même (UHD 630), la vue à l'abri (vitres et gouttes), la nuit sous la pluie, l'Ultim, et un Mac.
