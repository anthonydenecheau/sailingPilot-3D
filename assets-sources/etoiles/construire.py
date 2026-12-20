#!/usr/bin/env python3
"""Construit public/data/etoiles.json à partir du catalogue de Yale et du tracé des constellations.

  python3 assets-sources/etoiles/construire.py [planche.png]

- yale-bsc5-mag6.tsv : Bright Star Catalogue, 5e éd. (Hoffleit et Warren, 1991 ; CDS V/50), magnitude ≤ 6,05 ;
- constellations.txt : tracé et noms français (fait à la main).
Vérifie que chaque étoile citée existe et qu'aucun trait n'est démesuré. Avec un argument, dessine en plus
une planche de contrôle (demande Pillow).
"""
import json, math, re, sys
from pathlib import Path

ICI = Path(__file__).parent
SORTIE = ICI.parent.parent / 'public/data/etoiles.json'

stars, index = [], {}
for l in (ICI / 'yale-bsc5-mag6.tsv').read_text(encoding='utf8').splitlines():
    if not re.match(r'\s*\d+\t', l):
        continue
    hr, name, ra, de, v, bv = l.split('\t')
    if not ra.strip():
        continue  # quelques entrées du catalogue ne sont pas des étoiles (novae, amas)
    h, m, s = map(float, ra.split())
    sg = -1 if de.strip().startswith('-') else 1
    d, dm, ds = (abs(float(x)) for x in de.split())
    stars.append((round((h + m / 60 + s / 3600) * 15, 3), round(sg * (d + dm / 60 + ds / 3600), 3), float(v), float(bv) if bv.strip() else 0.5, int(hr)))
    i = len(stars) - 1
    flam, bayer, sup, cst = name[:3].strip(), name[3:6].strip(), name[6:7].strip(), name[7:].strip()
    for key in {flam, bayer, bayer + sup} - {''}:
        index.setdefault((key, cst), []).append(i)

def vec(i):
    a, d = math.radians(stars[i][0]), math.radians(stars[i][1])
    return (math.cos(d) * math.cos(a), math.cos(d) * math.sin(a), math.sin(d))

figures, erreurs = [], []
for l in (ICI / 'constellations.txt').read_text(encoding='utf8').splitlines():
    if not l.strip() or l.startswith('#'):
        continue
    code, nom, traits = l.split('|')
    seg, longs = [], []
    for chaine in traits.split(','):
        prev = None
        for tok in chaine.strip().split('-'):
            k, _, c = tok.partition('.')
            cand = index.get((k, c or code))
            if not cand:
                erreurs.append(f'{code}: {tok} introuvable')
                prev = None
                continue
            cur = min(cand, key=lambda i: stars[i][2])
            if prev is not None:
                a = math.degrees(math.acos(min(1, sum(x * y for x, y in zip(vec(prev), vec(cur))))))
                if a > 20:
                    longs.append(f'{code}: {tok} à {a:.0f}°')
                seg += [prev, cur]
            prev = cur
    figures.append((code, nom, seg))
    if longs:
        print('traits longs :', ', '.join(longs))
if erreurs:
    sys.exit('\n'.join(erreurs))
assert len(figures) == 88, len(figures)

SORTIE.write_text(json.dumps({
    'source': 'Yale Bright Star Catalogue, 5e éd. (CDS V/50), J2000 : ascension droite (°), déclinaison (°), magnitude, B-V',
    'etoiles': [x for s in stars for x in s[:4]],
    'constellations': [{'id': c, 'nom': n, 'traits': s} for c, n, s in figures],
}, ensure_ascii=False, separators=(',', ':')), encoding='utf8')
print(f'{len(stars)} étoiles, {len(figures)} constellations, {SORTIE.stat().st_size // 1024} Ko')

if len(sys.argv) > 1:
    from PIL import Image, ImageDraw
    N, T = 11, 170
    im = Image.new('RGB', (N * T, 8 * T), '#0a1020')
    dr = ImageDraw.Draw(im)
    for n, (c, nom, seg) in enumerate(figures):
        ox, oy = n % N * T, n // N * T
        V = [vec(i) for i in set(seg)]
        m = [sum(v[k] for v in V) for k in range(3)]
        r = math.sqrt(sum(x * x for x in m)); m = [x / r for x in m]
        e = (-m[1], m[0], 0); q = math.hypot(*e) or 1; e = [x / q for x in e]
        u = (m[1] * e[2] - m[2] * e[1], m[2] * e[0] - m[0] * e[2], m[0] * e[1] - m[1] * e[0])
        def P(v):
            w = sum(a * b for a, b in zip(v, m))
            return None if w < 0.3 else (-sum(a * b for a, b in zip(v, e)) / w, -sum(a * b for a, b in zip(v, u)) / w)
        R = max(0.06, max(max(map(abs, P(v))) for v in V)) * 1.1
        def S(v):
            p = P(v)
            return p and (ox + T / 2 + p[0] / R * T * 0.42, oy + T / 2 + 8 + p[1] / R * T * 0.42)
        for a, b in zip(seg[::2], seg[1::2]):
            dr.line([S(vec(a)), S(vec(b))], fill='#4f8fd0')
        for i, s in enumerate(stars):
            if s[2] < 4.6 and (p := S(vec(i))) and ox < p[0] < ox + T and oy + 14 < p[1] < oy + T:
                z = max(0.6, 3 - s[2] * 0.55)
                dr.ellipse([p[0] - z, p[1] - z, p[0] + z, p[1] + z], fill='white')
        dr.rectangle([ox, oy, ox + T, oy + T], outline='#26324a')
        dr.text((ox + 4, oy + 2), f'{c}', fill='#f6c344')
    im.save(sys.argv[1])
