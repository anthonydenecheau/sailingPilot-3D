# vr3D — vue 3D en direct d'un bateau de course au large

Vue 3D temps réel d'un bateau (Class40, IMOCA, Ocean Fifty, Ultim), alimentée par des API :
position, cap, vitesse, type de bateau, voile envoyée, équipements (foils…), vent, mer et
couverture nuageuse. Le soleil, la lune (position et phase), les étoiles et les constellations sont
calculés à partir de la position et de l'heure.

Stack : TypeScript + Three.js + Vite. Rendu volontairement simple : chaque élément visuel est un
module isolé, prévu pour être remplacé par un rendu plus riche.

```bash
npm install
npm run dev        # http://localhost:5173  (?source=sim par défaut, ?source=api pour les vraies API)
npm run build
```

### Docker

```bash
make demarrer      # construit l'image et lance l'appli : http://localhost:8080 (PORT=9000 make demarrer pour changer)
make arreter       # arrête le conteneur
make logs          # journaux nginx
make dev           # serveur Vite à chaud dans un conteneur : http://localhost:5174
make               # liste des commandes
```

L'image construit l'appli avec Node puis la sert avec nginx (~75 Mo). `.env*` n'est pas copié dans l'image :
les variables `VITE_…` (clés d'API) étant figées au build, il faudra les passer explicitement le jour où
l'appli se branchera aux vraies API.

## Architecture

```
src/
  config.ts                 ← point de branchement des vraies API (sources + polaires)
  data/
    types.ts                ← modèle de données et conventions d'unités
    boats.ts                ← caractéristiques par type de bateau (mono/tri, dimensions, foils)
    polar.ts                ← polaires multi-voiles, lecture .pol/.csv, interpolation, bonus équipements
    polar-registry.ts       ← cache des polaires par type de bateau (repli sur l'exemple)
    polars/sample.ts        ← polaires d'EXEMPLE générées (pas des valeurs réelles)
    hub.ts                  ← fusion des sources, estime entre deux mises à jour, lissage, valeurs dérivées
    geo.ts                  ← calculs géographiques et angulaires
    coast.ts                ← trait de côte (distance à terre, à terre ou en mer)
    wildlife.ts             ← faune : habitats des espèces, tirage des rencontres
    sources/
      source.ts             ← interfaces DataSource / PolarSource
      simulated.ts          ← simulateur (sert tant que les API ne sont pas branchées)
      http.ts               ← adaptateur HTTP générique (polling) + chargeur de polaires
  astro/astro.ts            ← soleil, nom de la phase de la lune (bibliothèque suncalc)
  astro/moon.ts             ← lune vue du bateau : position, distance, taille apparente
  astro/stars.ts            ← étoiles réelles, constellations visibles, orientation du ciel (temps sidéral, précession)
  scene/
    environment.ts          ← palette de couleurs, ciel, lumières
    sky/sky.ts, sky/stars.ts ← atmosphère, nuages, soleil, lune ; étoiles et tracé des constellations
    ocean/spectrum.ts       ← spectre JONSWAP (mer + clapot) sur 3 cascades, échantillonneur CPU de la houle
    ocean/simulation.ts     ← océan FFT sur GPU : évolution du spectre, FFT inverse, écume de déferlement
    waves.ts                ← état de la mer : reconstruit le spectre quand les conditions changent, fait défiler la mer
    ocean.ts                ← surface de la mer : déplacement FFT + sillage, reflets, transparence des crêtes, écume
    boat.ts / sail.ts       ← bateau (interface BoatModel) et voiles paramétriques animées
    boat-asset.ts           ← modèles 3D détaillés (GLB), peinture du thème, calage des voiles
                              (tissu translucide à contre-jour, lattes, ris automatiques selon le vent apparent)
    rig.ts                  ← pose du bateau sur l'eau : cap, gîte, tangage, roulis, vol sur foils
    breakers.ts             ← embruns arrachés aux crêtes qui déferlent (particules)
    wake.ts                 ← sillage : carte vue du dessus (écume + vagues de Kelvin) lue par la mer
    sky/sky.ts, sky/noise.ts ← ciel physique (diffusion Rayleigh/Mie) et nuages volumétriques
    spray.ts                ← embruns d'étrave
    rain.ts                 ← pluie autour du bateau
    gusts.ts                ← risées (rafales et molles) sur l'eau et au bateau
    particles.ts            ← matériau commun des gouttes et embruns
    flag.ts                 ← pavillon en tête de mât
    cameras.ts              ← Tactique / Poursuite / Étrave / Cockpit / À l'abri
    instruments.ts          ← écran du cockpit, écrans de l'abri (valeurs en direct)
    drops.ts                ← champ de gouttes (simulation + carte des normales), pour la vue et les vitres
    lens.ts                 ← gouttes sur la vue embarquée (réfraction de l'image)
    hull-volume.ts          ← intérieur des coques, relevé sur le modèle : la mer y est effacée
    shelter.ts              ← abri (cockpit fermé) : vitres, aménagement, objets du joueur
    fauna/models.ts         ← cétacés, oiseaux et poissons volants construits en code
    fauna/index.ts          ← comportements des animaux, gerbes et souffles
    quality.ts              ← niveaux de qualité graphique (Nestor / Éco / Standard / Élevé)
  themes/
    theme.ts                ← format des thèmes, thème par défaut, catalogue joueur → thème
    paint.ts                ← textures dessinées : bordé, voiles (logos, pièces, effilochage), pavillon
  atelier/                  ← page atelier.html : création de thèmes sans outil 3D
  ui/hud.ts                 ← bandeau, panneau Données, panneau Simulation
```

### Flux de données

`DataSource` (une par API) → `DataHub` → `WorldState` à chaque image → rendu.

- Plusieurs API peuvent coexister : chacune ne fournit que ce qu'elle connaît (`boat`, `wind`, `sea`, `sky`).
- Les API publient rarement (toutes les 30 s, 10 min…) : le hub extrapole la position à l'estime et
  corrige en douceur à l'arrivée d'une nouvelle donnée, sans saut visible.
- Le bateau reste à l'origine de la scène ; la mer, les nuages et les embruns défilent.

### Conventions (à respecter dans chaque adaptateur)

Angles en degrés, 0 = Nord, sens horaire ; vent et vagues = direction d'où ils **viennent** ;
vitesses en nœuds ; hauteurs en mètres ; heure en UTC. Gîte positive = tribord dans l'eau
(si l'API ne la donne pas, elle est estimée depuis le vent apparent et le type de bateau).

## Brancher une API

Dans `src/config.ts`, ajouter des `PollingHttpSource` avec une fonction `map` qui convertit la
réponse JSON (exemple complet en tête de `src/data/sources/http.ts`). Le champ `type` du bateau doit
valoir `class40`, `imoca`, `oceanFifty` ou `ultim` : il choisit le modèle 3D et la polaire.

Les polaires se chargent par type de bateau via `HttpPolarSource` : soit un JSON au format `Polar`,
soit un fichier `.pol` par voile. Les bonus d'équipement (foils…) sont décrits par des
`EquipmentModifier` (plage TWA/TWS et pourcentage).

## Remplacer le rendu

- **Bateau** : implémenter `BoatModel` (`scene/boat.ts`) avec un modèle GLTF par type de bateau ;
  le placement sur l'eau (`rig.ts`) reste inchangé.
- **Mer, ciel, nuages, vent, embruns** : chaque module expose `update(...)` avec les données dont il a
  besoin ; on peut le remplacer sans toucher au reste.

## Mer (océan FFT)

Méthode de Tessendorf, celle des films et des jeux :

- **Spectre** : JONSWAP calé pour que la hauteur significative soit exactement celle des données
  (Hs = 4√m0), avec la période et la direction de la mer, plus un clapot de vent dans l'axe du vent réel
  (son énergie est prise sur le total). Phases aléatoires fixes : quand les conditions changent, la mer
  se transforme sans saut.
- **3 cascades** (tuiles de 700 m, 130 m, 27 m, grilles 256×256) sur des bandes de longueur d'onde
  disjointes : houle, vagues moyennes, rides. Pas de motif répété visible.
- **GPU** : à chaque image, évolution du spectre puis FFT inverse (96 passes au total), qui donne la
  hauteur, le déplacement horizontal (crêtes pointues), les pentes et le jacobien.
- **Déferlement** : là où la surface se replie (jacobien bas), de l'écume est injectée puis s'estompe ;
  le seuil et la durée de vie dépendent du vent (pas de moutons par petit temps, nombreux au-delà de 30 nds).
- **Bateau** : la houle (cascade 0) est recalculée sur le CPU avec les mêmes coefficients, ce qui donne
  exactement la hauteur affichée (écart ≤ 1 mm) sans relire la carte graphique.

- **Gros temps** (effets croissant avec le vent) :
  - crêtes penchées sous le vent : le haut de la vague est poussé, la face avant se creuse et la vague « roule » ;
  - écume qui dévale la face avant des crêtes qui déferlent ;
  - traînées d'écume alignées sur le vent au-delà de ~26 nds (Beaufort 7-8), plus denses là où ça déferle ;
  - embruns (`breakers.ts`) : toutes les 150 ms, la texture des vagues est relue de façon asynchrone pour
    trouver les crêtes qui déferlent ; des bouffées de gouttes et d'embruns fins y sont arrachées et
    emportées par le vent. Quelques éclaboussures vers 15 nds, des voiles d'embruns au-delà de 30 nds.

- **Reflet du ciel** : la mer reflète le vrai ciel (nuages compris), rendu chaque image dans une cubemap
  basse résolution (`Sky.envMap`) ; la brume d'horizon de la mer vient de la même cubemap.

Réglages dans `ocean/simulation.ts` (`chop`, `foamBias`, `foamLife`), `waves.ts`, `ocean.ts`
(`uLean`, `uStreak`) et `breakers.ts` (`intensity`, taux d'émission).

## Sillage

`scene/wake.ts` garde l'historique des positions de l'étrave et de la poupe de chaque coque dans l'eau
(en coordonnées « mer », donc le sillage reste posé sur l'eau) et le dessine chaque image dans une
texture de 640 m centrée sur le bateau :

- **écume de poupe** : dense derrière le bateau, s'élargit puis se déchire en plaques en vieillissant ;
- **vagues de Kelvin** : deux bras issus de l'étrave à 19,47° (plus fermés à grande vitesse, d'après le
  nombre de Froude), découpés en vagues divergentes obliques ; vague d'étrave blanche près de la coque ;
- **dépendances** : vitesse (intensité, longueur d'onde λ = 2πU²/3g), taille du bateau, état de la mer
  (dispersion plus rapide, bras effacés par mer formée), vol sur foils (sillage réduit), flotteur au vent
  d'un trimaran hors de l'eau (pas de sillage).

Débogage : `vr3d.ocean.mat.uniforms.uDebugWake.value = 1` affiche la carte (rouge = crêtes,
bleu = creux, vert = écume).

## Documentation

- [docs/API.md](docs/API.md) : annuaire des API attendues (champs, unités, fréquences, exemples).
- [docs/MATERIEL.md](docs/MATERIEL.md) : configuration matérielle minimale et recommandée, mesures.

## Qualité graphique

Le menu *Qualité graphique* du panneau Données règle ce qui pèse sur le GPU. Le choix est
mémorisé dans le navigateur, et Standard est le réglage par défaut.

| | Nestor | Éco | Standard | Élevé |
|---|---|---|---|---|
| Résolution (× écran logique) | 0,75 | 1 | 1,5 au plus | 2 au plus |
| Maillage de la mer | 192 × 192 | 320 × 320 | 480 × 480 | 640 × 640 |
| Ciel et nuages | × 0,6, 16 pas | × 0,6, 16 pas | × 0,7, 16 pas | × 0,8, 16 pas |
| Câbles et ombres des voiles stabilisés | oui | oui | non | non |
| Carte d'ombre / de sillage | sans ombres / 256 px | 1024 / 512 px | 2048 / 1024 px | 2048 / 1024 px |

Nestor vise un GPU intégré ancien (Intel UHD 630 du serveur Nestor) : environ 30 % de calcul
graphique de moins qu'Éco. Mesuré sur Intel Iris Xe : Éco 29, Standard 20 et Élevé 14 images/s
(détails dans `docs/MATERIEL.md`).

**Ciel stabilisé** (tous les niveaux) : le ciel est calculé dans une image réduite, puis moyenné d'une image à
l'autre sur environ 0,5 s. L'image précédente est recalée sur la rotation de la caméra et la dérive des nuages.
Les nuages n'ont donc plus de grain qui scintille ; soleil, lune et étoiles restent dessinés en pleine
résolution. **Gréement stabilisé** (Nestor, Éco) : les câbles (2 cm de rayon) sont élargis à 1,6 px au moins et rendus
translucides d'autant, sinon ils apparaissent en pointillés mouvants ; une marge d'ombre évite les rayures
d'auto-ombrage sur les voiles et la coque. Réglages dans `quality.ts` (`skyScale`, `steadyRig`).

## Console

`window.vr3d` donne accès au hub, au simulateur, aux polaires, au bateau et aux caméras pour le
débogage (ex. `vr3d.sim.settings.boatType = 'ultim'`).

## Modèles 3D des bateaux

Fichiers : `public/models/boats/<type>.glb` (`imoca`, `class40`, `oceanFifty`, `ultim`), à l'échelle réelle.
Chargés en arrière-plan au démarrage et à chaque changement de type ; le modèle procédural sert en attendant
(ou si le fichier manque).

- **Repère** : le fichier (étrave vers -X) est ramené au repère bateau, coque centrée, flottaison à y = 0
  (réglage `WATERLINE` par type dans `boat-asset.ts`).
- **Pièces mobiles** : bôme (tourne autour du mât), quille (bascule sur l'IMOCA), foils séparés bâbord / tribord
  (celui au vent se relève). Coque, mât, gréement dormant, flotteurs et accastillage sont fixes.
- **Voiles** : celles du fichier sont figées (exportées sans animation) ; elles ne sont pas affichées mais servent
  à caler les voiles animées (amure, drisse, bordure, rond de chute) : grand-voile, focs (J1 / J2 / J3),
  Code 0 et spi.
- **Peinture** : les fichiers n'en ont pas (coque d'un seul blanc). Elle vient du thème (voir « Thèmes ») :
  bordé peint par projection le long du bateau, pont reconnu à ses faces horizontales, mât au-dessus du pont.
- **Compression** : les originaux (`assets-sources/models/originaux/<type>.glb`, 6 à 8 Mo) deviennent des fichiers
  de 0,5 à 0,9 Mo. L'outil retire les pièces que l'appli n'affiche pas (enrouleurs, voiles inutilisées), passe les
  images en WebP et compresse les formes (meshopt) ; écart de moins d'un millimètre. Pour ajouter un bateau, déposer
  son original puis :
  `cd assets-sources/compression && npm install && node compresser.mjs <type>`.
  Si l'appli doit un jour afficher une pièce retirée, changer `SKIP` ou `SAILS` dans `compresser.mjs`.
- Fichiers sources : `assets-sources/models/` (hors de `public/`, qui est copié tel quel dans le build).
  Trop lourds pour git (776 Mo), ils sont exclus par `.gitignore` : à sauvegarder à part.
  `bateaux.zip` contient 15 bateaux en 3 niveaux de détail ; on utilise la version `inviewer_complet`.
  `inventaire.json` et `imoca_joueur.obj` décrivent l'IMOCA simplifié (~1 300 à 1 600 triangles, variantes
  joueur / ami / pilote) : utile plus tard pour afficher d'autres bateaux au loin, pas pour la vue rapprochée.

## Ciel et nuages

- **Atmosphère** (`sky/sky.ts`) : diffusion simple Rayleigh + Mie + absorption de l'ozone, calculée pour
  chaque direction à partir de la position réelle du soleil : ciel bleu, halo, horizon clair, couchers
  rougeoyants, crépuscule. La nuit, la palette ajoute la lueur de la lune. La teinte du soleil ne vire à
  l'orangé qu'à moins de 12° de hauteur. Soleil et lune ont leur taille réelle (un demi-degré).
- **Lune** (`astro/moon.ts`) : calculée depuis le bateau et non depuis le centre de la Terre (jusqu'à 1° d'écart
  près de l'horizon), avec la réfraction de l'air. Son diamètre varie de 0,49 à 0,57° selon sa distance. Comparée
  à la NASA (JPL Horizons) sur 2026 en trois lieux, lune levée : 0,02° d'écart au plus, phase à 0,2 point près.
  Le réglage « Taille de la lune » du panneau Données l'agrandit (× 2, × 3) sans changer sa place ni sa phase.
- **Étoiles** (`astro/stars.ts`, `sky/stars.ts`) : 5 292 étoiles du catalogue de Yale (magnitude ≤ 6), à leur
  vraie place selon la date, l'heure et la position du bateau (écart de 0,005° avec la NASA). Elles
  apparaissent au crépuscule, les plus brillantes d'abord, pâlissent près de l'horizon et par clair de lune,
  et sont masquées par les nuages. Les planètes ne sont pas affichées.
- **Constellations** : le panneau Données liste celles dont au moins la moitié des étoiles du tracé sont
  au-dessus de l'horizon, avec leur direction et leur hauteur ; celles qu'on coche sont tracées et nommées
  dans le ciel, même de jour. Le choix est mémorisé dans le navigateur. Tracés et noms français :
  `assets-sources/etoiles/constellations.txt`, puis `python3 assets-sources/etoiles/construire.py`.
- **Nuages volumétriques** : couche de cumulus lancée par rayons dans une texture de bruit 3D
  Perlin-Worley (`sky/noise.ts`, générée au démarrage). Ombre propre vers le soleil, diffusion multiple
  approchée (bords dorés, liseré argenté à contre-jour), perspective aérienne au loin.
  La couverture nuageuse des données règle tout : cumulus épars → ciel chargé → plafond bas, gris et sombre.
- **Ciel couvert** : base du plafond bosselée, rouleaux étirés dans le sens du vent, zones plus ou moins
  épaisses (plus sombres dessous).
- **Ombres des nuages** : une carte d'ombre vue du dessus (12 km autour du bateau, `Sky.shadowTarget`) est
  recalculée chaque image avec la même densité de nuages que le ciel (`CLOUD_GLSL`). La mer s'assombrit
  sous les nuages (moins de reflets du soleil, eau moins lumineuse) ; une sonde au-dessus du bateau
  (`Sky.sunVisibility`) éteint progressivement le soleil sur la coque et les voiles quand une ombre passe,
  la lumière masquée revenant en lumière douce du ciel.
- **Cirrus** d'altitude étirés dans le sens du vent.
- Les nuages dérivent avec le vent (plus vite qu'en surface) et défilent quand le bateau avance.

## Rafales (risées)

Données : `WindState.gust` (nds, rafales). Absent : rafales naturelles prises à +20 % du vent moyen. Le
simulateur a un curseur « Rafales » (écart au vent moyen) ; les grains ajoutent leurs propres rafales.

- **Champ de risées** (`gusts.ts`) : ~40 cellules (rafales et molles) allongées dans le lit du vent, au front net
  sous le vent, qui avancent avec lui et vivent 1,5 à 4 min. Rendu dans une texture de 6 km autour du bateau.
- **Sur l'eau** : dans une rafale la surface se hérisse (reflets flous, eau plus sombre, plus de moutons) ; dans
  une molle elle redevient lisse et brillante. Vues du bateau, les risées qui arrivent sont des bandes sombres.
  Sous un grain, la rafale déborde du rideau de pluie.
- **Au bateau** : le champ au point du bateau donne le vent local. Dans la rafale le bateau gîte davantage,
  la grand-voile est choquée (au près et au travers), les voiles se creusent, vrillent et la chute vibre ;
  dans une molle elles se creusent moins et le spi se replie au guindant.
- Débogage : `vr3d.ocean.mat.uniforms.uDebugWake.value = 2` affiche le champ (rouge rafale, bleu molle).
- Les anciens filets de vent (traits) sont supprimés : le vent se lit sur l'eau et dans les voiles.

## Pluie et grains

Données (`SkyState`) : `precipitation` (mm/h au bateau) et `squalls` (0 à 1, activité orageuse : nombre et
force des grains alentour). Le simulateur a deux curseurs « Pluie » et « Grains ».

- **Grains** : cellules de ~2 km (cumulonimbus) dans la couche nuageuse, plus hautes, plus denses, à la base
  très sombre, avec un **rideau de pluie** strié qui tombe jusqu'à la mer. Elles dérivent avec les nuages.
- **Pluie au bateau** = la plus forte entre la pluie des données et le grain qui passe au-dessus du bateau
  (relu sur le GPU) : quand un grain arrive sur le bateau, l'averse commence puis s'arrête à son passage.
- **Rendu de la pluie** (`rain.ts`) : 16 000 traits calculés dans le shader, emportés par le vent apparent
  (de face au près, presque verticaux au portant) ; ronds et petites gerbes d'impact sur la mer ;
  visibilité réduite (brume grise, horizon qui se ferme).
- Les rafales sous grain ne sont pas inventées par le rendu : elles viendront des données de vent.

## Faune

On croise des animaux selon la position du bateau, la saison, l'heure et le hasard.

- **Côte** : `public/data/coast.json` est tiré de Natural Earth 1:110 M (domaine public), arrondi à
  0,01°. `coast.ts` en déduit la distance à terre (en milles) et si l'on est à terre. Les petites
  îles des routes de course absentes à cette échelle (Açores, Canaries, Cap-Vert, Antilles,
  Kerguelen…) sont ajoutées à la main, avec un centre et un rayon. La précision est de 10 à 20 km.
- **Espèces et habitats** (`wildlife.ts`) : chaque espèce a un poids selon la latitude, le bassin
  (Méditerranée, Atlantique Nord, Pacifique Nord), la saison et la distance à la côte. Quelques
  lieux sont connus : cachalots des Açores, globicéphales et orques à Gibraltar, baleines à bosse
  aux Antilles et au Cap-Vert en hiver. La nuit, on en voit beaucoup moins.

| Espèces | Où | Comportement |
|---|---|---|
| Dauphins commun, grand dauphin, bleu et blanc | côtes et large tempéré, Méditerranée | à l'étrave, bonds ; décrochent au-delà de ~22 nds |
| Globicéphales, orques | large, Gibraltar, hautes latitudes | groupe qui fait route, dos et aileron, souffle |
| Baleine à bosse, rorqual commun, cachalot | saisons et zones de chaque espèce | souffles (touffu, haut, oblique), sonde caudale levée, saut |
| Poissons volants | tropiques, de jour | s'envolent devant l'étrave et planent |
| Albatros | océan Austral, Pacifique Nord | grands arcs au ras des vagues, sans un battement |
| Goélands, cormorans | près des côtes | les goélands suivent le sillage ; les cormorans passent en file au ras de l'eau |
| Fous de Bassan, puffins, frégates | plateau, large, tropiques | les fous tournent puis plongent en piqué ; les frégates planent très haut |

- **Tirage** : c'est un processus de Poisson (environ une rencontre en mer toutes les 2 à 3 min et
  une dans les airs toutes les 2 min, au réglage « normale »). Il y a au plus 1 rencontre en mer
  et 2 dans les airs à la fois, avec un temps mort entre deux. Chaque rencontre s'annonce en
  haut de l'écran (ex. « 8 dauphins communs à tribord »).
- **Réglages** (panneau Données) : la ligne *Faune* donne la distance à la côte et les espèces du
  coin. Le curseur *Rencontres avec la faune* va de « aucune » à « très fréquente ». Le bouton
  *Faire venir un animal du coin* force une rencontre.
- **Tailles** : réelles, à la même échelle que le bateau (dauphin commun 2,0 à 2,5 m, grand dauphin 2,7 à
  3,5 m, orque 6 à 8 m, rorqual 18 à 21 m, pour un IMOCA de 18,3 m).
- **Rendu** : les modèles sont construits en code, sans fichier. Un cétacé est un corps à section
  elliptique avec ses nageoires ; ses couleurs (sablier du dauphin commun, taches de l'orque) sont
  peintes par sommet, et sa queue ondule dans le shader. Les ailes des oiseaux ont deux
  articulations, pour battre, planer ou se replier en piqué. Les animaux qui nagent sur place
  restent fixes sur la mer pendant que le bateau passe ; ceux qui l'accompagnent se placent par
  rapport à lui.
- Console : `vr3d.wildlife.call('orque')` fait venir une espèce donnée,
  `vr3d.wildlife.present()` liste les espèces du coin.

## Embruns d'étrave

`spray.ts`, pour chaque coque en contact avec l'eau (flotteur sous le vent des trimarans) :
moustache continue (∝ vitesse^1,5 et mer), gerbes quand l'étrave plonge dans une vague (vitesse verticale
relative à la surface), voile fin emporté par le vent apparent. Les gouttes s'illuminent à contre-jour.

## Thèmes (personnalisation des bateaux)

Un thème décrit l'apparence d'un bateau, quelle que soit sa classe : un fichier `public/themes/<id>/theme.json`
et ses images (SVG ou PNG) dans le même dossier, ou intégrées au JSON (adresses `data:`).
`public/themes/catalogue.json` liste les thèmes et associe chaque joueur à son thème :

```json
{ "themes": ["pirate", "poseidon"], "joueurs": { "pirate-d-aghmat": "pirate", "ulysse92": "poseidon" } }
```

- **Choix du thème** : `boat.skin` dans les données (identifiant, ou `aucun`) ; sinon le thème du joueur
  `boat.player` ; sinon l'apparence par défaut de la classe. Simulation : champs « Joueur » et « Thème ».
  `?theme=<id>` dans l'adresse impose un thème.
- **Coque** : couleur du bordé (dégradé vers le livet), bande de flottaison, carène, liseré, finition
  (mat, satiné, brillant, métal), motifs superposés (bordages, écailles, frise grecque, carbone) et décors.
  La coque est peinte par projection le long du bateau : un même thème va sur les 4 classes. Les décors sont
  à la même place des deux côtés et toujours lisibles ; `versEtrave` retourne l'image à bâbord.
- **Pont, mât, appendices** : couleurs, lattes de pont, finition des appendices.
- **Voiles** : couleur de toile (dégradé vers la bordure), translucidité, ralingues, pièces rapiécées,
  chute effilochée, logos par voile (`gv`, `foc`, `spi`, `toutes`). La largeur d'un logo est une part
  de la largeur de la voile, ce qui lui garde la même allure sur toutes les classes.
- **Extras** : pavillon en tête de mât (il flotte dans le vent apparent), fanal de poupe et sillage
  lumineux (bioluminescence) la nuit.
- **Intérieur** (section `interieur`, vue « À l'abri ») : couleur et matière des parois (`uni`, `bois`,
  `carbone`, `nacre`), sol, sièges, pouf, toile ou carbone de la capote (`capote`, Class40 et Ocean Fifty), lumière de nuit, images collées sur la cloison ou les parois
  (`mur` : `cloison`, `babord`, `tribord`), objets (`perroquet`, `nounours`, `coquillage`, `lanterne`).
- Thèmes fournis : **Pirate** (`pirate-d-aghmat`) et **Poséidon** (`ulysse92`), avec des dessins originaux.

### Atelier

`atelier.html` (lien dans le panneau Simulation) : un bateau qui tourne, toutes les couleurs et tous
les réglages, l'import de décors, de logos et de pavillon, l'import et l'export du JSON.
- Le thème en cours est gardé dans le navigateur. Il est aussi proposé à la vue 3D sous le nom « atelier » :
  le bouton « Voir en mer » l'ouvre, et la vue se repeint à chaque modification.
- Le JSON exporté intègre ses images. Pour le publier, déposez-le sous `public/themes/<id>/theme.json`,
  puis ajoutez l'identifiant (et les joueurs) dans `catalogue.json`.
- Les images PNG et JPEG sont ramenées à 1 024 px au plus, pour garder le JSON léger ; préférez le SVG.
- « Vue intérieure » (tous les bateaux) : on s'assoit dans l'abri pour régler la section « Intérieur (abri) » ;
  glisser pour regarder autour.

## Vue poursuite

Bouton « Poursuite » : derrière le bateau, suit le cap. Glisser pour tourner tout autour (360°, en hauteur
aussi), molette pour s'approcher ou s'éloigner ; la caméra garde l'angle choisi par rapport au bateau.
Cliquer de nouveau sur le bouton d'une vue la remet dans son axe.

## Vue étrave

Bouton « Étrave » : sur le pont à l'avant, accrochée au bateau, regard vers l'arrière. Glisser pour faire
le tour complet (360°, le regard reste où on le laisse), molette pour zoomer.

## Vue cockpit

Bouton « Cockpit » : on se tient au vent, à la barre, juste derrière le roof (ou les winchs), et on change
de bord au virement.
- **Position** : trouvée dans chaque modèle 3D. Les winchs repèrent le cockpit ; on sonde ensuite la coque
  de haut en bas pour trouver le roof et le plancher. L'œil est assez haut pour voir par-dessus le roof.
  Sur l'Ultim, la sonde se trompe (toit, puis bulle fermée) : le poste est relevé à la main (`COCKPITS`
  dans `boat.ts`), debout sur le pont latéral au vent derrière la barre à roue, avec un écran de chaque
  côté sur le bord du toit ; au virement, il passe directement à l'autre roue.
- **Regard libre** : glisser pour faire le tour complet (360°), molette pour zoomer ; le regard reste où on
  le laisse (cliquer de nouveau sur « Cockpit » pour revenir vers l'avant).
- **Corps** : la tête encaisse les accélérations (vagues, variations de vitesse), est secouée quand le
  bateau tape, et garde en partie l'horizon (un tiers de la gîte compensé).
- **Instruments** : un écran sous le bord du roof (vitesse, cap, vent apparent et réel, VMG, % de la polaire,
  gîte, voile).
  Les valeurs sont amorties, rafraîchies 4 fois par seconde, et passent en rouge la nuit.
- **Gouttes** : les embruns qui passent sur le cockpit et la pluie se déposent sur la vue (aussi en vue
  Étrave). La case « Gouttes sur la caméra » du panneau Données les coupe (choix mémorisé). Chaque goutte est une petite lentille : elle montre l'image inversée et floue de ce qu'il y a
  derrière, avec un bord sombre et un reflet. Les gouttelettes collent et s'évaporent. Les grosses coulent
  vers le bas réel (selon la gîte) en laissant un chapelet de gouttelettes, et avalent celles qu'elles
  touchent. Un paquet de mer laisse un voile d'eau qui ondule. Rendu : carte des gouttes en demi-résolution,
  puis une passe de réfraction sur l'image finale, seulement quand il y a de l'eau.

## La mer et la coque

La surface de la mer est continue : sans précaution, une vague plus haute que le plancher apparaît dans le cockpit et
dans l'abri. `hull-volume.ts` relève donc chaque coque vue du dessus (cases de 5 cm : bas et haut), et le shader de la
mer efface l'eau comprise entre les deux. Les cockpits sont reconnus à leur creux entre deux hiloires ; pour un
cockpit sans hiloires, donner la zone à garder au sec dans `DRY` (`boat-asset.ts`), comme pour l'Ocean Fifty.
Une vague qui passe par-dessus le pont avant reste visible. Seule l'eau proche du bateau fait ce test (coût < 1 ms).

## Vue à l'abri

Bouton « À l'abri », pour chaque bateau (IMOCA, Class40, Ocean Fifty, Ultim), avec un regard libre
(la tête, calée, bouge moins qu'au cockpit ; le regard revient vers l'avant après 3 s) :
- **IMOCA** : assis dans le siège baquet au vent, sous la casquette du modèle ;
- **Class40** : assis sur le bloc central du cockpit (un coussin aux couleurs du thème), sous une capote de
  descente ajoutée au modèle : toile tendue sur deux arceaux inox, bord avant collé au roof (relevé par
  lancer de rayon), trois fenêtres devant, une de chaque côté, ouverte vers l'arrière. On voit par-dessus
  le roof ; la centrale, la carte et le pilote sont sous le débord du roof ;
- **Ocean Fifty** : assis sur le pouf, au bout de la nacelle centrale, sous une casquette rigide basse
  (sous la bôme) qui prolonge le dôme, vitrée devant et sur les côtés. La descente dans la paroi arrière
  du dôme est ouverte : on voit l'intérieur de la nacelle et, par la vitre du haut du dôme, l'avant ;
- **Ultim** : sous le grand toit du cockpit de la coque centrale, dans un des deux sièges baquets adossés
  à la bulle arrière ; la pente avant du toit est vitrée, les côtés restent ouverts (barres à roue et
  moulins à café du modèle de part et d'autre). Les images du thème vont sur la face avant de la
  planche de bord.
- **Abri** : construit sur le modèle 3D d'après un relevé (`SHELTERS` dans `shelter.ts` : boîtes des
  vitres ou capote, sièges, écrans, œil, zones des images). La peinture de coque découpe les vitres (pare-brise,
  hublots latéraux, hublot de toit) ; les triangles découpés tournés vers l'extérieur deviennent du verre,
  découpé au pixel près par les mêmes boîtes. L'intérieur de l'abri prend la peinture du thème.
- **Vitres** : de l'extérieur, verre fumé qui reflète le ciel. De l'intérieur, une passe dédiée réfracte
  l'image à travers les gouttes de chaque vitre (même simulation que la vue cockpit, `drops.ts`), avec la
  sérigraphie noire du bord et un voile de sel. L'eau descend la pente du pare-brise, mais le vent de la
  vitesse la fait remonter ; le pare-brise, face aux embruns, en reçoit le plus. Il ne pleut pas dedans.
- **Aménagement** : deux sièges baquets, console et joystick du pilote (il suit les coups de barre),
  planche de bord avec trois écrans (centrale, cartographie cap en haut avec la route suivie et le vent,
  pilote automatique avec consigne et angle de barre), main courante avec ruban de LED, pouf.
- **Lumière** : de jour, la lumière entre par les vitres ; de nuit, éclairage à la couleur du thème,
  écrans en rouge, lanterne qui se balance avec le bateau.
- Thèmes fournis : Pirate (boiseries, carte au trésor, perroquet, lanterne) et Poséidon (nacre, trident,
  vague, coquillage).
- **Nouveau bateau** : un relevé dans `SHELTERS` (vitres ou capote, sièges, écrans, œil, zones des
  images) suffit.
