/**
 * The arrangement of a Material 3 multi-browse carousel: where each item sits and how wide its
 * mask is, by the item's place relative to the scroll. As Compose's `HorizontalMultiBrowseCarousel`,
 * the row holds one or more large items, one medium and one small, filling the width exactly.
 * Scrolled to its end, the arrangement mirrors (small, medium, then the large ones), so the
 * last items get their turn at full size. Every item is laid out at the large size; its mask
 * narrows around its middle as it moves to a smaller place, and the scroll steps an item at a time.
 */
export type CarouselKeylines = {
  /** The width the arrangement fills (the screen less its gutters), the large size, and the scroll per item. */
  available: number;
  large: number;
  medium: number;
  small: number;
  gap: number;
  unit: number;
  /** How many large items lead the row. */
  largeCount: number;
  /** Places from one off the start (-1) to one off the end, with each place's left edge and mask width, at the start and at the end. */
  places: number[];
  start: { x: number[]; width: number[] };
  end: { x: number[]; width: number[] };
};

export const carouselGap = 8;
/** The small item: a peek of about a quarter of a large one, enough to read as the next card, not a sliver. */
export const smallItem = 48;

/** Keylines for `available` points between gutters `edge` points wide, aiming for large items `preferred` points wide. */
export function carouselKeylines(available: number, preferred: number, edge = 0): CarouselKeylines {
  const gap = carouselGap;
  const small = smallItem;
  // The medium item is about this share of a large one: wide enough for a mix's genres on two
  // lines. Of the counts of large items that fill the width with one medium and one small after
  // them, the one whose large size is nearest `preferred`, as Compose chooses; the medium takes
  // what rounding leaves.
  const ratio = 0.72;
  const sizeFor = (count: number) => Math.round((available - small - gap - count * gap) / (count + ratio));
  let largeCount = 1;
  for (let count = 2; sizeFor(count) >= small * 2; count += 1) {
    if (Math.abs(sizeFor(count) - preferred) < Math.abs(sizeFor(largeCount) - preferred)) largeCount = count;
  }
  const large = sizeFor(largeCount);
  const medium = available - largeCount * (large + gap) - small - gap;
  const startWidths = [...Array<number>(largeCount).fill(large), medium, small];
  const endWidths = [small, medium, ...Array<number>(largeCount).fill(large)];
  const places = [-1, ...startWidths.map((_, index) => index), startWidths.length];
  const lay = (widths: number[]) => {
    // Off either end, past the gutter too, so nothing shows of an item that has left.
    const x: number[] = [-(small + gap + edge)];
    const width: number[] = [small];
    let left = 0;
    for (const each of widths) {
      x.push(left);
      width.push(each);
      left += each + gap;
    }
    x.push(available + gap + edge);
    width.push(small);
    return { x, width };
  };
  return { available, large, medium, small, gap, unit: large + gap, largeCount, places, start: lay(startWidths), end: lay(endWidths) };
}

/** How many items show at once: the large ones, the medium and the small. */
export function carouselVisible(keylines: CarouselKeylines): number {
  return keylines.largeCount + 2;
}

/** How far a carousel of `count` items scrolls: until the arrangement has mirrored. */
export function carouselScrollRange(keylines: CarouselKeylines, count: number): number {
  return Math.max(0, count - carouselVisible(keylines)) * keylines.unit;
}

function along(places: number[], values: number[], place: number): number {
  'worklet';
  if (place <= places[0]!) return values[0]!;
  const last = places.length - 1;
  if (place >= places[last]!) return values[last]!;
  const index = Math.floor(place) + 1;
  const t = place - Math.floor(place);
  return values[index]! + (values[index + 1]! - values[index]!) * t;
}

/**
 * Where item `index` is drawn with the carousel scrolled `scroll` of `range` points: its left
 * edge from the arrangement's start, and its mask's width. Over the last item's worth of
 * scroll the arrangement eases from its start to its end (mirrored) form.
 */
export function carouselPlace(keylines: CarouselKeylines, index: number, scroll: number, range: number): { x: number; width: number } {
  'worklet';
  const place = index - scroll / keylines.unit;
  const { places, start, end, unit } = keylines;
  if (range <= 0) return { x: along(places, start.x, place), width: along(places, start.width, place) };
  // The end form's places run a step later: at the end, the last item is in the last large place.
  const shift = Math.min(1, Math.max(0, (scroll - (range - unit)) / unit));
  const from = { x: along(places, start.x, place), width: along(places, start.width, place) };
  const to = { x: along(places, end.x, place), width: along(places, end.width, place) };
  return { x: from.x + (to.x - from.x) * shift, width: from.width + (to.width - from.width) * shift };
}
