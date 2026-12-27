// Generated from butterchurn-presets by packages/visualizers/build-milkdrop.mjs.
// Dynamic per-preset loaders so the web app downloads only the active preset chunk (zero eval / new Function).
export const DEFAULT_MILKDROP_PRESET_ID = "yin - 191 - Temporal singularities";

export const MILKDROP_EXTRA_IMAGE_PRESETS = new Set([]);

export function presetNeedsExtraImages(id) {
  const resolved = Object.prototype.hasOwnProperty.call(milkdropPresetLoaders, id) ? id : DEFAULT_MILKDROP_PRESET_ID;
  return MILKDROP_EXTRA_IMAGE_PRESETS.has(resolved);
}

export function cloneMilkdropPresetData(source) {
  return {
    ...source,
    baseVals: { ...source.baseVals },
    shapes: source.shapes.map(s => ({ ...s, baseVals: { ...s.baseVals } })),
    waves: source.waves.map(w => ({ ...w, baseVals: { ...w.baseVals } })),
  };
}

export const milkdropPresetLoaders = {
  "yin - 191 - Temporal singularities": () => import("./presets/p000.js"),
  "Martin - acid wiring": () => import("./presets/p001.js"),
  "Aderrasi + Geiss - Airhandler (Kali Mix) - Canvas Mix": () => import("./presets/p002.js"),
  "Flexi - alien fish pond": () => import("./presets/p003.js"),
  "martin - angel flight": () => import("./presets/p004.js"),
  "martin - another kind of groove": () => import("./presets/p005.js"),
  "Flexi - area 51": () => import("./presets/p006.js"),
  "_Geiss - Artifact 01": () => import("./presets/p007.js"),
  "Flexi + Martin - astral projection": () => import("./presets/p008.js"),
  "martin - bombyx mori": () => import("./presets/p009.js"),
  "flexi - bouncing balls [double mindblob neon mix]": () => import("./presets/p010.js"),
  "Flexi + Martin - cascading decay swing": () => import("./presets/p011.js"),
  "martin - castle in the air": () => import("./presets/p012.js"),
  "Geiss - Cauldron - painterly 2 (saturation remix)": () => import("./presets/p013.js"),
  "martin - chain breaker": () => import("./presets/p014.js"),
  "Martin - charisma": () => import("./presets/p015.js"),
  "Eo.S. + Phat - cubetrace - v2": () => import("./presets/p016.js"),
  "shifter - dark tides bdrv mix 2": () => import("./presets/p017.js"),
  "Flexi, martin + geiss - dedicated to the sherwin maxawow": () => import("./presets/p018.js"),
  "_Geiss - Desert Rose 2": () => import("./presets/p019.js"),
  "martin + flexi - diamond cutter [prismaticvortex.com] - camille - i wish i wish i wish i was constrained": () => import("./presets/p020.js"),
  "martin - disco mix 4": () => import("./presets/p021.js"),
  "Geiss + Flexi + Martin - disconnected": () => import("./presets/p022.js"),
  "martin, flexi, fishbrain + sto - enterstate [random mashup]": () => import("./presets/p023.js"),
  "martin - extreme heat": () => import("./presets/p024.js"),
  "martin [shadow harlequins shape code] - fata morgana": () => import("./presets/p025.js"),
  "Milk Artist At our Best - FED - SlowFast Ft AdamFX n Martin - HD CosmoFX": () => import("./presets/p026.js"),
  "Rovastar + Loadus + Geiss - FractalDrop (Triple Mix)": () => import("./presets/p027.js"),
  "martin - frosty caves 2": () => import("./presets/p028.js"),
  "martin - fruit machine": () => import("./presets/p029.js"),
  "martin - ghost city": () => import("./presets/p030.js"),
  "martin - glass corridor": () => import("./presets/p031.js"),
  "Eo.S. - glowsticks v2 05 and proton lights (+Krash′s beat code) _Phat_remix02b": () => import("./presets/p032.js"),
  "suksma - heretical crosscut playpen": () => import("./presets/p033.js"),
  "_Rovastar + Geiss - Hurricane Nightmare (Posterize Mix)": () => import("./presets/p034.js"),
  "martin - infinity (2010 update)": () => import("./presets/p035.js"),
  "Flexi - infused with the spiral": () => import("./presets/p036.js"),
  "Flexi + stahlregen - jelly showoff parade": () => import("./presets/p037.js"),
  "TonyMilkdrop - Leonardo Da Vinci's Balloon [Flexi - merry-go-round + techstyle]": () => import("./presets/p038.js"),
  "Martin - liquid arrows": () => import("./presets/p039.js"),
  "TonyMilkdrop - Magellan's Nebula [Flexi - you enter first + multiverse]": () => import("./presets/p040.js"),
  "martin - mandelbox explorer - high speed demo version": () => import("./presets/p041.js"),
  "$$$ Royal - Mashup (197)": () => import("./presets/p042.js"),
  "$$$ Royal - Mashup (220)": () => import("./presets/p043.js"),
  "$$$ Royal - Mashup (431)": () => import("./presets/p044.js"),
  "_Mig_049": () => import("./presets/p045.js"),
  "_Mig_085": () => import("./presets/p046.js"),
  "Flexi - mindblob [shiny mix]": () => import("./presets/p047.js"),
  "Flexi - mindblob mix": () => import("./presets/p048.js"),
  "flexi - mom, why the sky looks different today": () => import("./presets/p049.js"),
  "cope + martin - mother-of-pearl": () => import("./presets/p050.js"),
  "martin - mucus cervix": () => import("./presets/p051.js"),
  "flexi + fishbrain - neon mindblob grafitti": () => import("./presets/p052.js"),
  "Rovastar - Oozing Resistance": () => import("./presets/p053.js"),
  "flexi + amandio c - organic [random mashup]": () => import("./presets/p054.js"),
  "flexi + amandio c - organic12-3d-2.milk": () => import("./presets/p055.js"),
  "Zylot - Paint Spill (Music Reactive Paint Mix)": () => import("./presets/p056.js"),
  "flexi - patternton, district of media, capitol of the united abstractions of fractopia": () => import("./presets/p057.js"),
  "Phat+fiShbRaiN+Eo.S_Mandala_Chasers_remix": () => import("./presets/p058.js"),
  "Flexi + amandio c - piercing 05 - Kopie (2) - Kopie": () => import("./presets/p059.js"),
  "flexi + geiss - pogo cubes vs. tokamak vs. game of life [stahls jelly 4.5 finish]": () => import("./presets/p060.js"),
  "Aderrasi - Potion of Spirits": () => import("./presets/p061.js"),
  "Flexi - predator-prey-spirals": () => import("./presets/p062.js"),
  "Martin - QBikal - Surface Turbulence IIb": () => import("./presets/p063.js"),
  "Geiss - Reaction Diffusion 2": () => import("./presets/p064.js"),
  "martin - reflections on black tiles": () => import("./presets/p065.js"),
  "Unchained - Rewop": () => import("./presets/p066.js"),
  "suksma - Rovastar - Sunflower Passion (Enlightment Mix)_Phat_edit + flexi und martin shaders - circumflex in character classes in regular expression": () => import("./presets/p067.js"),
  "sawtooth grin roam": () => import("./presets/p068.js"),
  "high-altitude basket unraveling - singh grooves nitrogen argon nz+": () => import("./presets/p069.js"),
  "Eo.S. + Zylot - skylight (Stained Glass Majesty mix)": () => import("./presets/p070.js"),
  "Flexi - smashing fractals [acid etching mix]": () => import("./presets/p071.js"),
  "Aderrasi - Songflower (Moss Posy)": () => import("./presets/p072.js"),
  "Geiss - Spiral Artifact": () => import("./presets/p073.js"),
  "Krash + Illusion - Spiral Movement": () => import("./presets/p074.js"),
  "Fumbling_Foo & Flexi, Martin, Orb, Unchained - Star Nova v7b": () => import("./presets/p075.js"),
  "Idiot - Star Of Annon": () => import("./presets/p076.js"),
  "Zylot - Star Ornament": () => import("./presets/p077.js"),
  "Aderrasi - Storm of the Eye (Thunder) - mash0000 - quasi pseudo meta concentrics": () => import("./presets/p078.js"),
  "martin - stormy sea (2010 update)": () => import("./presets/p079.js"),
  "flexi - swing out on the spiral": () => import("./presets/p080.js"),
  "martin - The Bridge of Khazad-Dum": () => import("./presets/p081.js"),
  "Cope - The Neverending Explosion of Red Liquid Fire": () => import("./presets/p082.js"),
  "Goody - The Wild Vort": () => import("./presets/p083.js"),
  "Geiss - Thumb Drum": () => import("./presets/p084.js"),
  "Geiss, Flexi + Stahlregen - Thumbdrum Tokamak [crossfiring aftermath jelly mashup]": () => import("./presets/p085.js"),
  "Flexi, fishbrain, Geiss + Martin - tokamak witchery": () => import("./presets/p086.js"),
  "Zylot - True Visionary (Final Mix)": () => import("./presets/p087.js"),
  "Flexi - truly soft piece of software - this is generic texturing (Jelly) ": () => import("./presets/p088.js"),
  "Unchained - Unified Drag 2": () => import("./presets/p089.js"),
  "suksma - uninitialized variabowl (hydroponic chronic)": () => import("./presets/p090.js"),
  "_Geiss - untitled": () => import("./presets/p091.js"),
  "suksma - vector exp 1 - couldn′t not": () => import("./presets/p092.js"),
  "ORB - Waaa": () => import("./presets/p093.js"),
  "_Aderrasi - Wanderer in Curved Space - mash0000 - faclempt kibitzing meshuggana schmaltz (Geiss color mix)": () => import("./presets/p094.js"),
  "flexi - what is the matrix": () => import("./presets/p095.js"),
  "An AdamFX n Martin Infusion 2 flexi - Why The Sky Looks Diffrent Today - AdamFx n Martin Infusion - Tack Tile Disfunction B": () => import("./presets/p096.js"),
  "fiShbRaiN + Flexi - witchcraft 2.0": () => import("./presets/p097.js"),
  "martin - witchcraft reloaded": () => import("./presets/p098.js"),
  "Unchained & Rovastar - Wormhole Pillars (Hall of Shadows mix)": () => import("./presets/p099.js"),
};

const loadedPresets = new Map();
const pendingPresets = new Map();

function resolvePresetId(id) {
  return Object.prototype.hasOwnProperty.call(milkdropPresetLoaders, id) ? id : DEFAULT_MILKDROP_PRESET_ID;
}

export function peekMilkdropPreset(id) {
  const cached = loadedPresets.get(resolvePresetId(id));
  return cached ? cloneMilkdropPresetData(cached) : null;
}

export function loadMilkdropPreset(id) {
  const resolved = resolvePresetId(id);
  const cached = loadedPresets.get(resolved);
  if (cached) return Promise.resolve(cloneMilkdropPresetData(cached));
  let pending = pendingPresets.get(resolved);
  if (!pending) {
    pending = milkdropPresetLoaders[resolved]().then(mod => {
      const preset = mod.default;
      loadedPresets.set(resolved, preset);
      pendingPresets.delete(resolved);
      return preset;
    }, err => {
      pendingPresets.delete(resolved);
      throw err;
    });
    pendingPresets.set(resolved, pending);
  }
  return pending.then(cloneMilkdropPresetData);
}

export function prefetchMilkdropPreset(id) {
  const resolved = resolvePresetId(id);
  if (loadedPresets.has(resolved) || pendingPresets.has(resolved)) return;
  void loadMilkdropPreset(resolved).catch(() => {});
}
