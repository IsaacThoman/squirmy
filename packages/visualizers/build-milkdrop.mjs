// Generates CSP-safe precompiled MilkDrop preset bundles for Web/Desktop and Apple TV
// from butterchurn@2.6.7 and butterchurn-presets@2.4.7 (both MIT-licensed).
// Run after upgrading butterchurn or butterchurn-presets:
//   node packages/visualizers/build-milkdrop.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const dir = dirname(fileURLToPath(import.meta.url))
const root = join(dir, '../..')

const butterchurnMinPath = require.resolve('butterchurn/lib/butterchurn.min.js', { paths: [root, join(root, 'apps/web')] })
const extraImagesPath = require.resolve('butterchurn/lib/butterchurnExtraImages.min.js', { paths: [root, join(root, 'apps/web')] })
const presetsModulePath = require.resolve('butterchurn-presets/lib/butterchurnPresets.min.js', { paths: [root, join(root, 'apps/web')] })

const rawPresets = require(presetsModulePath).getPresets()

// Curated opening rotation of iconic, high-contrast, universally acclaimed presets.
// All 100 presets from butterchurn-presets remain available in the catalog.
const FEATURED_IDS = [
  'Flexi, martin + geiss - dedicated to the sherwin maxawow',
  'Eo.S. + Zylot - skylight (Stained Glass Majesty mix)',
  'martin - mandelbox explorer - high speed demo version',
  'martin - glass corridor',
  'martin - reflections on black tiles',
  'Flexi + Martin - astral projection',
  '_Geiss - Desert Rose 2',
  'Geiss - Spiral Artifact',
  'Flexi + Martin - cascading decay swing',
  'yin - 191 - Temporal singularities',
  'Geiss - Reaction Diffusion 2',
  'Rovastar - Oozing Resistance',
  'Fumbling_Foo & Flexi, Martin, Orb, Unchained - Star Nova v7b',
  'Cope - The Neverending Explosion of Red Liquid Fire',
  'flexi - what is the matrix',
  'martin - frosty caves 2',
  'fiShbRaiN + Flexi - witchcraft 2.0',
  'Zylot - Paint Spill (Music Reactive Paint Mix)',
  'Aderrasi - Potion of Spirits',
  'Martin - liquid arrows',
  'Flexi - infused with the spiral',
  'martin - stormy sea (2010 update)',
  'Geiss + Flexi + Martin - disconnected',
  'Idiot - Star Of Annon',
]

const featuredRank = new Map(FEATURED_IDS.map((id, index) => [id, index]))

function parseDisplayMeta(rawKey) {
  const cleaned = rawKey.replace(/^_+/, '').replace(/\.milk$/i, '').trim()
  const dashIndex = cleaned.indexOf(' - ')
  if (dashIndex > 0) {
    const author = cleaned.slice(0, dashIndex).trim()
    const title = cleaned.slice(dashIndex + 3).trim()
    if (author && title) return { name: title, author }
  }
  return { name: cleaned, author: 'MilkDrop' }
}

const orderedEntries = Object.entries(rawPresets)
  .map(([id, preset]) => {
    const { name, author } = parseDisplayMeta(id)
    const rating = typeof preset.baseVals?.rating === 'number' ? preset.baseVals.rating : 0
    const featured = featuredRank.has(id)
    return { id, name, author, rating, featured, preset }
  })
  .sort((a, b) => {
    const ra = featuredRank.get(a.id)
    const rb = featuredRank.get(b.id)
    if (ra !== undefined && rb !== undefined) return ra - rb
    if (ra !== undefined) return -1
    if (rb !== undefined) return 1
    if (b.rating !== a.rating) return b.rating - a.rating
    return a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })
  })

function emitEqFn(body) {
  if (!body || typeof body !== 'string' || body.trim() === '') return '""'
  // Validate strict-mode syntax at build time so no preset can ever fail at runtime.
  new Function('a', `"use strict";\n${body}\nreturn a;`)
  return `function(a){${body}\nreturn a;}`
}

function emitAlwaysFn(body) {
  const src = typeof body === 'string' ? body : ''
  new Function('a', `"use strict";\n${src}\nreturn a;`)
  return `function(a){${src}\nreturn a;}`
}

function serializePreset(preset) {
  const shapes = (preset.shapes ?? []).map(shape => {
    const enabled = shape.baseVals?.enabled !== 0
    if (!enabled) {
      return `{baseVals:${JSON.stringify(shape.baseVals ?? {})}}`
    }
    return `{baseVals:${JSON.stringify(shape.baseVals ?? {})},init_eqs:${emitAlwaysFn(shape.init_eqs_str)},frame_eqs:${emitAlwaysFn(shape.frame_eqs_str)}}`
  })
  const waves = (preset.waves ?? []).map(wave => {
    const enabled = wave.baseVals?.enabled !== 0
    if (!enabled) {
      return `{baseVals:${JSON.stringify(wave.baseVals ?? {})}}`
    }
    return `{baseVals:${JSON.stringify(wave.baseVals ?? {})},init_eqs:${emitAlwaysFn(wave.init_eqs_str)},frame_eqs:${emitAlwaysFn(wave.frame_eqs_str)},point_eqs:${emitEqFn(wave.point_eqs_str)}}`
  })
  return `{baseVals:${JSON.stringify(preset.baseVals ?? {})},shapes:[${shapes.join(',')}],waves:[${waves.join(',')}],init_eqs:${emitAlwaysFn(preset.init_eqs_str)},frame_eqs:${emitAlwaysFn(preset.frame_eqs_str)},pixel_eqs:${emitEqFn(preset.pixel_eqs_str)},warp:${JSON.stringify(preset.warp ?? '')},comp:${JSON.stringify(preset.comp ?? '')}}`
}

const compiledEntriesJs = orderedEntries
  .map(({ id, preset }) => `${JSON.stringify(id)}:${serializePreset(preset)}`)
  .join(',\n')

// 1. Typed metadata catalog in packages/client-core/src/milkdrop-catalog.ts
const catalogItems = orderedEntries.map(({ id, name, author, featured, rating }, index) => ({
  id,
  index,
  name,
  author,
  featured,
  rating,
}))

const catalogTs = `// Generated from butterchurn-presets by packages/visualizers/build-milkdrop.mjs.

export type MilkdropPresetMeta = {
  readonly id: string
  readonly index: number
  readonly name: string
  readonly author: string
  readonly featured: boolean
  readonly rating: number
}

export const DEFAULT_MILKDROP_CYCLE_SECONDS = 30
export const MILKDROP_BLEND_SECONDS = 2.7

export const MILKDROP_PRESETS: readonly MilkdropPresetMeta[] = ${JSON.stringify(catalogItems, null, 2)} as const

const presetById = new Map<string, MilkdropPresetMeta>(MILKDROP_PRESETS.map(preset => [preset.id, preset]))

export function milkdropPreset(value: unknown): MilkdropPresetMeta {
  if (typeof value === 'string') {
    const found = presetById.get(value)
    if (found) return found
  } else if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < MILKDROP_PRESETS.length) {
    return MILKDROP_PRESETS[value]!
  }
  return MILKDROP_PRESETS[0]!
}

export function nextMilkdropPreset(currentId: string, step = 1): MilkdropPresetMeta {
  const current = milkdropPreset(currentId)
  const count = MILKDROP_PRESETS.length
  const nextIndex = ((current.index + step) % count + count) % count
  return MILKDROP_PRESETS[nextIndex]!
}

export function randomMilkdropPreset(excludeId?: string, rng: () => number = Math.random): MilkdropPresetMeta {
  const count = MILKDROP_PRESETS.length
  if (count <= 1) return MILKDROP_PRESETS[0]!
  const excluded = excludeId ? presetById.get(excludeId)?.index : undefined
  const span = excluded === undefined ? count : count - 1
  const raw = Math.floor(Math.max(0, Math.min(0.999999999, rng())) * span)
  const index = excluded !== undefined && raw >= excluded ? raw + 1 : raw
  return MILKDROP_PRESETS[index]!
}
`

writeFileSync(join(root, 'packages/client-core/src/milkdrop-catalog.ts'), catalogTs)

// 2. CSP-safe precompiled ESM preset module for Web & Desktop
const milkdropDir = join(dir, 'milkdrop')
mkdirSync(milkdropDir, { recursive: true })

const presetsJs = `// Generated from butterchurn-presets by packages/visualizers/build-milkdrop.mjs.
// Precompiled JS equation functions so MilkDrop runs with zero eval / new Function under strict CSP.
export const milkdropPresets = {
${compiledEntriesJs}
};

export function cloneMilkdropPreset(id) {
  const source = milkdropPresets[id] || milkdropPresets[${JSON.stringify(orderedEntries[0].id)}];
  return {
    ...source,
    baseVals: { ...source.baseVals },
    shapes: source.shapes.map(s => ({ ...s, baseVals: { ...s.baseVals } })),
    waves: source.waves.map(w => ({ ...w, baseVals: { ...w.baseVals } })),
  };
}
`

const presetsDts = `export type MilkdropPresetFunction = (a: Record<string, unknown>) => Record<string, unknown>

export type MilkdropPresetShape = {
  baseVals: Record<string, number>
  init_eqs?: MilkdropPresetFunction
  frame_eqs?: MilkdropPresetFunction
}

export type MilkdropPresetWave = {
  baseVals: Record<string, number>
  init_eqs?: MilkdropPresetFunction
  frame_eqs?: MilkdropPresetFunction
  point_eqs?: MilkdropPresetFunction | ''
}

export type MilkdropPresetData = {
  baseVals: Record<string, number>
  shapes: MilkdropPresetShape[]
  waves: MilkdropPresetWave[]
  init_eqs: MilkdropPresetFunction
  frame_eqs: MilkdropPresetFunction
  pixel_eqs: MilkdropPresetFunction | ''
  warp: string
  comp: string
}

export declare const milkdropPresets: Record<string, MilkdropPresetData>
export declare function cloneMilkdropPreset(id: string): MilkdropPresetData
`

writeFileSync(join(milkdropDir, 'presets.js'), presetsJs)
writeFileSync(join(milkdropDir, 'presets.d.ts'), presetsDts)

// 3. Self-contained JSC bundle for Apple TV (tvOS JavaScriptCore + OpenGLES 3.0)
const butterchurnMin = readFileSync(butterchurnMinPath, 'utf8')
const extraImagesMin = readFileSync(extraImagesPath, 'utf8')
const iosResourcesDir = join(root, 'apps/mobile/modules/audio-engine/ios/Resources')
mkdirSync(iosResourcesDir, { recursive: true })

const runtimeJs = `// Generated by packages/visualizers/build-milkdrop.mjs.
// Self-contained Butterchurn + precompiled MilkDrop presets for Apple TV JavaScriptCore + OpenGLES 3.0.
(function(global) {
  if (typeof global.window === 'undefined') global.window = global;
  if (typeof global.self === 'undefined') global.self = global;
  if (typeof global.devicePixelRatio === 'undefined') global.devicePixelRatio = 1;
  if (typeof global.performance === 'undefined') {
    global.performance = { now: function() { return Date.now(); } };
  }
  if (typeof global.document === 'undefined') {
    global.document = {
      createElement: function(tag) {
        if (tag === 'canvas') {
          return {
            width: 0,
            height: 0,
            getContext: function() {
              return {
                clearRect: function() {},
                measureText: function() { return { width: 0 }; },
                fillText: function() {},
                getImageData: function(x, y, w, h) { return { data: new Uint8ClampedArray(Math.max(1, w * h * 4)) }; }
              };
            }
          };
        }
        return {};
      }
    };
  }
  var module = { exports: {} };
  var exports = module.exports;
  ${butterchurnMin}
  var butterchurn = (module.exports && module.exports.default) || module.exports || global.butterchurn;

  var extraModule = { exports: {} };
  (function(module, exports) {
    ${extraImagesMin}
  })(extraModule, extraModule.exports);
  var extraImagesMod = extraModule.exports;
  var extraImages = extraImagesMod && typeof extraImagesMod.getImages === 'function'
    ? extraImagesMod.getImages()
    : (extraImagesMod && extraImagesMod.default && typeof extraImagesMod.default.getImages === 'function'
      ? extraImagesMod.default.getImages()
      : null);

  var presetMap = {
${compiledEntriesJs}
  };
  var defaultPresetId = ${JSON.stringify(orderedEntries[0].id)};

  function clonePreset(id) {
    var source = presetMap[id] || presetMap[defaultPresetId];
    return {
      baseVals: Object.assign({}, source.baseVals),
      shapes: source.shapes.map(function(s) { return Object.assign({}, s, { baseVals: Object.assign({}, s.baseVals) }); }),
      waves: source.waves.map(function(w) { return Object.assign({}, w, { baseVals: Object.assign({}, w.baseVals) }); }),
      init_eqs: source.init_eqs,
      frame_eqs: source.frame_eqs,
      pixel_eqs: source.pixel_eqs,
      warp: source.warp,
      comp: source.comp
    };
  }

  var visualizer = null;
  var activePresetId = null;

  global.__squirmyMilkdrop = {
    presetIds: function() { return Object.keys(presetMap); },
    init: function(canvas, width, height, pixelRatio, meshWidth, meshHeight) {
      var w = Math.max(1, Math.round(width));
      var h = Math.max(1, Math.round(height));
      var pr = pixelRatio > 0 ? pixelRatio : 1;
      visualizer = butterchurn.createVisualizer(null, canvas, {
        width: w,
        height: h,
        pixelRatio: pr,
        meshWidth: meshWidth || 48,
        meshHeight: meshHeight || 36,
        textureRatio: 1
      });
      if (extraImages && typeof visualizer.loadExtraImages === 'function') {
        visualizer.loadExtraImages(extraImages);
      }
      activePresetId = defaultPresetId;
      visualizer.loadPreset(clonePreset(defaultPresetId), 0);
      return true;
    },
    loadPreset: function(id, blendSeconds) {
      if (!visualizer) return false;
      var targetId = presetMap[id] ? id : defaultPresetId;
      activePresetId = targetId;
      visualizer.loadPreset(clonePreset(targetId), typeof blendSeconds === 'number' ? blendSeconds : 0);
      return true;
    },
    currentPresetId: function() { return activePresetId; },
    resize: function(width, height, pixelRatio) {
      if (!visualizer) return false;
      var w = Math.max(1, Math.round(width));
      var h = Math.max(1, Math.round(height));
      visualizer.setRendererSize(w, h, { pixelRatio: pixelRatio > 0 ? pixelRatio : 1 });
      return true;
    },
    render: function(elapsedTime, timeByteArray, timeByteArrayL, timeByteArrayR) {
      if (!visualizer) return false;
      visualizer.render({
        elapsedTime: elapsedTime,
        audioLevels: {
          timeByteArray: timeByteArray,
          timeByteArrayL: timeByteArrayL,
          timeByteArrayR: timeByteArrayR
        }
      });
      return true;
    },
    dispose: function() {
      visualizer = null;
      activePresetId = null;
    }
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
`

writeFileSync(join(iosResourcesDir, 'milkdrop-runtime.js'), runtimeJs)

console.log(`Generated MilkDrop catalog (${orderedEntries.length} presets), CSP-safe presets.js (${(presetsJs.length / 1024).toFixed(1)} KB), and tvOS milkdrop-runtime.js (${(runtimeJs.length / 1024).toFixed(1)} KB).`)
