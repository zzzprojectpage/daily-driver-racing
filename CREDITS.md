# Credits

## Car models (CC BY 4.0 — https://creativecommons.org/licenses/by/4.0/)

All four were changed for this game: scaled to real size, re-centred, split into body, wheels and
steering wheel, car paint given a clearcoat, textures capped at 2048 px.

- "Renault Logan" by tiunov.se — https://sketchfab.com/3d-models/renault-logan-f5ae16799df040d88ad155fb3fc7aacb
  (also repainted metallic blue)
- "Renault Megane 2 Phase 2 Privilege Rouge Vif" by lsshikoku (@azul88007) —
  https://sketchfab.com/3d-models/renault-megane-2-phase-2-privilege-rouge-vif-50740e1ed4ff4dfd8a246fccb7729f0f
- "1999 Ford Focus" by Carrules501 (@WorthyMink6947) —
  https://sketchfab.com/3d-models/1999-ford-focus-fe2675792033479e950b3e691aebbc2d
- "Mazda 3" by Suchy2137 — https://sketchfab.com/3d-models/mazda-3-5d07aa27837243158c7e2e1ef29fefeb

The Mégane and Focus files contain material names from game mods, so where they first came from is
not certain. Keep this game private; replace them with licensed models before you share it.

Car names and brands belong to their owners. This is a private, non-commercial project.

## Textures, HDRIs, sounds

- "kloofendal_48d_partly_cloudy_puresky" (2K .hdr) — Poly Haven — CC0 — https://polyhaven.com/a/kloofendal_48d_partly_cloudy_puresky
- "Asphalt 02" (asphalt_02, 2K diffuse/normal/roughness jpg) — Rob Tuytel, Poly Haven — CC0 — https://polyhaven.com/a/asphalt_02

## Fifth car

- "Dacia/Renault Logan Politia - High-Poly" — file supplied by the owner
  (`daciarenault_logan_politia_-_high-poly.glb`); author and licence not recorded. Changed for this game:
  textures 4096 → 2048 px, scaled to a 2.63 m wheelbase, split into body/wheels/calipers/steering wheel,
  tyres decimated. Private use only until the author and licence are known.
- "2026 Dacia Logan Ollis Garage Racing" — file supplied by the owner
  (`2026_dacia_logan_ollis_garage_racing.glb`); author and licence not recorded. Changed for this game:
  one 4096 px texture → 2048 px, split into body/wheels/calipers/steering wheel. The livery carries
  real sponsor and game logos: private use only.

## Parts swapped onto the blue Logan (2026-11-28)

The blue Logan (`assets/cars/logan`) now carries headlights, taillights, brakes and Dacia logos from
"2026 Dacia Logan Ollis Garage Racing", and the interior and steering wheel from
"Dacia/Renault Logan Politia - High-Poly" (both above; author and licence unknown, private use only).
The version before the swap is kept as `assets/downloads/logan-tiunov/logan_game_v1_before_parts.glb`.

## Maps (2026-11-28)

### New York · I-95
- "[FIXED] New York, Highway Interstate 95" by 99.Miles, Sketchfab, **Free Standard** licence:
  https://sketchfab.com/3d-models/f668f36f01d44a6cae4b6bfa2f9b3021 . The model page carries the
  author's **NoAI** notice ("may not be used in datasets for, in the development of, or as inputs to
  generative AI programs"). Changed for this game (tools/maps/bl_build_i95.py): scaled to metres
  (x 0.27), textures capped at 2K/1K, collision meshes and edge barriers added.
- Apartment-building facades on that map (replacing the model's baked building textures), cut from
  Wikimedia Commons photos (tools/maps/make_photo_facades.py, assets/downloads/photo-facades-nyc):
  - "St. Elizabeth's Hospital 689 Fort Washington Avenue.jpg" by Beyond My Ken, CC BY-SA 4.0 —
    https://commons.wikimedia.org/wiki/File:St._Elizabeth%27s_Hospital_689_Fort_Washington_Avenue.jpg
  - "Bogardus Pl West jeh.jpg" by Jim.henderson, CC0 —
    https://commons.wikimedia.org/wiki/File:Bogardus_Pl_West_jeh.jpg
  Roofs: Poly Haven rough_concrete (CC0).

### București · Unirii
- Streets, buildings, parks, water, trees, lamps, traffic lights and tram lines:
  © OpenStreetMap contributors, ODbL 1.0 — https://www.openstreetmap.org/copyright
- Facade and shopfront textures cut from photos on Wikimedia Commons (tools/maps/make_photo_facades.py):
  - "35 Bulevardul Gheorghe Magheru, Bucharest (01).jpg" by Neoclassicism Enthusiast, CC BY-SA 4.0 —
    https://commons.wikimedia.org/wiki/File:35_Bulevardul_Gheorghe_Magheru,_Bucharest_(01).jpg
  - "22, Calea Victoriei, Bucharest (Romania).jpg" by Neoclassicism Enthusiast, CC BY-SA 4.0 —
    https://commons.wikimedia.org/wiki/File:22,_Calea_Victoriei,_Bucharest_(Romania).jpg
  - "41 Bulevardul Gheorghe Magheru, Bucharest (01).jpg" by Neoclassicism Enthusiast, CC BY-SA 4.0 —
    https://commons.wikimedia.org/wiki/File:41_Bulevardul_Gheorghe_Magheru,_Bucharest_(01).jpg
  - "Bucharest - Grand Hotel du Boulevard -2001.jpg" by Joe Mabel, CC BY-SA 3.0 —
    https://commons.wikimedia.org/wiki/File:Bucharest_-_Grand_Hotel_du_Boulevard_-2001.jpg
  The facade textures made from them (assets/downloads/photo-facades) are shared under the same
  licences (CC BY-SA). Some shopfronts show real shop names and logos.
- Trees: rendered from Poly Haven models "Jacaranda Tree" and "Tree Small 02" (CC0) —
  https://polyhaven.com/a/jacaranda_tree , https://polyhaven.com/a/tree_small_02
- Ground, road, grass, concrete, stone and roof textures: Poly Haven (CC0) — asphalt_02, concrete_pavers,
  patterned_paving, grass_ground, concrete_wall_008, castle_brick_02_white, rough_concrete,
  clay_roof_tiles_02 (https://polyhaven.com/textures).
