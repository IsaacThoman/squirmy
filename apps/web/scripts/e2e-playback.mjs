// Walks playback in real Chromium against a real server with the demo library: albums,
// transport, the queue, likes, the search page, quick search (Cmd/Ctrl+K), playlists, lyrics,
// gapless track ends, two devices of one user, a second user's isolation, and Listen Together.
//
// 1. node scripts/e2e-playback.mjs --prepare <music dir>
//    Writes a synced .lrc next to "Mira Vale/Blue Hour/01 Night Swimming.flac" from
//    `npm run demo:library -w @squirmy/server -- <music dir>`.
// 2. Start a server on a fresh database with SQUIRMY_LIBRARY_PATHS=<music dir>. Serve the
//    built web app (SQUIRMY_WEB_DIST) or put the Vite dev server in front (SQUIRMY_API_URL).
// 3. node scripts/e2e-playback.mjs <baseUrl>
//
// The demo tracks are very quiet tones, and this run keeps the volume low besides.
// SQUIRMY_E2E_ENGINE=web hides Media Source Extensions, so a Chromium run walks the same steps
// on WebPlayerEngine, the engine Firefox and Safari get.
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { chromium } from 'playwright'

const args = process.argv.slice(2)
const lyrics = [
  'The day goes quiet', 'Blue on the water', 'No one around us', 'Just a little farther', 'Hold your breath and count to ten',
  'Come up looking for the morning', 'Every light along the shore', 'Turns into a place we’ve been', 'I could stay here all night',
  'Until the blue hour ends',
]

if (args[0] === '--prepare') {
  const file = path.join(args[1], 'Mira Vale', 'Blue Hour', '01 Night Swimming.lrc')
  await writeFile(file, lyrics.map((line, index) => `[00:${String(4 * (index + 1)).padStart(2, '0')}.00]${line}`).join('\n'))
  console.log(`Wrote ${file}`)
  process.exit(0)
}

const base = args[0] ?? 'http://localhost:5173'
const webEngine = process.env.SQUIRMY_E2E_ENGINE === 'web'
const browserName = { darwin: 'Chrome on macOS', linux: 'Chrome on Linux', win32: 'Chrome on Windows' }[process.platform]
const admin = { username: 'admin', password: 'correct horse battery' }
const member = { username: 'robin', password: 'listen closely' }
const headers = { 'X-Squirmy-Client': 'web', 'X-Squirmy-Request': '1' }
let failed = 0
let total = 0

function check(name, ok, detail = '') {
  total += 1
  if (!ok) failed += 1
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${detail === '' ? '' : `  (${detail})`}`)
}

/** Runs a step; a thrown error fails it and the run carries on with the next one. */
async function step(name, body) {
  try {
    await body()
  } catch (error) {
    check(name, false, error.message.split('\n')[0])
  }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/** Polls `read` until `test` passes or `timeoutMs` runs out; returns the last value read. */
async function until(read, test, timeoutMs = 5000, everyMs = 100) {
  const end = Date.now() + timeoutMs
  let value = await read()
  while (!test(value) && Date.now() < end) {
    await sleep(everyMs)
    value = await read()
  }
  return value
}

/** The device the Devices picker says the session is on ("Listening on …" or "Paused on …"), read with the picker opened and closed again. */
async function listeningOn(page) {
  await page.getByRole('button', { name: 'Devices' }).first().click()
  const picker = page.getByRole('dialog', { name: 'Playback devices' })
  const label = picker.getByText(/^(Listening|Paused) on$/)
  const name = await label.locator('xpath=following-sibling::p[1]').textContent({ timeout: 3000 }).catch(() => null)
  await page.keyboard.press('Escape')
  await picker.waitFor({ state: 'detached', timeout: 2000 }).catch(() => {})
  return name
}

/**
 * Records every audio element the page creates and what it does, so the checks can tell
 * whether this page is really making sound, where it is, and how long a track change took.
 * MSE plays successive tracks on one timeline. After the natural end below, subtract the
 * previous track's duration only for the element still playing that source.
 */
function instrumentAudio() {
  const Native = window.Audio
  const record = { elements: [], events: [] }
  window.__audio = record
  record.position = audio => audio.currentTime - (record.previous?.src === audio.currentSrc ? record.previous.duration : 0)
  window.Audio = function Audio(...rest) {
    const element = new Native(...rest)
    record.elements.push(element)
    for (const type of ['playing', 'pause', 'ended', 'seeked', 'error']) {
      element.addEventListener(type, () => record.events.push({ type, at: performance.now(), src: element.currentSrc, time: element.currentTime }))
    }
    return element
  }
  window.Audio.prototype = Native.prototype
}

/** The element that is playing, with the track's position in ms, or null when the page is silent. */
const sounding = page => page.evaluate(() => {
  const element = window.__audio.elements.find(audio => !audio.paused && !audio.ended && audio.currentSrc)
  return element ? { src: element.currentSrc, ms: Math.round(window.__audio.position(element) * 1000) } : null
})

/** Where the audio is in the track, from an element that has played, paused or not. */
const audioPosition = (page, after = 0) => page.evaluate(after => {
  const { elements, position } = window.__audio
  const element = elements.find(audio => audio.currentSrc && !audio.seeking && position(audio) > after)
  return element ? Math.round(position(element) * 1000) : NaN
}, after)

/**
 * Whether the page plays one source that moves on with time. Waits a few seconds for it to
 * start: right after a change the previous track can still be playing for a moment.
 */
async function advancing(page) {
  const end = Date.now() + 8000
  while (Date.now() < end) {
    const first = await sounding(page)
    await sleep(1000)
    const second = await sounding(page)
    if (first && second && first.src === second.src && second.ms - first.ms > 600) return true
  }
  return false
}

/** The tab title is "<track> · <artist>" while something plays, on every device. */
const nowPlayingTitle = async page => (await page.title()).split(' · ')[0]
const seekValue = async page => Number(await page.getByRole('slider', { name: 'Seek' }).first().getAttribute('aria-valuenow'))
const transport = (page, name) => page.getByRole('button', { name, exact: true }).first()
/** The user's playlists, Liked Songs first, in the sidebar. */
const sidebarPlaylists = page => page.getByRole('complementary', { name: 'Sidebar' }).getByRole('list', { name: 'Playlists' })

/** Seeks by clicking the seek bar at `fraction` of its width. */
async function seekTo(page, fraction) {
  const box = await page.getByRole('slider', { name: 'Seek' }).first().locator('xpath=ancestor::*[contains(@class, "touch-none")][1]').boundingBox()
  await page.mouse.click(box.x + box.width * fraction, box.y + box.height / 2)
}

async function api(context, method, url, data) {
  const response = await context.request.fetch(`${base}/api/v1${url}`, { method, headers, data })
  if (!response.ok()) throw new Error(`${method} ${url}: ${response.status()} ${await response.text()}`)
  return response.status() === 204 ? null : response.json()
}

async function signedIn(browser, credentials, viewport = { width: 1440, height: 900 }) {
  const context = await browser.newContext({ viewport })
  if (webEngine) await context.addInitScript(() => { delete window.MediaSource })
  await context.addInitScript(instrumentAudio)
  await api(context, 'POST', '/auth/login', credentials)
  const page = await context.newPage()
  page.on('pageerror', error => console.log(`page error: ${error.message}`))
  return { context, page }
}

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] })

// Setup: the admin, local metadata only (no outside lookups while the run checks ids), the scan.
const status = await (await fetch(`${base}/api/v1/setup/status`)).json()
if (status.needsSetup) {
  const response = await fetch(`${base}/api/v1/setup`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(admin) })
  check('the admin is created', response.ok, response.status)
}
const a = await signedIn(browser, admin)
await api(a.context, 'PATCH', '/admin/settings', { musicBrainzEnabled: false, deezerEnabled: false, coverArtArchiveEnabled: false, wikidataEnabled: false, lrclibEnabled: false })
// Pending counts metadata matches. The tagged tracks are playable while matching is off.
const ready = stats => stats.tracks === 117 && stats.albums === 12 && stats.missing === 0
const scanned = await until(() => api(a.context, 'GET', '/admin/library/stats'), ready, 180_000, 1000)
check('the demo library is scanned', ready(scanned), `${scanned.albums} albums, ${scanned.tracks} tracks, ${scanned.missing} missing`)
const blueHour = (await api(a.context, 'GET', '/collection/albums?sort=title&limit=200')).items.find(album => album.title === 'Blue Hour')
const page = a.page

await step('album playback', async () => {
  await page.goto(`${base}/album/${blueHour.id}`)
  await page.getByRole('heading', { name: 'Blue Hour', level: 1 }).waitFor()
  // Quiet: the tones are near silent already; the volume goes down to 20% as well.
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  for (let press = 0; press < 16; press += 1) await page.keyboard.press('ArrowDown')
  // The album as a whole plays from its ⋯ menu.
  await page.getByRole('main').getByRole('button', { name: 'Play & more', exact: true }).click()
  // A normal start shows Pause without flashing a spinner. Only waits of six seconds spin.
  const watched = page.evaluate(() => new Promise(resolve => {
    const start = performance.now()
    let spinner = null
    const tick = () => {
      const at = Math.round(performance.now() - start)
      const button = document.querySelector('section[aria-label="Player"] button[aria-label="Pause"]')
      if (button?.getAttribute('aria-busy') === 'true') spinner ??= at
      if (window.__audio.elements.some(audio => !audio.paused && audio.currentTime > 0)) return resolve({ spinner, at })
      if (at > 8000) return resolve({ spinner, at: null })
      requestAnimationFrame(tick)
    }
    tick()
  }))
  await page.getByRole('menuitem', { name: 'Play', exact: true }).click()
  await page.getByRole('link', { name: 'Night Swimming', exact: true }).waitFor()
  check('playing an album starts its first track', true, await page.title())
  const start = await watched
  check('audio starts without an early spinner', start.at !== null && start.at <= 8000 && (start.spinner === null || start.spinner >= 6000), `sound after ${start.at} ms, spinner ${start.spinner === null ? 'hidden' : `at ${start.spinner} ms`}`)
  check('the audio element is advancing', await advancing(page))
  const session = await api(a.context, 'GET', '/me/session')
  check('this browser became the active device', session.state.activeDeviceId !== null && session.state.playing)
  check('the volume went down', session.state.volumes[session.state.activeDeviceId] <= 0.25, session.state.volumes[session.state.activeDeviceId])
})

await step('transport', async () => {
  await transport(page, 'Pause').click()
  const paused = await until(() => sounding(page), value => value === null, 2000)
  check('pause stops the audio', paused === null)
  await seekTo(page, 0.5)
  // A seek beyond the buffer moves the slider before MSE finishes replacing the audio.
  const landed = ([target, element]) => target > 100_000 && Math.abs(element - target) < 1500
  const seek = await until(() => Promise.all([seekValue(page), audioPosition(page)]), landed, 2000)
  check('seeking moves the audio', landed(seek), `${seek[0]} ms, audio at ${seek[1]} ms`)
  await transport(page, 'Play').click()
  check('play resumes', await advancing(page))
  await page.getByRole('link', { name: 'Home', exact: true }).click()
  await page.waitForURL(url => url.pathname === '/')
  await transport(page, 'Next').click()
  await page.getByRole('region', { name: 'Player' }).getByRole('link', { name: 'Soft Signal', exact: true }).waitFor()
  check('next moves on', await advancing(page))
  await transport(page, 'Pause').click()
  await page.goBack()
  await page.waitForURL(`**/album/${blueHour.id}`)
  // page.title() reads the DOM, which can be correct while the tab still names the previous song.
  const session = await page.context().newCDPSession(page)
  try {
    const expected = 'Soft Signal · Mira Vale'
    const tab = await until(async () => (await session.send('Target.getTargetInfo')).targetInfo.title, title => title === expected)
    check('Back keeps the paused song in the browser tab', tab === expected && await page.title() === expected, tab)
  } finally {
    await session.detach()
  }
  await transport(page, 'Play').click()
  await transport(page, 'Previous').click()
  await page.getByRole('link', { name: 'Night Swimming', exact: true }).waitFor()
  check('previous goes back', await advancing(page))
})

await step('queue', async () => {
  await transport(page, 'Queue').click()
  await page.getByRole('button', { name: 'Open in Now Playing' }).click()
  const queue = page.getByRole('dialog', { name: 'Now Playing' })
  const next = queue.getByRole('region', { name: 'Next from: Blue Hour', exact: true })
  const order = () => next.getByRole('button', { name: /^Play / }).evaluateAll(rows => rows.map(row => row.getAttribute('aria-label').slice(5)))
  const initial = await until(order, value => value.length === 4)
  check('Next from lists the rest of the album', initial.join(' / ') === 'Soft Signal / Blue in the Dark / Underwater Light / Stay Until Morning', initial.join(' / '))
  const serverOrder = async () => (await api(a.context, 'GET', '/me/session')).queue.queue.map(entry => entry.trackId)
  const [soft, blue, light, stay] = await serverOrder()
  await next.getByRole('button', { name: 'Play Underwater Light', exact: true }).press('ArrowUp')
  const moved = await until(order, value => value[1] === 'Underwater Light')
  const server = await until(serverOrder, ids => ids[1] === light)
  check('reordering moves the entry here and on the server', moved.join(' / ') === 'Soft Signal / Underwater Light / Blue in the Dark / Stay Until Morning' && server.join() === [soft, light, blue, stay].join(), moved.join(' / '))
  await queue.getByRole('button', { name: 'Remove Blue in the Dark from queue' }).click()
  const removed = await until(order, value => value.length === 3)
  const after = await until(serverOrder, ids => ids.length === 3)
  check('removing takes it out, here and on the server', removed.join(' / ') === 'Soft Signal / Underwater Light / Stay Until Morning' && after.join() === [soft, light, stay].join())
  await queue.getByRole('button', { name: 'Close Now Playing' }).click()
  await page.getByRole('button', { name: 'Close queue' }).click()
})

await step('the Now Playing queue', async () => {
  await transport(page, 'Queue').click()
  await page.getByRole('button', { name: 'Open in Now Playing' }).click()
  const pane = page.locator('#now-playing-queue')
  await pane.getByRole('button', { name: /^Play / }).first().waitFor()
  // Narrow (the queue in place of the artwork), beside the artwork, and a large screen.
  for (const viewport of [{ width: 800, height: 900 }, { width: 1440, height: 900 }, { width: 2000, height: 1330 }]) {
    await page.setViewportSize(viewport)
    // Past the pane's 240 ms column transition.
    await page.waitForTimeout(500)
    const layout = await pane.evaluate(element => {
      const width = node => Math.round(node.getBoundingClientRect().width)
      const queue = element.firstElementChild
      const rows = [...element.querySelectorAll('li')].map(row => ({
        width: width(row),
        heart: Boolean(row.querySelector('button[aria-label^="Save "], button[aria-label^="Remove "][aria-label$=" from library"]')),
        menu: Boolean(row.querySelector('button[aria-label^="More options for "]')),
      }))
      return { pane: width(element), queue: width(queue), rows }
    })
    // The queue fills its pane up to its 36rem measure, and so do its rows, with their heart and menu.
    const wide = layout.queue >= Math.min(layout.pane, 576) - 1 && layout.rows.length > 0 && layout.rows.every(row => row.width === layout.queue)
    check(`the queue's rows fill the pane at ${viewport.width} wide`, wide, `pane ${layout.pane}, queue ${layout.queue}, rows ${[...new Set(layout.rows.map(row => row.width))].join('/')}`)
    check(`every queue row has its heart and menu at ${viewport.width} wide`, layout.rows.every(row => row.heart && row.menu), `${layout.rows.filter(row => !row.heart || !row.menu).length} without`)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByRole('button', { name: 'Close Now Playing' }).click()
  await page.getByRole('button', { name: 'Close queue' }).click()
})

await step('likes', async () => {
  // The playing song's heart, in the player, named after the song: the album page's is "Save to library".
  await page.getByRole('region', { name: 'Player' }).getByRole('button', { name: /^Save .+ to library$/ }).first().click()
  await page.getByRole('link', { name: /Liked Songs/ }).first().click()
  await page.getByRole('heading', { name: 'Liked Songs', level: 1 }).waitFor()
  const row = page.getByRole('list', { name: 'Liked Songs tracks' }).getByText('Night Swimming', { exact: true })
  await row.waitFor({ timeout: 5000 })
  check('a liked track is in Liked Songs', true)
  check('the sidebar counts it', await sidebarPlaylists(page).getByRole('link', { name: /Liked Songs/ }).getByText('1 song', { exact: true }).isVisible())
})

await step('search', async () => {
  const asked = []
  const listen = request => {
    const url = new URL(request.url())
    if (url.pathname === '/api/v1/search') asked.push(`${url.searchParams.get('scope')}:${url.searchParams.get('q')}`)
  }
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Search' }).click()
  await page.getByRole('heading', { name: 'Search', level: 1 }).waitFor()
  page.on('request', listen)
  await page.getByRole('searchbox', { name: 'Search' }).pressSequentially('blue hour', { delay: 40 })
  // The ranked list is a plain list: each row's link or button is a control of its own.
  const results = page.getByRole('list', { name: 'Results for blue hour' })
  await results.getByRole('listitem').filter({ hasText: 'Blue Hour' }).first().waitFor()
  await sleep(500)
  page.off('request', listen)
  check('library results come from the server', true)
  // The combined search waits 250 ms for typing to pause. With external lookups off it needs no follow-up.
  check('typing sends one combined search for the whole query', asked.length === 1 && asked[0] === 'server:blue hour', asked.join(', '))
  // One ranked list, every kind mixed, each row saying what it is: no sections, none named for the library.
  const rows = await results.getByRole('listitem').allTextContents()
  check('one list, the album named first, each row saying what it is', /^Blue Hour(Album|EP|Single) · Mira Vale/.test(rows[0] ?? '') && rows.every(row => / · |Artist|Playlist/.test(row)), rows.slice(0, 4).join(' / '))
  const headings = await page.getByRole('main').getByRole('heading', { level: 2 }).allTextContents()
  check('no sections', headings.length === 0, headings.join(' / '))
})

await step('quick search', async () => {
  const dialog = page.getByRole('dialog', { name: 'Search' })
  const field = dialog.getByRole('combobox', { name: 'Search' })
  const options = dialog.getByRole('option')
  const selected = () => dialog.locator('[role="option"][aria-selected="true"]').textContent()
  /** Moves the highlight with the arrow keys to the first option matching `pattern`. */
  async function arrowTo(pattern) {
    // A command like “Go to Blue Hour” can appear before the album with the same title.
    const texts = await until(() => options.allTextContents(), rows => rows.some(text => pattern.test(text)))
    const index = texts.findIndex(text => pattern.test(text))
    if (index < 0) throw new Error(`no option like ${pattern}: ${texts.join(' | ')}`)
    for (let press = 0; press < index; press += 1) await field.press('ArrowDown')
    return selected()
  }

  await page.goto(`${base}/library/artists`)
  await page.getByRole('heading', { name: 'Library', level: 1 }).waitFor()
  await page.keyboard.press('ControlOrMeta+k')
  await field.waitFor()
  check('Ctrl/Cmd+K opens quick search with the field focused', await field.evaluate(element => element === document.activeElement))
  check('with nothing typed it offers places to go', (await dialog.getByRole('listbox', { name: 'Go to' }).getByRole('option').allTextContents()).includes('Albums'))
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  check('Escape closes it', true)

  await page.keyboard.press('ControlOrMeta+k')
  await field.pressSequentially('blue hour', { delay: 30 })
  const albumOption = await arrowTo(/^Blue Hour(Album|EP|Single)/)
  check('the arrow keys move the highlight', albumOption.startsWith('Blue Hour'), albumOption)
  await field.press('Enter')
  await page.waitForURL(`**/album/${blueHour.id}`)
  await dialog.waitFor({ state: 'detached' })
  check('Enter opens the album and closes the dialog', true)

  await page.keyboard.press('ControlOrMeta+k')
  await field.pressSequentially('underwater light', { delay: 30 })
  const songOption = await arrowTo(/^Underwater LightSong/)
  check('a song offers to play', songOption.includes('Play'), songOption)
  await field.press('Enter')
  await dialog.waitFor({ state: 'detached' })
  await page.getByRole('link', { name: 'Underwater Light', exact: true }).first().waitFor()
  check('Enter on a song plays it', await nowPlayingTitle(page) === 'Underwater Light' && await advancing(page), await page.title())

  await page.keyboard.press('ControlOrMeta+k')
  await field.pressSequentially('mira', { delay: 30 })
  await dialog.getByRole('listbox', { name: 'Results' }).getByRole('option', { name: /Mira Vale/ }).first().waitFor()
  await arrowTo(/^See all results for/)
  await field.press('Enter')
  await page.waitForURL(url => url.pathname === '/search' && url.searchParams.get('q') === 'mira')
  check('the last option opens the search page for the query', await page.getByRole('searchbox', { name: 'Search' }).inputValue() === 'mira')
  await transport(page, 'Pause').click()
})

await step('playlists', async () => {
  await page.getByRole('button', { name: 'New playlist or mix' }).click()
  await page.getByRole('menuitem', { name: 'Playlist', exact: true }).click()
  await page.getByLabel('Name', { exact: true }).fill('E2E Mix')
  await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click()
  await page.getByRole('heading', { name: 'E2E Mix', level: 1 }).waitFor()
  check('a new playlist opens', true)
  const playlistId = page.url().split('/').pop()
  await page.goto(`${base}/album/${blueHour.id}`)
  for (const title of ['Soft Signal', 'Underwater Light']) {
    await page.getByRole('button', { name: `More options for ${title}` }).click()
    await page.getByRole('menuitem', { name: 'Add to playlist' }).click()
    await page.getByRole('menuitem', { name: 'E2E Mix' }).click()
    // The temporary confirmation can disappear when a playlist query refreshes.
    // Check the saved track and let the menu close before opening the next one.
    const added = await until(() => api(a.context, 'GET', `/playlists/${playlistId}`), detail => detail.items.at(-1)?.track.title === title)
    if (added.items.at(-1)?.track.title !== title) throw new Error(`The playlist did not save ${title}`)
    await page.getByRole('menu').first().waitFor({ state: 'hidden' })
  }
  const sidebarLink = sidebarPlaylists(page).getByRole('link', { name: /E2E Mix/ })
  await page.getByRole('list', { name: 'Blue Hour tracks' }).getByRole('listitem').filter({ hasText: 'Stay Until Morning' }).dragTo(sidebarLink)
  // The playlist the songs were dropped on says Added beside its name.
  await sidebarLink.getByText('Added', { exact: true }).waitFor()
  await sidebarLink.click()
  const rows = () => page.getByRole('list', { name: 'E2E Mix tracks' }).getByRole('listitem').evaluateAll(items => items.map(item => item.querySelector('span.truncate')?.textContent))
  const added = await until(rows, value => value.length === 3)
  check('tracks are added from the menu and by dragging to the sidebar', added.join(' / ') === 'Soft Signal / Underwater Light / Stay Until Morning', added.join(' / '))
  await page.getByRole('button', { name: 'More options for Underwater Light' }).click()
  await page.getByRole('menuitem', { name: 'Move up' }).click()
  const moved = await until(rows, value => value[0] === 'Underwater Light')
  const saved = await until(() => api(a.context, 'GET', `/playlists/${playlistId}`), detail => detail.items[0].track.title === 'Underwater Light')
  check('reordering sticks', moved[0] === 'Underwater Light' && saved.items[0].track.title === 'Underwater Light', moved.join(' / '))
  // A playlist plays from its songs' rows: the first, now Underwater Light.
  await page.getByRole('list', { name: 'E2E Mix tracks' }).getByRole('button', { name: 'Play Underwater Light', exact: true }).click()
  await page.getByRole('link', { name: 'Underwater Light', exact: true }).waitFor()
  const playing = await advancing(page)
  const session = await api(a.context, 'GET', '/me/session')
  check('playing the playlist starts it', session.state.context?.type === 'playlist' && playing, `context ${session.state.context?.type ?? 'none'}, ${playing ? 'advancing' : 'not advancing'}`)
})

await step('lyrics', async () => {
  await page.goto(`${base}/album/${blueHour.id}`)
  // A pointer click where the hover play button shows, as a user does, not a click Playwright aims at the button.
  const tracks = page.getByRole('list', { name: 'Blue Hour tracks' })
  await tracks.getByRole('listitem').filter({ hasText: 'Night Swimming' }).first().hover()
  const box = await page.getByRole('button', { name: 'Play Night Swimming' }).boundingBox()
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  const started = await until(() => nowPlayingTitle(page), title => title === 'Night Swimming', 3000)
  const onTop = await page.evaluate(([x, y]) => {
    const element = document.elementFromPoint(x, y)
    return `${element.tagName.toLowerCase()} “${element.getAttribute('aria-label') ?? element.textContent}”`
  }, [box.x + box.width / 2, box.y + box.height / 2])
  check('clicking a track row\'s play button plays it', started === 'Night Swimming', `${onTop} is on top; playing ${started}`)
  // Double clicking the row plays it too, so the walk carries on that way if the button failed.
  if (started !== 'Night Swimming') await tracks.getByText('Night Swimming', { exact: true }).dblclick()
  await page.getByRole('link', { name: 'Night Swimming', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Lyrics', exact: true }).click()
  await page.getByRole('complementary', { name: 'Lyrics' }).getByRole('button', { name: 'Open in Now Playing' }).click()
  await page.getByRole('dialog', { name: 'Now Playing' }).waitFor()
  // The lines are one list for Tab, each an option; the one sung now is selected.
  const lines = page.getByRole('listbox', { name: 'Lyrics' })
  await lines.getByRole('option', { name: 'Blue on the water' }).click()
  const active = () => lines.locator('[role="option"][aria-selected="true"]').textContent()
  const line = await until(active, text => text === 'Blue on the water')
  check('clicking a line seeks to it', line === 'Blue on the water', line)
  const later = await until(active, text => text === 'No one around us', 6000)
  check('the lines follow the position', later === 'No one around us', later)
  // On a small phone the lines stay in their pane, above the song's title and the controls.
  await page.setViewportSize({ width: 375, height: 667 })
  const fit = await until(() => page.evaluate(() => {
    const box = element => element.getBoundingClientRect()
    const scroller = box(document.querySelector('[role="listbox"][aria-label="Lyrics"]').parentElement)
    const pane = box(document.getElementById('now-playing-lyrics'))
    const title = box(document.querySelector('[role="dialog"] h2.truncate'))
    return { scroller: Math.round(scroller.bottom), pane: Math.round(pane.bottom), title: Math.round(title.top) }
  }), at => at.scroller <= at.pane && at.pane <= at.title, 2000)
  check('the lyrics stay above the song\'s title on a small phone', fit.scroller <= fit.pane && fit.pane <= fit.title, `lines end at ${fit.scroller}, pane at ${fit.pane}, title at ${fit.title}`)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByRole('button', { name: 'Close Now Playing' }).click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Close lyrics' }).click()
})

await step('natural end', async () => {
  const duration = Number(await page.getByRole('slider', { name: 'Seek' }).first().getAttribute('aria-valuemax')) / 1000
  await seekTo(page, 0.985)
  // Forecast the boundary from the running audio clock just before the end. MSE has no
  // element 'ended' event between tracks, and production builds expose no engine hooks.
  const end = await page.waitForFunction(duration => {
    const audio = window.__audio.elements.find(audio => !audio.paused && !audio.seeking && audio.currentSrc)
    if (!audio || audio.currentTime < duration - 1 || audio.currentTime >= duration) return
    return { src: audio.currentSrc, duration, at: performance.now() + (duration - audio.currentTime) * 1000 }
  }, duration, { timeout: 15_000 })
  await page.getByRole('link', { name: 'Soft Signal', exact: true }).waitFor({ timeout: 15_000 })
  await page.evaluate(end => { window.__audio.previous = end }, end)
  check('the next track follows at the end', await advancing(page))
  const { gap, sameSource } = await page.evaluate(() => {
    const { elements, previous, position } = window.__audio
    const next = elements.find(audio => !audio.paused && audio.currentSrc)
    const gap = next ? Math.round(performance.now() - previous.at - position(next) * 1000) : null
    return { gap, sameSource: next?.currentSrc === previous.src }
  })
  check(webEngine ? 'WebPlayerEngine switches sources' : 'MSE keeps one timeline', gap !== null && sameSource === !webEngine)
  check('without a gap', gap !== null && Math.abs(gap) < 120, `${gap} ms lost between the tracks`)
  const errors = await page.evaluate(() => window.__audio.events.filter(event => event.type === 'error').length)
  check('and no audio errors', errors === 0, errors)
})

// Two devices of one user.
const b = await signedIn(browser, admin)
await step('a second device', async () => {
  await a.page.getByRole('button', { name: /^Account/ }).click()
  await a.page.getByRole('menuitem', { name: 'Settings' }).click()
  await a.page.getByLabel('This browser’s name').fill('E2E Speaker')
  await a.page.getByLabel('This browser’s name').press('Enter')
  const settings = a.page.getByRole('dialog', { name: 'Settings' })
  await settings.getByRole('status').filter({ hasText: /^Saved$/ }).waitFor({ timeout: 5000 }).catch(() => { throw new Error('no “Saved” beside the browser’s name') })
  await a.page.keyboard.press('Escape')
  const closed = await settings.waitFor({ state: 'detached', timeout: 2000 }).then(() => true, () => false)
  check('Escape closes Settings at once while “Saved” shows', closed, closed ? '' : 'the first Escape did not close it')
  // A user presses it again.
  if (!closed) await a.page.keyboard.press('Escape')
  await settings.waitFor({ state: 'detached', timeout: 5000 }).catch(() => { throw new Error('Escape did not close Settings') })
  await b.page.goto(`${base}/`)
  const where = await until(() => listeningOn(b.page), name => name === 'E2E Speaker', 8000, 500)
  if (where !== 'E2E Speaker') {
    const session = await api(a.context, 'GET', '/me/session')
    throw new Error(`the second device's Devices picker does not say “Listening on E2E Speaker” (it says ${where}; session ${session.state.playing ? 'playing' : 'paused'}, first device ${(await sounding(a.page)) ? 'sounding' : 'silent'})`)
  }
  check('its Devices picker shows where the music plays, by the renamed device', true)
  const playing = await nowPlayingTitle(a.page)
  const shown = await until(() => nowPlayingTitle(b.page), title => title === playing)
  check('it shows the same track', shown === playing, shown)
  await sleep(300)
  const [remote, local] = [await seekValue(b.page), (await sounding(a.page))?.ms]
  check('at a matching position', Math.abs(remote - local) < 1000, `${remote} ms there, ${local} ms here`)
  check('without playing sound', (await sounding(b.page)) === null)
})

await step('remote control', async () => {
  await transport(b.page, 'Pause').click()
  const paused = await until(() => sounding(a.page), value => value === null, 1000)
  check('pausing from the second device pauses the first within a second', paused === null)
  await seekTo(b.page, 0.25)
  const target = await until(() => seekValue(b.page), value => value > 30_000 && value < 70_000, 1000)
  const there = await until(() => audioPosition(a.page, 1), ms => Math.abs(ms - target) < 1000, 1000)
  check('seeking from it moves the first within a second', Math.abs(there - target) < 1000, `${target} ms asked, ${there} ms there`)
  await transport(b.page, 'Play').click()
  const resumed = await until(() => sounding(a.page), value => value !== null, 1000)
  check('play resumes on the first', resumed !== null)
})

await step('play here', async () => {
  await sleep(1500)
  // A pointer on the row gets the music ready, as a user's does on the way to pressing it.
  await b.page.getByRole('button', { name: 'Devices' }).first().click()
  const playHere = b.page.getByRole('dialog', { name: 'Playback devices' }).getByRole('button', { name: /Move shared playback here/ })
  await playHere.hover()
  await sleep(400)
  const before = (await sounding(a.page))?.ms ?? 0
  const pressed = Date.now()
  await playHere.click()
  const silent = await until(() => sounding(a.page), value => value === null, 2000)
  check('the first device stops', silent === null)
  const here = await until(() => sounding(b.page), value => value !== null, 4000, 20)
  const gap = Date.now() - pressed
  check('the second starts where the first was', here !== null && Math.abs(here.ms - before) < 2500, `${before} ms there, ${here?.ms} ms here`)
  check('within a second of the press', here !== null && gap < 1000, `${gap} ms`)
  check('and is advancing', await advancing(b.page))
  const there = await until(() => listeningOn(a.page), name => name === browserName, 3000, 300)
  check('the first now shows the second playing', there === browserName, there)
})

await step('the active device goes away', async () => {
  await b.context.close()
  // The player says "Reconnecting to …" as soon as the device leaves; the session itself pauses
  // only once the server's grace period (20 s) is over, so that is what is waited for.
  const session = await until(() => api(a.context, 'GET', '/me/session'), snapshot => !snapshot.state.playing && snapshot.state.activeDeviceId === null, 40_000, 500)
  check('after the grace period the session is paused with no active device', !session.state.playing && session.state.activeDeviceId === null, JSON.stringify({ playing: session.state.playing, active: session.state.activeDeviceId }))
  check('this browser shows it paused', await transport(a.page, 'Play').waitFor({ timeout: 5000 }).then(() => true, () => false))
  await transport(a.page, 'Play').click()
  check('the first play here makes this browser active', await advancing(a.page))
})

await step('transfer to a browser that holds audio back', async () => {
  // This browser refuses to start audio without a gesture, as far as Chromium enforces it:
  // a reopened tab that is the active device is sometimes allowed and sometimes refused.
  // Either way it must never sit there silent: it plays, or it offers "Enable audio".
  // Anything Playwright evaluates counts as a gesture for the site, so nothing is evaluated
  // in it until one of the two shows.
  const strict = await chromium.launch({ args: ['--autoplay-policy=user-gesture-required'] })
  const d = await signedIn(strict, admin)
  await d.page.goto(`${base}/`)
  await d.page.getByRole('heading', { name: 'Listen now' }).waitFor()
  await a.page.getByRole('button', { name: 'Devices' }).first().click()
  await a.page.getByRole('dialog', { name: 'Playback devices' }).getByRole('button', { name: browserName }).click()
  const silent = await until(() => sounding(a.page), value => value === null, 2000)
  const moved = await until(() => api(d.context, 'GET', '/me/session'), session => session.state.activeDeviceId !== null && session.state.playing)
  const devices = await api(d.context, 'GET', '/me/devices')
  const target = devices.items.find(device => device.id === moved.state.activeDeviceId)
  check('transferring from the devices list moves the music', silent === null && target?.name === browserName, target?.name)
  await d.page.goto(`${base}/`)
  const notice = d.page.getByRole('button', { name: 'Enable audio' })
  const stalled = async () => (await api(d.context, 'GET', '/me/session')).state.stalled
  // The engine reports a refused play to the server, which marks the session stalled; a
  // play that went through clears it. The reopened page gets a moment to try first.
  await sleep(3000)
  const settled = await until(async () => (await notice.isVisible()) || !(await stalled()) ? 'settled' : null, Boolean, 8000)
  const offered = await notice.isVisible()
  check('reopened as the active device, the tab plays or offers to enable audio', settled !== null, offered ? 'offered "Enable audio"' : 'allowed to play')
  if (offered) {
    // Held back, nothing plays, so the player says Play, and pressing it starts the music.
    check('while held back the player shows Play, not Pause', await transport(d.page, 'Play').isVisible() && !(await transport(d.page, 'Pause').isVisible()))
    await transport(d.page, 'Play').click()
  }
  check('and the music plays there', await advancing(d.page))
  check('as the same device it was', (await api(d.context, 'GET', '/me/session')).state.activeDeviceId === target?.id)
  await strict.close()
})

await step('another user', async () => {
  const c = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await c.addInitScript(instrumentAudio)
  const joined = await c.request.post(`${base}/api/v1/auth/signup`, { headers, data: member })
  await api(a.context, 'POST', `/admin/users/${(await joined.json()).user.id}/approve`, {})
  const page = await c.newPage()
  await page.goto(`${base}/`)
  await page.getByRole('heading', { name: 'Listen now' }).waitFor()
  await sleep(1500)
  check('sees nothing playing', !(await page.getByRole('button', { name: 'Open Now Playing' }).isVisible()))
  check('hears nothing', (await sounding(page)) === null)
  await page.getByRole('button', { name: 'Devices' }).first().click()
  const picker = page.getByRole('dialog', { name: 'Playback devices' })
  await picker.getByRole('button', { name: /This browser.*Use for shared playback/ }).waitFor()
  check('and lists only its own device', await picker.getByRole('listitem').count() === 1 && await picker.getByText('None selected').isVisible(), await picker.textContent())
  await page.goto(`${base}/liked`)
  await page.getByText('Songs you like appear here').waitFor()
  check('with likes of its own', true)
  await c.close()
})

await step('listen together', async () => {
  // The second guest already has an account cookie. It must be as silent and as
  // independent of that account as the phone that has never signed in.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  await phone.addInitScript(instrumentAudio)
  const visitor = await phone.newPage()
  const other = await signedIn(browser, member)
  const unexpected = []
  for (const guest of [visitor, other.page]) {
    guest.on('request', request => {
      const path = new URL(request.url()).pathname
      if (request.resourceType() === 'media' || (path.startsWith('/api/') && !/^\/api\/v1\/(jam|art)\//.test(path))) unexpected.push(path)
    })
    guest.on('websocket', socket => {
      if (new URL(socket.url()).pathname.startsWith('/socket.io')) unexpected.push('account socket')
    })
  }
  try {
    await transport(page, 'Devices').click()
    await page.getByRole('button', { name: /^Listen together/ }).click()
    const dialog = page.getByRole('dialog', { name: 'Listening together' })
    const url = await dialog.getByLabel('Guest link').inputValue()
    const code = dialog.getByAltText('Scan to control playback')
    await code.evaluate(image => image.decode())
    check('the host can display a QR code and a shareable link', /^\/jam\/[\w-]{32}$/.test(new URL(url).pathname))
    await visitor.goto(url)
    await visitor.getByText('Set name', { exact: true }).click()
    await visitor.getByLabel('Your name').fill('Piper')
    await transport(visitor, 'Save name').click()
    await dialog.getByRole('button', { name: 'Remove Piper' }).waitFor()
    await other.page.goto(url)
    await dialog.getByText('2 guests').waitFor()
    await transport(visitor, 'Search').click()
    await visitor.getByRole('searchbox').fill('Night Swimming')
    await transport(visitor, 'Play Night Swimming').click()
    await other.page.getByRole('heading', { name: 'Night Swimming' }).waitFor()
    check('a song chosen by an anonymous guest plays on the host', await advancing(page))
    await transport(other.page, 'Pause').click()
    check('another guest can pause it', await until(() => sounding(page), value => !value) === null)
    await visitor.getByRole('searchbox').fill('Soft Signal')
    await transport(visitor, 'Add Soft Signal to queue').click()
    await transport(other.page, 'Remove Soft Signal from queue').click()
    await transport(other.page, 'Undo').click()
    await transport(other.page, 'Remove Soft Signal from queue').waitFor()
    await visitor.reload()
    await visitor.getByText('Piper', { exact: true }).waitFor()
    check('refresh preserves the guest identity', (await api(a.context, 'GET', '/me/session')).state.jam.members.length === 3)
    const silent = await Promise.all([visitor, other.page].map(guest => guest.evaluate(() => !window.__audio.elements.length)))
    check('neither guest creates a player or uses the account API', silent.every(Boolean) && !unexpected.length, unexpected.join(', '))
    check('the signed-in visitor’s own session stays empty', !(await api(other.context, 'GET', '/me/session')).state.current)
    await dialog.getByRole('button', { name: 'End session' }).click()
    await page.getByRole('button', { name: 'End session', exact: true }).last().click()
    for (const guest of [visitor, other.page]) await guest.getByRole('heading', { name: 'This listening session has ended' }).waitFor()
    const after = await api(a.context, 'GET', '/me/session')
    check('both remotes disconnect and the queue stays with the host', !after.state.jam && after.queue.manual.length > 0)
  } finally {
    await phone.close()
    await other.context.close()
  }
})

await browser.close()
console.log(`${total - failed} of ${total} checks passed`)
process.exit(failed ? 1 : 0)
