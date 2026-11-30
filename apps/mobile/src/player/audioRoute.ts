import type { AudioOutput } from '../../modules/now-playing';

/** Where this phone's own sound goes when it is not its speaker: AirPods, a car, a HomePod. */
export type AudioRoute = {
  /** The SF Symbol for the output, such as `airpods.pro` or `car.fill`. */
  icon: string;
  /** The output's name, such as “Isa’s AirPods Pro”. */
  name: string;
};

/** The phone itself: its speaker, or the earpiece during a call. */
const builtIn = new Set(['Speaker', 'Receiver']);
/**
 * Where an Apple TV's sound goes other than its television (whatever tvOS calls that output:
 * HDMI, or its speaker under the Apple TV's own name): AirPlay speakers and Bluetooth headphones.
 */
const tvElsewhere = new Set(['AirPlay', 'BluetoothA2DPOutput', 'BluetoothHFP', 'BluetoothLE']);

/** Bluetooth devices, wired or USB audio and the like, told apart by their names (as is AirPlay). */
const named = new Set(['BluetoothA2DPOutput', 'BluetoothHFP', 'BluetoothLE', 'Headphones', 'USBAudio', 'LineOut']);

/**
 * What a name says the output is, most specific first. Each entry lists symbols from the newest
 * to one every supported iOS has, as a newer symbol draws nothing on an older system. A
 * Bluetooth output's name is what its owner calls it; Apple and Beats products keep their
 * model in it unless renamed (“Isa’s AirPods Pro”).
 */
const byName: readonly [RegExp, readonly string[]][] = [
  [/airpods\s*max/i, ['airpods.max', 'airpodsmax']],
  [/airpods\s*pro/i, ['airpods.pro', 'airpodspro']],
  [/airpods\s*4/i, ['airpods.gen4', 'airpods.gen3', 'airpods']],
  [/airpods\s*(3|\(3rd)/i, ['airpods.gen3', 'airpods']],
  [/airpods/i, ['airpods']],
  [/earpods/i, ['earpods', 'headphones']],
  [/powerbeats\s*pro\s*2/i, ['beats.powerbeats.pro.2', 'beats.powerbeats.pro', 'headphones']],
  [/powerbeats\s*pro/i, ['beats.powerbeats.pro', 'headphones']],
  [/powerbeats/i, ['beats.powerbeats', 'headphones']],
  [/studio\s*buds\s*\+|studio\s*buds\s*plus/i, ['beats.studiobuds.plus', 'beats.studiobuds', 'headphones']],
  [/studio\s*buds/i, ['beats.studiobuds', 'headphones']],
  [/beats\s*fit\s*pro/i, ['beats.fitpro', 'headphones']],
  [/solo\s*buds/i, ['beats.solobuds', 'headphones']],
  [/beats\s*flex|beatsx|urbeats/i, ['beats.earphones', 'headphones']],
  [/beats\s*pill|\bpill\b/i, ['beats.pill', 'hifispeaker.fill']],
  [/beats/i, ['beats.headphones', 'headphones']],
  [/hearing/i, ['hearingdevice.ear', 'ear', 'headphones']],
  [/headphone|headset|ear\s*buds?|earphone|\bbuds\b|\bwh-|\bwf-|quietcomfort|\bqc\s?\d|momentum|jabra|sennheiser|nothing ear/i, ['headphones']],
  [/homepod\s*mini/i, ['homepodmini.fill', 'hifispeaker.fill']],
  [/homepod/i, ['homepod.fill', 'hifispeaker.fill']],
  [/apple\s*tv/i, ['appletv.fill']],
  [/\btv\b|television|bravia|vizio/i, ['tv']],
  [/imac|mac\s*mini|mac\s*studio|mac\s*pro\b/i, ['desktopcomputer']],
  [/macbook/i, ['laptopcomputer']],
  [/speaker|soundlink|soundcore|\bjbl\b|boom|sonos|marshall|soundbar|\becho\b|tribit|bose/i, ['hifispeaker.fill']],
  [/\bcar\b|carplay|car\s*kit|\bsync\b|uconnect|\bmy\s*(car|ride)\b|toyota|honda|\bford\b|\bbmw\b|\baudi\b|\bvw\b|volkswagen|tesla|subaru|hyundai|\bkia\b|nissan|mazda|lexus|chevrolet|\bchevy\b|volvo|mercedes|porsche|jeep|rivian/i, ['car.fill']],
];

/** What the port type alone says, when the name says nothing more. */
function byType(type: string): readonly string[] {
  switch (type) {
    case 'CarAudio': return ['car.fill'];
    case 'HDMI': return ['tv'];
    case 'DisplayPort': return ['display', 'tv'];
    case 'AirPlay': return ['airplay.audio', 'airplayaudio'];
    case 'BluetoothA2DPOutput':
    case 'BluetoothHFP':
    case 'BluetoothLE':
    case 'Headphones': return ['headphones'];
    default: return ['hifispeaker.fill'];
  }
}

/**
 * The output this phone's sound goes to, with its icon, or null while it plays on the phone
 * itself (or it cannot be told). `hasSymbol` says which SF Symbols this system has; the last
 * of each list is one every supported iOS has. On an Apple TV (`tv`), only AirPlay or
 * Bluetooth is somewhere else: the television it is plugged into is its own.
 */
export function audioRoute(outputs: readonly AudioOutput[] | null | undefined, hasSymbol: (name: string) => boolean, tv = false): AudioRoute | null {
  const output = outputs?.find(candidate => tv ? tvElsewhere.has(candidate.type) : !builtIn.has(candidate.type));
  if (!output) return null;
  // A car's own port (CarPlay) or a display says what it is by its type, whatever it is called.
  const specific = output.type === 'AirPlay' || named.has(output.type) ? byName.find(([pattern]) => pattern.test(output.name))?.[1] : undefined;
  const symbols = specific ?? byType(output.type);
  const icon = symbols.find(symbol => hasSymbol(symbol)) ?? symbols[symbols.length - 1]!;
  return { icon, name: output.name };
}
