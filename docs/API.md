# vr3D — Annuaire des API

Mis à jour le 19 décembre 2026.

## Vue d'ensemble

vr3D a besoin de deux flux obligatoires (le **bateau** et le **vent**) et de quatre sources facultatives (mer, ciel, polaires, thèmes). Sans les facultatives, l'application prend des valeurs par défaut et continue de tourner.

| Source | Obligatoire | Fréquence conseillée | Fournit | Sans elle |
| --- | --- | --- | --- | --- |
| Bateau (course) | oui | 10 à 60 s | position, cap, vitesse, voile, équipements, joueur | rien ne s'affiche (« En attente des données ») |
| Vent | oui | 1 à 10 min | vent réel, direction, rafales | rien ne s'affiche |
| Mer | non | 10 à 60 min | hauteur, période, direction des vagues | mer de 1 m, 6 s, venant du vent |
| Ciel | non | 10 à 60 min | nuages, pluie, grains | 30 % de nuages, ni pluie ni grain |
| Polaires | non | une fois par type de bateau | vitesses par voile, bonus d'équipement | polaires d'exemple (fausses) |
| Thèmes | non | au chargement | apparence par joueur | apparence par défaut |

```mermaid
flowchart LR
  course["API de course<br/>bateau, vent (obligatoires)"] --> hub
  meteo["API météo<br/>vent, mer, ciel"] --> hub
  polaires["Polaires<br/>une fois par type de bateau"] --> hub
  hub["DataHub<br/>fusionne les sources<br/>estime entre deux positions<br/>lisse vent, mer et ciel<br/>calcule TWA, vent apparent,<br/>vitesse cible, gîte, foils"] --> rendu["Rendu 3D<br/>mer, bateau, voiles<br/>ciel, pluie, faune"]
  themes["Thèmes<br/>catalogue joueur vers thème"] -- apparence du bateau --> rendu
  local["Calculé sur place<br/>soleil, lune et phase<br/>côte et faune<br/>depuis position et heure"] --> rendu
```

L'API de course porte les deux flux obligatoires ; tout le reste enrichit l'image ou a une valeur par défaut.

- Une même API peut fournir plusieurs flux (une API de course qui donne aussi le vent, par exemple). Chaque source ne renseigne que ce qu'elle connaît ; l'application fusionne le tout.
- Entre deux mises à jour, la position est extrapolée à l'estime, et l'écart est rattrapé en douceur à l'arrivée d'une nouvelle position. Un écart de plus de 5 km fait téléporter le bateau (nouvelle course, recalage).
- Le vent, la mer et le ciel sont lissés (constante de temps 0,8 s) : un changement brutal dans les données ne fait pas sauter l'image.
- La faune et la côte ne demandent aucune API : elles sont déduites de la position, de la date et d'un fichier livré avec l'application.
- L'application passe en mode API avec `?source=api` dans l'URL ; sans ce paramètre, c'est le simulateur.

## Conventions communes

Toutes les valeurs doivent arriver dans ces unités, ou être converties par l'adaptateur de la source avant d'entrer dans l'application.

| Grandeur | Unité | Convention |
| --- | --- | --- |
| Angles (cap, vent, vagues) | degrés, 0 à 360 | 0 = Nord, sens horaire |
| Direction du vent et des vagues | degrés | d'où ils **viennent** (convention météo) |
| Vitesses (bateau, vent) | nœuds | vitesse fond pour le bateau |
| Hauteurs | mètres | hauteur significative pour les vagues |
| Périodes | secondes | — |
| Gîte | degrés | positive = tribord dans l'eau |
| Position | degrés décimaux, WGS 84 | latitude −90 à 90, longitude −180 à 180 |
| Heure | UTC | ISO 8601 (`2026-12-19T13:00:00Z`) ou horodatage Unix |
| Fractions (nuages, grains) | 0 à 1 | — |
| Pluie | mm/h | — |

- **Transport** : HTTP(S) + JSON, interrogé à intervalle régulier (`GET`). Le format exact de la réponse est libre : une fonction de conversion par source le ramène au modèle de l'application.
- **Authentification** : un en-tête par source (`Authorization: Bearer …` par exemple). Les clés se mettent dans `.env.local` sous un nom `VITE_…`. Attention : elles sont alors lisibles dans le navigateur. Une clé secrète doit passer par un relais côté serveur.
- **CORS** : l'API doit autoriser l'origine du site (`Access-Control-Allow-Origin`), ou passer par le même relais.
- **Horodatage** : chaque flux porte l'heure de sa mesure. L'heure du bateau règle aussi la position du soleil et de la lune.
- **Erreurs** : une réponse en erreur est ignorée, et la source réessaie à l'intervalle suivant. La dernière valeur reçue reste affichée.

## API Bateau

C'est le flux principal : il dit quel bateau afficher, où, dans quelle direction et sous quelle voile. Il est obligatoire, conseillé toutes les 10 à 60 s.

| Champ | Type | Obligatoire | Unité | Description |
| --- | --- | --- | --- | --- |
| `time` | date | oui | UTC | heure de la mesure |
| `type` | texte | oui | — | `class40`, `imoca`, `oceanFifty` ou `ultim` : choisit le modèle 3D, la polaire et le comportement (monocoque ou trimaran) |
| `lat` | nombre | oui | degrés | latitude |
| `lon` | nombre | oui | degrés | longitude |
| `heading` | nombre | oui | degrés | cap vrai |
| `sog` | nombre | oui | nœuds | vitesse fond |
| `sail` | texte | oui | — | voile envoyée, identifiant de la polaire (ex. `foc`, `spi_lourd`) |
| `equipment.foils` | booléen | oui | — | le bateau porte des foils |
| `equipment.hull` | booléen | oui | — | bonus générique (carène polie, voiles neuves…) |
| `player` | texte | non | — | identifiant du joueur : choisit son thème dans le catalogue |
| `skin` | texte | non | — | thème imposé (identifiant d'un thème) ; `aucun` = apparence par défaut |
| `heel` | nombre | non | degrés | gîte réelle ; sinon elle est estimée depuis le vent apparent |

- Le `type` doit valoir exactement l'une des quatre valeurs. Une classe inconnue s'affiche en IMOCA.
- Une voile absente de la polaire s'affiche comme un foc. Les voiles d'exemple sont `foc`, `foc_leger`, `trinquette`, `code0`, `spi_leger` et `spi_lourd`.
- La vitesse fond et le cap servent à l'estime entre deux mises à jour : plus ils sont justes, moins le bateau « glisse » à l'arrivée d'une nouvelle position.
- Question ouverte : l'API de course donne-t-elle la gîte, la vitesse surface ou le cap compas ? Seuls le cap vrai et la vitesse fond sont exploités aujourd'hui.

## API Vent

Le vent réel au bateau est obligatoire : il règle les voiles, la gîte, les risées sur l'eau et le vent apparent. Une mise à jour toutes les 1 à 10 min suffit ; elle peut venir de l'API de course ou d'une API météo interrogée à la position du bateau.

| Champ | Type | Obligatoire | Unité | Description |
| --- | --- | --- | --- | --- |
| `time` | date | oui | UTC | heure de la valeur (analyse ou prévision) |
| `tws` | nombre | oui | nœuds | vent réel à 10 m |
| `twd` | nombre | oui | degrés | direction d'où vient le vent |
| `gust` | nombre | non | nœuds | rafales maximales ; sinon tws + 20 % |

- L'URL d'une API météo peut contenir la position courante du bateau (`?lat=…&lon=…`) : l'application la fournit à chaque appel.
- L'angle du vent (TWA), le vent apparent et la meilleure voile sont calculés par l'application : l'API n'a pas à les donner.

## API Mer

L'état de la mer est facultatif ; il construit le spectre de l'océan (houle et clapot). Une mise à jour toutes les 10 à 60 min suffit, en général depuis la même API météo que le vent.

| Champ | Type | Obligatoire | Unité | Description |
| --- | --- | --- | --- | --- |
| `time` | date | oui | UTC | heure de la valeur |
| `waveHeight` | nombre | oui | mètres | hauteur significative (Hs) des vagues |
| `wavePeriod` | nombre | oui | secondes | période (pic ou moyenne) |
| `waveDirection` | nombre | oui | degrés | direction d'où viennent les vagues |

- Sans ce flux : 1 m, 6 s, vagues venant du vent.
- Question ouverte : la houle et la mer du vent séparées (deux hauteurs, deux périodes, deux directions) donneraient une mer plus juste. Le modèle actuel n'en prend qu'une ; il faudrait l'étendre.

## API Ciel

Le ciel est facultatif ; il règle les nuages, la lumière, la pluie et les grains autour du bateau. Une mise à jour toutes les 10 à 60 min suffit.

| Champ | Type | Obligatoire | Unité | Description |
| --- | --- | --- | --- | --- |
| `time` | date | oui | UTC | heure de la valeur |
| `cloudCover` | nombre | oui | 0 à 1 | couverture nuageuse totale |
| `precipitation` | nombre | non | mm/h | pluie au bateau ; 0 si absent |
| `squalls` | nombre | non | 0 à 1 | activité orageuse : nombre et force des grains alentour ; 0 si absent |

- Sans ce flux : 30 % de nuages, ni pluie ni grain.
- Le soleil, la lune et sa phase sont calculés à partir de la position et de l'heure : aucune API n'est nécessaire.
- `squalls` n'est pas une grandeur météo standard. Il peut se déduire du CAPE, de la probabilité d'orage ou de la pluie convective d'un modèle météo ; la règle de conversion reste à choisir.

## API Polaires

Une polaire par type de bateau, chargée une seule fois, la première fois que ce type apparaît. Elle donne la vitesse cible, la meilleure voile et l'engagement des foils. Tant qu'elle n'est pas branchée, l'application utilise des polaires d'exemple, qui ne sont pas des valeurs réelles.

Deux formats sont acceptés.

**Format JSON** : un fichier par type (`…/polars/imoca.json`) :

| Champ | Type | Description |
| --- | --- | --- |
| `boat` | texte | type de bateau |
| `sails[].id` | texte | identifiant de la voile, celui que l'API Bateau envoie dans `sail` |
| `sails[].label` | texte | nom affiché (ex. « Spi lourd (FR0) ») |
| `sails[].kind` | texte | famille pour le rendu : `jib`, `lightJib`, `staysail`, `code0` ou `spinnaker` |
| `sails[].table` | objet | `twa` (degrés), `tws` (nœuds), `speeds[i][j]` = vitesse en nœuds au TWA i et au TWS j |
| `modifiers[]` | liste | bonus d'équipement : `equipment` (`foils` ou `hull`), `label`, `factor` (1.04 = +4 %), plages `twa` et `tws`, fondu `fade` facultatif |

**Format .pol** : un fichier texte par voile, séparateurs `;`, `,`, tabulation ou espaces :

```csv
TWA\TWS;0;4;6;8;10
0;0;0;0;0;0
45;0;3.1;4.6;5.9;6.8
90;0;4.2;6.1;7.8;9.0
```

Avec ce format, la liste des voiles (`id`, `label`, `kind`) et les bonus d'équipement sont décrits dans la configuration de l'application.

- Seule la famille de voile (`kind`) compte pour le dessin : une polaire peut définir autant de voiles qu'elle veut.
- Question ouverte : qui fournit les polaires (organisateur de la course, équipes, fichiers maison) et sous quelle licence ?

## Thèmes et données statiques

Ces fichiers sont aujourd'hui servis par l'application elle-même. Ils peuvent passer derrière une API sans changer leur format.

| Fichier | Contenu | Format |
| --- | --- | --- |
| `themes/catalogue.json` | liste des thèmes et correspondance joueur → thème | `{"themes": ["pirate", …], "joueurs": {"<player>": "<thème>"}}` |
| `themes/<id>/theme.json` | apparence d'un bateau : coque, pont, mât, voiles, pavillon, intérieur | JSON décrit dans le README (section Thèmes) |
| `themes/<id>/*.svg`, `*.png` | images du thème (logos, décors, pavillon) | SVG ou PNG |
| `models/boats/<type>.glb` | modèle 3D par type de bateau | glTF binaire |
| `data/coast.json` | trait de côte pour la faune | Natural Earth 1:110 M, domaine public |
| `data/etoiles.json` | étoiles et tracé des constellations | Yale Bright Star Catalogue, 5e éd. (CDS V/50) |

- Le thème est choisi dans cet ordre : `skin` envoyé par l'API Bateau, puis le thème du `player` dans le catalogue, puis l'apparence par défaut.
- Les thèmes doivent utiliser des visuels originaux ou dont l'équipe a les droits : jamais le logo d'un sponsor ou d'une course existante sans accord.
- Question ouverte : l'API de course connaît-elle l'identifiant du joueur ? Sinon, la correspondance joueur → thème doit venir d'ailleurs (inscription, fichier tenu à la main).

## Branchement et exemple

Les API se déclarent dans `src/config.ts`. Chacune est une source interrogée à intervalle régulier, avec une fonction qui convertit sa réponse dans les champs ci-dessus.

Une réponse idéale de l'API de course, déjà dans les unités attendues :

```json
{
  "timestamp": "2026-12-19T13:00:00Z",
  "boatClass": "imoca",
  "player": "pirate-d-aghmat",
  "position": { "lat": 46.4680, "lon": -1.8293 },
  "heading": 165,
  "speed": 21.4,
  "sail": "spi_lourd",
  "options": ["foil", "hull"],
  "wind": { "tws": 18, "twd": 45, "gust": 23 }
}
```

Sa déclaration dans `src/config.ts` :

```ts
new PollingHttpSource({
  name: 'Course',
  url: 'https://exemple/api/boat/42',
  intervalMs: 30_000,
  headers: { Authorization: `Bearer ${import.meta.env.VITE_RACE_TOKEN}` },
  map: (j) => ({
    boat: {
      time: new Date(j.timestamp), type: j.boatClass, player: j.player,
      lat: j.position.lat, lon: j.position.lon, heading: j.heading, sog: j.speed,
      sail: j.sail, equipment: { foils: j.options.includes('foil'), hull: j.options.includes('hull') },
    },
    wind: { time: new Date(j.timestamp), tws: j.wind.tws, twd: j.wind.twd, gust: j.wind.gust },
  }),
});
```

Une API météo se déclare de la même façon, avec une URL calculée à la position du bateau. Elle ne renseigne que `wind`, `sea` et `sky`. Les polaires se déclarent dans `createPolarSource()`, au format JSON ou .pol.

Pour tester : ouvrir l'application avec `?source=api`. Le panneau Données affiche la source et l'âge de la dernière mise à jour.
