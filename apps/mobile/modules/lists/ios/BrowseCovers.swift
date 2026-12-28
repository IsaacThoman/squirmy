#if os(iOS)
import UIKit

/**
 * A symbol as the app's `Icon` draws one (`src/ui.tsx`, expo-symbols' `SymbolView`): drawn at the
 * system font size, medium weight, then scaled to fit its square (`scaleAspectFit`), not drawn at
 * the square's size, which gives a glyph of other proportions.
 */
func iconImage(_ name: String, size: CGFloat, color: UIColor) -> UIImage? {
  UIImage(systemName: name, withConfiguration: UIImage.SymbolConfiguration(pointSize: UIFont.systemFontSize, weight: .medium))?
    .withTintColor(color, renderingMode: .alwaysOriginal)
}

/** A length on whole pixels, as React Native's layout rounds every edge. */
func onPixels(_ value: CGFloat) -> CGFloat {
  let scale = UIScreen.main.scale
  return (value * scale).rounded() / scale
}

/** A square of `side` centred in `bounds`, on whole pixels. */
func centredSquare(_ side: CGFloat, in bounds: CGRect) -> CGRect {
  let x = onPixels((bounds.width - side) / 2), y = onPixels((bounds.height - side) / 2)
  return CGRect(x: x, y: y, width: onPixels(x + side) - x, height: onPixels(y + side) - y)
}

/**
 * One cover from the server, as `Cover` draws it (`src/ui.tsx`): the image once loaded, its
 * ThumbHash until then (both through expo-image's cache, `Artwork`), and the placeholder symbol on
 * the surface colour when there is no artwork or it can't be had.
 */
final class CoverImageView: UIView {
  private let imageView = UIImageView()
  private let iconView = UIImageView()
  private var cover: CoverSpec?
  private var operation: ListArtworkOperation?
  private var loadToken: UInt64 = 0
  private var icon: (name: String, size: CGFloat, color: UIColor)?

  /**
   * Its corners, rounded as React Native rounds a view (circular arcs, not the continuous curve).
   * The image clips itself and the surface behind it is a rounded background, so no layer with
   * sublayers clips them: that would cost the GPU an offscreen pass for every cover on screen.
   */
  var radius: CGFloat = 0 {
    didSet {
      layer.cornerRadius = radius
      imageView.layer.cornerRadius = radius
    }
  }

  /** Which corners are rounded: a mosaic's covers round only the corner they are in. */
  var roundedCorners: CACornerMask = [.layerMinXMinYCorner, .layerMaxXMinYCorner, .layerMinXMaxYCorner, .layerMaxXMaxYCorner] {
    didSet {
      layer.maskedCorners = roundedCorners
      imageView.layer.maskedCorners = roundedCorners
    }
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    imageView.contentMode = .scaleAspectFill
    imageView.clipsToBounds = true
    imageView.layer.minificationFilter = .trilinear
    iconView.contentMode = .scaleAspectFit
    iconView.isHidden = true
    addSubview(imageView)
    addSubview(iconView)
    isUserInteractionEnabled = false
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  deinit {
    operation?.cancel()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    imageView.frame = bounds
    // `Icon`'s frame: its point size square, centred.
    iconView.frame = centredSquare(icon?.size ?? 0, in: bounds)
  }

  /** The placeholder: `name` at `size` points in `color`, on `surface`. */
  func setIcon(_ name: String, size: CGFloat, color: UIColor, surface: UIColor) {
    backgroundColor = surface
    guard icon?.name != name || icon?.size != size || icon?.color !== color else { return }
    icon = (name, size, color)
    iconView.image = iconImage(name, size: size, color: color)
    setNeedsLayout()
  }

  func setCover(_ next: CoverSpec?) {
    guard next != cover || (next == nil && iconView.isHidden) else { return }
    operation?.cancel()
    operation = nil
    loadToken &+= 1
    cover = next
    guard let next else {
      showIcon()
      return
    }
    iconView.isHidden = true
    if let image = ListArtwork.memoryImage(next) {
      imageView.image = image
      return
    }
    let token = loadToken
    let cached = next.thumbhash.flatMap(ListArtwork.cachedPlaceholder)
    imageView.image = cached
    if cached == nil, let hash = next.thumbhash {
      ListArtwork.decodePlaceholder(hash) { [weak self] image in
        guard let self, self.loadToken == token, let image else { return }
        self.imageView.image = image
      }
    }
    operation = ListArtwork.load(next) { [weak self] image, fromMemory in
      guard let self, self.loadToken == token else { return }
      self.loadToken &+= 1
      self.operation = nil
      guard let image else {
        self.showIcon()
        return
      }
      // As `Cover` does (expo-image's `transition={120}`), except for a cover already in memory.
      if fromMemory || self.window == nil || UIAccessibility.isReduceMotionEnabled {
        self.imageView.image = image
      } else {
        UIView.transition(with: self.imageView, duration: 0.12, options: [.transitionCrossDissolve, .allowUserInteraction]) {
          self.imageView.image = image
        }
      }
    }
  }

  /** Nothing but the surface colour: a mosaic's frame, whose four covers draw in it. */
  func clear(surface: UIColor) {
    operation?.cancel()
    operation = nil
    loadToken &+= 1
    cover = nil
    backgroundColor = surface
    imageView.image = nil
    iconView.isHidden = true
  }

  private func showIcon() {
    imageView.image = nil
    iconView.isHidden = false
  }
}

/**
 * A collection's cover, as `CollectionCover` draws it (`src/library/shared.tsx`): its artwork; a
 * playlist's first four covers as a mosaic; Liked Songs' flat tone (a one-colour gradient) and
 * its symbol; or the placeholder. A station's carries its mark in the corner. Grayed covers fade.
 */
final class CollectionCoverView: UIView {
  private let single = CoverImageView()
  private var tiles: [CoverImageView] = []
  /** Made only for a made cover, so the other tiles carry none. */
  private var made: MadeCoverView?
  /** A built-in list's fill, clipped to its corners. */
  private let gradient = CAGradientLayer()
  private let symbolView = UIImageView()
  private let mark = UIView()
  private let markIcon = UIImageView()
  private var art: CoverArt?
  private var size: CGFloat = 0
  /** A gray tile's opacity. */
  private var baseAlpha: CGFloat = 1
  /** Its tile is pressed: dimmed on top of its own opacity. */
  var pressed = false {
    didSet { if pressed != oldValue { updateAlpha() } }
  }

  private func updateAlpha() {
    alpha = baseAlpha * (pressed ? 0.55 : 1)
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
    clipsToBounds = false
    addSubview(single)
    gradient.startPoint = CGPoint(x: 0.05, y: 0.05)
    gradient.endPoint = CGPoint(x: 0.95, y: 0.95)
    gradient.masksToBounds = true
    layer.addSublayer(gradient)
    symbolView.contentMode = .scaleAspectFit
    addSubview(symbolView)
    mark.backgroundColor = UIColor(white: 0, alpha: 0.6)
    markIcon.contentMode = .scaleAspectFit
    mark.addSubview(markIcon)
    addSubview(mark)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  /** The view the zoom grows out of: the artwork itself, which is what the page's header shows. */
  var zoomView: UIView { self }

  /** A row without content or a tile outside its row releases every cover it was loading or showing. */
  func clear() {
    single.setCover(nil)
    for tile in tiles { tile.setCover(nil) }
    made?.clear()
  }

  func configure(_ art: CoverArt, size: CGFloat, colors: ListColors, dim: Bool) {
    self.size = size
    baseAlpha = dim ? colors.fadedOpacity : 1
    updateAlpha()
    let radius = art.round == true ? size / 2 : CGFloat(art.radius ?? 8)
    if let name = art.name {
      // A made cover draws everything itself; the rest stands aside.
      let made = self.made ?? MadeCoverView()
      if self.made == nil {
        self.made = made
        insertSubview(made, at: 0)
      }
      made.isHidden = false
      made.configure(name: name, tone: UIColor(hex: art.tone ?? "#2E2C33"), covers: art.covers ?? [], radius: radius, colors: colors)
      single.isHidden = true
      single.setCover(nil)
      for tile in tiles {
        tile.isHidden = true
        tile.setCover(nil)
      }
      gradient.isHidden = true
      symbolView.isHidden = true
      mark.isHidden = true
      self.art = art
      setNeedsLayout()
      return
    }
    // A reused tile lets go of the made cover's covers, as it does its own below.
    if let made, !made.isHidden {
      made.isHidden = true
      made.clear()
    }
    let covers = art.covers ?? []
    let isMosaic = covers.count >= 4
    let isGradient = !isMosaic && covers.isEmpty && art.gradient != nil
    // The cover itself, or the mosaic's frame (the surface shows until its covers load).
    single.isHidden = isGradient
    single.radius = radius
    if isMosaic {
      single.clear(surface: colors.surface)
      while tiles.count < 4 {
        let tile = CoverImageView()
        single.addSubview(tile)
        tiles.append(tile)
      }
      let corners: [CACornerMask] = [.layerMinXMinYCorner, .layerMaxXMinYCorner, .layerMinXMaxYCorner, .layerMaxXMaxYCorner]
      for (index, (tile, cover)) in zip(tiles, covers.prefix(4)).enumerated() {
        tile.isHidden = false
        tile.radius = radius
        tile.roundedCorners = corners[index]
        tile.setIcon("music.note", size: max(14, size / 2 * 0.34), color: colors.quiet, surface: colors.surface)
        tile.setCover(cover)
      }
    } else {
      for tile in tiles {
        tile.isHidden = true
        tile.setCover(nil)
      }
      if isGradient {
        single.setCover(nil)
      } else {
        single.setIcon(art.icon ?? "music.note", size: max(14, size * 0.34), color: colors.quiet, surface: colors.surface)
        single.setCover(covers.first)
      }
    }
    gradient.isHidden = !isGradient
    symbolView.isHidden = !isGradient
    if isGradient {
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      gradient.colors = (art.gradient ?? []).map { UIColor(hex: $0).cgColor }
      gradient.cornerRadius = radius
      CATransaction.commit()
      if art.symbol != self.art?.symbol || size != symbolView.bounds.width {
        symbolView.image = art.symbol.flatMap { iconImage($0, size: max(18, size * 0.28), color: UIColor(hex: "#FFF8FF")) }
      }
    }
    mark.isHidden = art.mark == nil
    if let symbol = art.mark, symbol != self.art?.mark {
      markIcon.image = iconImage(symbol, size: 14, color: UIColor(hex: "#FFF8FF"))
    }
    self.art = art
    setNeedsLayout()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    single.frame = bounds
    made?.frame = bounds
    // Two covers a side, split on a whole pixel as React Native lays them out.
    let half = onPixels(bounds.width / 2)
    let edges = [0, half, bounds.width]
    for (index, tile) in tiles.enumerated() {
      let column = index % 2, row = index / 2
      tile.frame = CGRect(x: edges[column], y: edges[row], width: edges[column + 1] - edges[column], height: edges[row + 1] - edges[row])
    }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    gradient.frame = bounds
    CATransaction.commit()
    symbolView.frame = centredSquare(max(18, bounds.width * 0.28), in: bounds)
    mark.frame = CGRect(x: 8, y: 8, width: 27, height: 27)
    mark.layer.cornerRadius = 14
    markIcon.frame = CGRect(x: 6.5, y: 6.5, width: 14, height: 14)
  }
}

/**
 * A made cover (`madeCover`, `src/library/madeArt.ts`, whose `madeCoverLayout` gives the
 * proportions): the list's name in white, bold, at its top left, on one colour of its art, over
 * a row of up to three of its covers. Drawn as `MadeCover` draws it in React Native.
 */
final class MadeCoverView: UIView {
  private let label = UILabel()
  private var tiles: [CoverImageView] = []
  private var count = 0

  override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
    label.textColor = .white
    label.numberOfLines = 3
    label.lineBreakMode = .byTruncatingTail
    label.adjustsFontSizeToFitWidth = true
    label.minimumScaleFactor = 0.7
    addSubview(label)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  func configure(name: String, tone: UIColor, covers: [CoverSpec], radius: CGFloat, colors: ListColors) {
    backgroundColor = tone
    layer.cornerRadius = radius
    label.text = name
    count = min(3, covers.count)
    while tiles.count < count {
      let tile = CoverImageView()
      addSubview(tile)
      tiles.append(tile)
    }
    for (index, tile) in tiles.enumerated() {
      tile.isHidden = index >= count
      if index < count {
        tile.setIcon("music.note", size: 10, color: colors.quiet, surface: tone)
        tile.setCover(covers[index])
      } else {
        tile.setCover(nil)
      }
    }
    setNeedsLayout()
  }

  /** Stops its covers' loads and lets go of their images, while another kind of cover shows. */
  func clear() {
    for tile in tiles { tile.setCover(nil) }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let size = bounds.width
    guard size > 0 else { return }
    let inset = size * 0.085, gap = size * 0.03
    let tile = (size - inset * 2 - gap * 2) / 3
    let font = UIFont.systemFont(ofSize: size * 0.135, weight: .bold)
    if label.font.pointSize != font.pointSize { label.font = font }
    let width = size - inset * 2
    let fits = label.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
    // The name stops short of the row of covers.
    let room = (count > 0 ? size - inset - tile - gap : size - inset) - size * 0.08
    label.frame = CGRect(x: inset, y: size * 0.08, width: width, height: min(fits.height, room))
    for (index, view) in tiles.enumerated() where index < count {
      view.radius = max(2, size * 0.025)
      view.frame = CGRect(x: onPixels(inset + CGFloat(index) * (tile + gap)), y: onPixels(size - inset - tile), width: onPixels(tile), height: onPixels(tile))
    }
  }
}

#endif
