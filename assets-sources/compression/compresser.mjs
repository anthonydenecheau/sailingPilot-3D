/**
 * Compresse les modèles 3D des bateaux pour l'appli.
 *
 *   cd assets-sources/compression && npm install     (une seule fois)
 *   node compresser.mjs                              tous les originaux
 *   node compresser.mjs imoca ultim                  seulement ceux-là
 *
 * Entrée  : assets-sources/models/originaux/<type>.glb (hors de git, à sauvegarder à part)
 * Sortie  : public/models/boats/<type>.glb
 *
 * - retire les pièces que l'appli n'affiche jamais (même filtre que SKIP dans src/scene/boat-asset.ts) et leurs images ;
 * - des voiles du fichier, ne garde que la forme de celles qui servent à caler les voiles animées ;
 * - images en WebP ; formes quantifiées (positions à moins d'un millimètre) puis compressées (meshopt).
 */
import { readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, meshopt, prune, textureCompress, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import sharp from 'sharp';

const path = (p) => fileURLToPath(new URL(p, import.meta.url));
const IN = path('../models/originaux/');
const OUT = path('../../public/models/boats/');

/** Pièces ignorées par l'appli. */
const SKIP = /occluder|furler|bordure|etiquette/i;
/** Voiles mesurées par l'appli (loadBoatAsset) ; les autres voiles du fichier ne servent pas. */
const SAILS = /Voile_-_Gv$|Foc_Petit_Temps|Foc_Moyen|Foc_Gros_Temps|Voile_-_Reach|Spi_G$/;

await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

const asked = process.argv.slice(2);
const types = asked.length ? asked : readdirSync(IN).filter((f) => f.endsWith('.glb')).map((f) => f.slice(0, -4));
for (const type of types) {
  const doc = await io.read(`${IN}${type}.glb`);
  const dropped = [];
  for (const node of doc.getRoot().listNodes()) {
    const name = node.getName();
    const mesh = node.getMesh();
    if (!mesh) continue;
    const sail = /^Voile/.test(name);
    if (SKIP.test(name) || (sail && !SAILS.test(name))) {
      dropped.push(name);
      node.dispose();
    } else if (sail) {
      for (const p of mesh.listPrimitives()) for (const s of p.listSemantics()) if (s !== 'POSITION') p.setAttribute(s, null);
    }
  }
  await doc.transform(
    prune({ keepAttributes: false, keepLeaves: true }),
    dedup({ keepUniqueNames: true }), // l'appli choisit la peinture d'après le nom du matériau (« BoatHull »)
    weld(),
    textureCompress({ encoder: sharp, targetFormat: 'webp', quality: 88, effort: 100 }),
    meshopt({ encoder: MeshoptEncoder, level: 'medium', quantizePosition: 16, quantizeNormal: 10, quantizeTexcoord: 14 }),
  );
  await io.write(`${OUT}${type}.glb`, doc);
  const ko = (f) => Math.round(statSync(f).size / 1024);
  const a = ko(`${IN}${type}.glb`);
  const b = ko(`${OUT}${type}.glb`);
  console.log(`${type} : ${a} → ${b} Ko (÷ ${(a / b).toFixed(1)}), ${dropped.length} pièces inutilisées retirées, ${doc.getRoot().listTextures().length} images gardées`);
}
