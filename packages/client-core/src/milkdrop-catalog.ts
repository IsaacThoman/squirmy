// Generated from butterchurn-presets by packages/visualizers/build-milkdrop.mjs.

export type MilkdropPresetMeta = {
  readonly id: string
  readonly index: number
  readonly name: string
  readonly author: string
  readonly rating: number
}

export const MILKDROP_CYCLE_SOURCES = ['all', 'liked'] as const
export type MilkdropCycleSource = typeof MILKDROP_CYCLE_SOURCES[number]

export function milkdropCycleSource(value: unknown): MilkdropCycleSource {
  return value === 'liked' ? 'liked' : 'all'
}

export const DEFAULT_MILKDROP_CYCLE_SECONDS = 30
export const MILKDROP_BLEND_SECONDS = 2.7

export const MILKDROP_PRESETS: readonly MilkdropPresetMeta[] = [
  {
    "id": "yin - 191 - Temporal singularities",
    "index": 0,
    "name": "191 - Temporal singularities",
    "author": "yin",
    "rating": 5
  },
  {
    "id": "Martin - acid wiring",
    "index": 1,
    "name": "acid wiring",
    "author": "Martin",
    "rating": 0
  },
  {
    "id": "Aderrasi + Geiss - Airhandler (Kali Mix) - Canvas Mix",
    "index": 2,
    "name": "Airhandler (Kali Mix) - Canvas Mix",
    "author": "Aderrasi + Geiss",
    "rating": 5
  },
  {
    "id": "Flexi - alien fish pond",
    "index": 3,
    "name": "alien fish pond",
    "author": "Flexi",
    "rating": 4
  },
  {
    "id": "martin - angel flight",
    "index": 4,
    "name": "angel flight",
    "author": "martin",
    "rating": 0
  },
  {
    "id": "martin - another kind of groove",
    "index": 5,
    "name": "another kind of groove",
    "author": "martin",
    "rating": 5
  },
  {
    "id": "Flexi - area 51",
    "index": 6,
    "name": "area 51",
    "author": "Flexi",
    "rating": 5
  },
  {
    "id": "_Geiss - Artifact 01",
    "index": 7,
    "name": "Artifact 01",
    "author": "Geiss",
    "rating": 5
  },
  {
    "id": "Flexi + Martin - astral projection",
    "index": 8,
    "name": "astral projection",
    "author": "Flexi + Martin",
    "rating": 4
  },
  {
    "id": "martin - bombyx mori",
    "index": 9,
    "name": "bombyx mori",
    "author": "martin",
    "rating": 4
  },
  {
    "id": "flexi - bouncing balls [double mindblob neon mix]",
    "index": 10,
    "name": "bouncing balls [double mindblob neon mix]",
    "author": "flexi",
    "rating": 5
  },
  {
    "id": "Flexi + Martin - cascading decay swing",
    "index": 11,
    "name": "cascading decay swing",
    "author": "Flexi + Martin",
    "rating": 5
  },
  {
    "id": "martin - castle in the air",
    "index": 12,
    "name": "castle in the air",
    "author": "martin",
    "rating": 2
  },
  {
    "id": "Geiss - Cauldron - painterly 2 (saturation remix)",
    "index": 13,
    "name": "Cauldron - painterly 2 (saturation remix)",
    "author": "Geiss",
    "rating": 2
  },
  {
    "id": "martin - chain breaker",
    "index": 14,
    "name": "chain breaker",
    "author": "martin",
    "rating": 4
  },
  {
    "id": "Martin - charisma",
    "index": 15,
    "name": "charisma",
    "author": "Martin",
    "rating": 0
  },
  {
    "id": "Eo.S. + Phat - cubetrace - v2",
    "index": 16,
    "name": "cubetrace - v2",
    "author": "Eo.S. + Phat",
    "rating": 0
  },
  {
    "id": "shifter - dark tides bdrv mix 2",
    "index": 17,
    "name": "dark tides bdrv mix 2",
    "author": "shifter",
    "rating": 0
  },
  {
    "id": "Flexi, martin + geiss - dedicated to the sherwin maxawow",
    "index": 18,
    "name": "dedicated to the sherwin maxawow",
    "author": "Flexi, martin + geiss",
    "rating": 3
  },
  {
    "id": "_Geiss - Desert Rose 2",
    "index": 19,
    "name": "Desert Rose 2",
    "author": "Geiss",
    "rating": 5
  },
  {
    "id": "martin + flexi - diamond cutter [prismaticvortex.com] - camille - i wish i wish i wish i was constrained",
    "index": 20,
    "name": "diamond cutter [prismaticvortex.com] - camille - i wish i wish i wish i was constrained",
    "author": "martin + flexi",
    "rating": 4
  },
  {
    "id": "martin - disco mix 4",
    "index": 21,
    "name": "disco mix 4",
    "author": "martin",
    "rating": 0
  },
  {
    "id": "Geiss + Flexi + Martin - disconnected",
    "index": 22,
    "name": "disconnected",
    "author": "Geiss + Flexi + Martin",
    "rating": 5
  },
  {
    "id": "martin, flexi, fishbrain + sto - enterstate [random mashup]",
    "index": 23,
    "name": "enterstate [random mashup]",
    "author": "martin, flexi, fishbrain + sto",
    "rating": 2
  },
  {
    "id": "martin - extreme heat",
    "index": 24,
    "name": "extreme heat",
    "author": "martin",
    "rating": 5
  },
  {
    "id": "martin [shadow harlequins shape code] - fata morgana",
    "index": 25,
    "name": "fata morgana",
    "author": "martin [shadow harlequins shape code]",
    "rating": 4
  },
  {
    "id": "Milk Artist At our Best - FED - SlowFast Ft AdamFX n Martin - HD CosmoFX",
    "index": 26,
    "name": "FED - SlowFast Ft AdamFX n Martin - HD CosmoFX",
    "author": "Milk Artist At our Best",
    "rating": 3
  },
  {
    "id": "Rovastar + Loadus + Geiss - FractalDrop (Triple Mix)",
    "index": 27,
    "name": "FractalDrop (Triple Mix)",
    "author": "Rovastar + Loadus + Geiss",
    "rating": 0
  },
  {
    "id": "martin - frosty caves 2",
    "index": 28,
    "name": "frosty caves 2",
    "author": "martin",
    "rating": 5
  },
  {
    "id": "martin - fruit machine",
    "index": 29,
    "name": "fruit machine",
    "author": "martin",
    "rating": 2
  },
  {
    "id": "martin - ghost city",
    "index": 30,
    "name": "ghost city",
    "author": "martin",
    "rating": 0
  },
  {
    "id": "martin - glass corridor",
    "index": 31,
    "name": "glass corridor",
    "author": "martin",
    "rating": 5
  },
  {
    "id": "Eo.S. - glowsticks v2 05 and proton lights (+Krash′s beat code) _Phat_remix02b",
    "index": 32,
    "name": "glowsticks v2 05 and proton lights (+Krash′s beat code) _Phat_remix02b",
    "author": "Eo.S.",
    "rating": 0
  },
  {
    "id": "suksma - heretical crosscut playpen",
    "index": 33,
    "name": "heretical crosscut playpen",
    "author": "suksma",
    "rating": 5
  },
  {
    "id": "_Rovastar + Geiss - Hurricane Nightmare (Posterize Mix)",
    "index": 34,
    "name": "Hurricane Nightmare (Posterize Mix)",
    "author": "Rovastar + Geiss",
    "rating": 5
  },
  {
    "id": "martin - infinity (2010 update)",
    "index": 35,
    "name": "infinity (2010 update)",
    "author": "martin",
    "rating": 3
  },
  {
    "id": "Flexi - infused with the spiral",
    "index": 36,
    "name": "infused with the spiral",
    "author": "Flexi",
    "rating": 5
  },
  {
    "id": "Flexi + stahlregen - jelly showoff parade",
    "index": 37,
    "name": "jelly showoff parade",
    "author": "Flexi + stahlregen",
    "rating": 5
  },
  {
    "id": "TonyMilkdrop - Leonardo Da Vinci's Balloon [Flexi - merry-go-round + techstyle]",
    "index": 38,
    "name": "Leonardo Da Vinci's Balloon [Flexi - merry-go-round + techstyle]",
    "author": "TonyMilkdrop",
    "rating": 3
  },
  {
    "id": "Martin - liquid arrows",
    "index": 39,
    "name": "liquid arrows",
    "author": "Martin",
    "rating": 5
  },
  {
    "id": "TonyMilkdrop - Magellan's Nebula [Flexi - you enter first + multiverse]",
    "index": 40,
    "name": "Magellan's Nebula [Flexi - you enter first + multiverse]",
    "author": "TonyMilkdrop",
    "rating": 3
  },
  {
    "id": "martin - mandelbox explorer - high speed demo version",
    "index": 41,
    "name": "mandelbox explorer - high speed demo version",
    "author": "martin",
    "rating": 3
  },
  {
    "id": "$$$ Royal - Mashup (197)",
    "index": 42,
    "name": "Mashup (197)",
    "author": "$$$ Royal",
    "rating": 3
  },
  {
    "id": "$$$ Royal - Mashup (220)",
    "index": 43,
    "name": "Mashup (220)",
    "author": "$$$ Royal",
    "rating": 3
  },
  {
    "id": "$$$ Royal - Mashup (431)",
    "index": 44,
    "name": "Mashup (431)",
    "author": "$$$ Royal",
    "rating": 2
  },
  {
    "id": "_Mig_049",
    "index": 45,
    "name": "Mig_049",
    "author": "MilkDrop",
    "rating": 0
  },
  {
    "id": "_Mig_085",
    "index": 46,
    "name": "Mig_085",
    "author": "MilkDrop",
    "rating": 5
  },
  {
    "id": "Flexi - mindblob [shiny mix]",
    "index": 47,
    "name": "mindblob [shiny mix]",
    "author": "Flexi",
    "rating": 1
  },
  {
    "id": "Flexi - mindblob mix",
    "index": 48,
    "name": "mindblob mix",
    "author": "Flexi",
    "rating": 1
  },
  {
    "id": "flexi - mom, why the sky looks different today",
    "index": 49,
    "name": "mom, why the sky looks different today",
    "author": "flexi",
    "rating": 5
  },
  {
    "id": "cope + martin - mother-of-pearl",
    "index": 50,
    "name": "mother-of-pearl",
    "author": "cope + martin",
    "rating": 0
  },
  {
    "id": "martin - mucus cervix",
    "index": 51,
    "name": "mucus cervix",
    "author": "martin",
    "rating": 0
  },
  {
    "id": "flexi + fishbrain - neon mindblob grafitti",
    "index": 52,
    "name": "neon mindblob grafitti",
    "author": "flexi + fishbrain",
    "rating": 5
  },
  {
    "id": "Rovastar - Oozing Resistance",
    "index": 53,
    "name": "Oozing Resistance",
    "author": "Rovastar",
    "rating": 5
  },
  {
    "id": "flexi + amandio c - organic [random mashup]",
    "index": 54,
    "name": "organic [random mashup]",
    "author": "flexi + amandio c",
    "rating": 1
  },
  {
    "id": "flexi + amandio c - organic12-3d-2.milk",
    "index": 55,
    "name": "organic12-3d-2",
    "author": "flexi + amandio c",
    "rating": 5
  },
  {
    "id": "Zylot - Paint Spill (Music Reactive Paint Mix)",
    "index": 56,
    "name": "Paint Spill (Music Reactive Paint Mix)",
    "author": "Zylot",
    "rating": 3
  },
  {
    "id": "flexi - patternton, district of media, capitol of the united abstractions of fractopia",
    "index": 57,
    "name": "patternton, district of media, capitol of the united abstractions of fractopia",
    "author": "flexi",
    "rating": 5
  },
  {
    "id": "Phat+fiShbRaiN+Eo.S_Mandala_Chasers_remix",
    "index": 58,
    "name": "Phat+fiShbRaiN+Eo.S_Mandala_Chasers_remix",
    "author": "MilkDrop",
    "rating": 5
  },
  {
    "id": "Flexi + amandio c - piercing 05 - Kopie (2) - Kopie",
    "index": 59,
    "name": "piercing 05 - Kopie (2) - Kopie",
    "author": "Flexi + amandio c",
    "rating": 4
  },
  {
    "id": "flexi + geiss - pogo cubes vs. tokamak vs. game of life [stahls jelly 4.5 finish]",
    "index": 60,
    "name": "pogo cubes vs. tokamak vs. game of life [stahls jelly 4.5 finish]",
    "author": "flexi + geiss",
    "rating": 5
  },
  {
    "id": "Aderrasi - Potion of Spirits",
    "index": 61,
    "name": "Potion of Spirits",
    "author": "Aderrasi",
    "rating": 5
  },
  {
    "id": "Flexi - predator-prey-spirals",
    "index": 62,
    "name": "predator-prey-spirals",
    "author": "Flexi",
    "rating": 1
  },
  {
    "id": "Martin - QBikal - Surface Turbulence IIb",
    "index": 63,
    "name": "QBikal - Surface Turbulence IIb",
    "author": "Martin",
    "rating": 4
  },
  {
    "id": "Geiss - Reaction Diffusion 2",
    "index": 64,
    "name": "Reaction Diffusion 2",
    "author": "Geiss",
    "rating": 0
  },
  {
    "id": "martin - reflections on black tiles",
    "index": 65,
    "name": "reflections on black tiles",
    "author": "martin",
    "rating": 5
  },
  {
    "id": "Unchained - Rewop",
    "index": 66,
    "name": "Rewop",
    "author": "Unchained",
    "rating": 5
  },
  {
    "id": "suksma - Rovastar - Sunflower Passion (Enlightment Mix)_Phat_edit + flexi und martin shaders - circumflex in character classes in regular expression",
    "index": 67,
    "name": "Rovastar - Sunflower Passion (Enlightment Mix)_Phat_edit + flexi und martin shaders - circumflex in character classes in regular expression",
    "author": "suksma",
    "rating": 4
  },
  {
    "id": "sawtooth grin roam",
    "index": 68,
    "name": "sawtooth grin roam",
    "author": "MilkDrop",
    "rating": 4
  },
  {
    "id": "high-altitude basket unraveling - singh grooves nitrogen argon nz+",
    "index": 69,
    "name": "singh grooves nitrogen argon nz+",
    "author": "high-altitude basket unraveling",
    "rating": 4
  },
  {
    "id": "Eo.S. + Zylot - skylight (Stained Glass Majesty mix)",
    "index": 70,
    "name": "skylight (Stained Glass Majesty mix)",
    "author": "Eo.S. + Zylot",
    "rating": 5
  },
  {
    "id": "Flexi - smashing fractals [acid etching mix]",
    "index": 71,
    "name": "smashing fractals [acid etching mix]",
    "author": "Flexi",
    "rating": 0
  },
  {
    "id": "Aderrasi - Songflower (Moss Posy)",
    "index": 72,
    "name": "Songflower (Moss Posy)",
    "author": "Aderrasi",
    "rating": 0
  },
  {
    "id": "Geiss - Spiral Artifact",
    "index": 73,
    "name": "Spiral Artifact",
    "author": "Geiss",
    "rating": 5
  },
  {
    "id": "Krash + Illusion - Spiral Movement",
    "index": 74,
    "name": "Spiral Movement",
    "author": "Krash + Illusion",
    "rating": 0
  },
  {
    "id": "Fumbling_Foo & Flexi, Martin, Orb, Unchained - Star Nova v7b",
    "index": 75,
    "name": "Star Nova v7b",
    "author": "Fumbling_Foo & Flexi, Martin, Orb, Unchained",
    "rating": 5
  },
  {
    "id": "Idiot - Star Of Annon",
    "index": 76,
    "name": "Star Of Annon",
    "author": "Idiot",
    "rating": 5
  },
  {
    "id": "Zylot - Star Ornament",
    "index": 77,
    "name": "Star Ornament",
    "author": "Zylot",
    "rating": 0
  },
  {
    "id": "Aderrasi - Storm of the Eye (Thunder) - mash0000 - quasi pseudo meta concentrics",
    "index": 78,
    "name": "Storm of the Eye (Thunder) - mash0000 - quasi pseudo meta concentrics",
    "author": "Aderrasi",
    "rating": 0
  },
  {
    "id": "martin - stormy sea (2010 update)",
    "index": 79,
    "name": "stormy sea (2010 update)",
    "author": "martin",
    "rating": 4
  },
  {
    "id": "flexi - swing out on the spiral",
    "index": 80,
    "name": "swing out on the spiral",
    "author": "flexi",
    "rating": 5
  },
  {
    "id": "martin - The Bridge of Khazad-Dum",
    "index": 81,
    "name": "The Bridge of Khazad-Dum",
    "author": "martin",
    "rating": 4
  },
  {
    "id": "Cope - The Neverending Explosion of Red Liquid Fire",
    "index": 82,
    "name": "The Neverending Explosion of Red Liquid Fire",
    "author": "Cope",
    "rating": 0
  },
  {
    "id": "Goody - The Wild Vort",
    "index": 83,
    "name": "The Wild Vort",
    "author": "Goody",
    "rating": 5
  },
  {
    "id": "Geiss - Thumb Drum",
    "index": 84,
    "name": "Thumb Drum",
    "author": "Geiss",
    "rating": 5
  },
  {
    "id": "Geiss, Flexi + Stahlregen - Thumbdrum Tokamak [crossfiring aftermath jelly mashup]",
    "index": 85,
    "name": "Thumbdrum Tokamak [crossfiring aftermath jelly mashup]",
    "author": "Geiss, Flexi + Stahlregen",
    "rating": 5
  },
  {
    "id": "Flexi, fishbrain, Geiss + Martin - tokamak witchery",
    "index": 86,
    "name": "tokamak witchery",
    "author": "Flexi, fishbrain, Geiss + Martin",
    "rating": 5
  },
  {
    "id": "Zylot - True Visionary (Final Mix)",
    "index": 87,
    "name": "True Visionary (Final Mix)",
    "author": "Zylot",
    "rating": 3
  },
  {
    "id": "Flexi - truly soft piece of software - this is generic texturing (Jelly) ",
    "index": 88,
    "name": "truly soft piece of software - this is generic texturing (Jelly)",
    "author": "Flexi",
    "rating": 4
  },
  {
    "id": "Unchained - Unified Drag 2",
    "index": 89,
    "name": "Unified Drag 2",
    "author": "Unchained",
    "rating": 0
  },
  {
    "id": "suksma - uninitialized variabowl (hydroponic chronic)",
    "index": 90,
    "name": "uninitialized variabowl (hydroponic chronic)",
    "author": "suksma",
    "rating": 5
  },
  {
    "id": "_Geiss - untitled",
    "index": 91,
    "name": "untitled",
    "author": "Geiss",
    "rating": 5
  },
  {
    "id": "suksma - vector exp 1 - couldn′t not",
    "index": 92,
    "name": "vector exp 1 - couldn′t not",
    "author": "suksma",
    "rating": 2
  },
  {
    "id": "ORB - Waaa",
    "index": 93,
    "name": "Waaa",
    "author": "ORB",
    "rating": 0
  },
  {
    "id": "_Aderrasi - Wanderer in Curved Space - mash0000 - faclempt kibitzing meshuggana schmaltz (Geiss color mix)",
    "index": 94,
    "name": "Wanderer in Curved Space - mash0000 - faclempt kibitzing meshuggana schmaltz (Geiss color mix)",
    "author": "Aderrasi",
    "rating": 5
  },
  {
    "id": "flexi - what is the matrix",
    "index": 95,
    "name": "what is the matrix",
    "author": "flexi",
    "rating": 5
  },
  {
    "id": "An AdamFX n Martin Infusion 2 flexi - Why The Sky Looks Diffrent Today - AdamFx n Martin Infusion - Tack Tile Disfunction B",
    "index": 96,
    "name": "Why The Sky Looks Diffrent Today - AdamFx n Martin Infusion - Tack Tile Disfunction B",
    "author": "An AdamFX n Martin Infusion 2 flexi",
    "rating": 4
  },
  {
    "id": "fiShbRaiN + Flexi - witchcraft 2.0",
    "index": 97,
    "name": "witchcraft 2.0",
    "author": "fiShbRaiN + Flexi",
    "rating": 5
  },
  {
    "id": "martin - witchcraft reloaded",
    "index": 98,
    "name": "witchcraft reloaded",
    "author": "martin",
    "rating": 3
  },
  {
    "id": "Unchained & Rovastar - Wormhole Pillars (Hall of Shadows mix)",
    "index": 99,
    "name": "Wormhole Pillars (Hall of Shadows mix)",
    "author": "Unchained & Rovastar",
    "rating": 0
  }
] as const

const presetById = new Map<string, MilkdropPresetMeta>(MILKDROP_PRESETS.map(preset => [preset.id, preset]))

export function milkdropPresetById(id: string): MilkdropPresetMeta | undefined {
  return presetById.get(id)
}

export function milkdropPreset(value: unknown): MilkdropPresetMeta {
  if (typeof value === 'string') {
    const found = presetById.get(value)
    if (found) return found
  } else if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < MILKDROP_PRESETS.length) {
    return MILKDROP_PRESETS[value]!
  }
  return MILKDROP_PRESETS[0]!
}

/** Valid liked MilkDrop presets in catalog order, dropping unknown or duplicate IDs. */
export function likedMilkdropPresets(likedIds: readonly string[] | undefined): MilkdropPresetMeta[] {
  if (!likedIds?.length) return []
  const likedSet = new Set(likedIds)
  return MILKDROP_PRESETS.filter(preset => likedSet.has(preset.id))
}

/** Active cycling pool: liked presets when selected and non-empty, otherwise all presets. */
export function milkdropPresetPool(source: MilkdropCycleSource, likedIds?: readonly string[]): readonly MilkdropPresetMeta[] {
  if (source === 'liked') {
    const liked = likedMilkdropPresets(likedIds)
    if (liked.length > 0) return liked
  }
  return MILKDROP_PRESETS
}

/** Returns a new deduplicated list of valid liked preset IDs with `presetId` toggled. */
export function toggleLikedMilkdropPreset(likedIds: readonly string[] | undefined, presetId: string): string[] {
  const normalized: string[] = []
  const seen = new Set<string>()
  for (const id of likedIds ?? []) {
    if (!presetById.has(id) || seen.has(id)) continue
    seen.add(id)
    normalized.push(id)
  }
  if (!presetById.has(presetId)) return normalized
  if (seen.has(presetId)) return normalized.filter(id => id !== presetId)
  return [...normalized, presetId]
}

export function nextMilkdropPreset(
  currentId: string,
  step = 1,
  pool: readonly MilkdropPresetMeta[] = MILKDROP_PRESETS,
): MilkdropPresetMeta {
  const activePool = pool.length > 0 ? pool : MILKDROP_PRESETS
  const count = activePool.length
  const currentIndex = activePool.findIndex(preset => preset.id === currentId)
  if (currentIndex === -1) {
    if (step < 0) {
      const fromEnd = ((count + step) % count + count) % count
      return activePool[fromEnd]!
    }
    const fromStart = step > 0 ? (step - 1) % count : 0
    return activePool[fromStart]!
  }
  const nextIndex = ((currentIndex + step) % count + count) % count
  return activePool[nextIndex]!
}

export function randomMilkdropPreset(
  excludeId?: string,
  rng: () => number = Math.random,
  pool: readonly MilkdropPresetMeta[] = MILKDROP_PRESETS,
): MilkdropPresetMeta {
  const activePool = pool.length > 0 ? pool : MILKDROP_PRESETS
  const count = activePool.length
  if (count <= 1) return activePool[0]!
  const excluded = excludeId ? activePool.findIndex(preset => preset.id === excludeId) : -1
  const span = excluded === -1 ? count : count - 1
  const raw = Math.floor(Math.max(0, Math.min(0.999999999, rng())) * span)
  const index = excluded !== -1 && raw >= excluded ? raw + 1 : raw
  return activePool[index]!
}

export function cycleMilkdropPreset(
  currentId: string,
  options: {
    source?: MilkdropCycleSource
    likedIds?: readonly string[]
    randomize?: boolean
    rng?: () => number
  } = {},
): MilkdropPresetMeta {
  const pool = milkdropPresetPool(options.source ?? 'all', options.likedIds)
  if (options.randomize) return randomMilkdropPreset(currentId, options.rng, pool)
  return nextMilkdropPreset(currentId, 1, pool)
}
