import ExpoModulesCore

#if os(iOS)
import QuartzCore
import UIKit

/** Now Playing's backdrop (`ColorFieldView`): a few soft spots of the cover's colours drifting over one base colour. */
public class ColorFieldModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SquirmyColorField")

    View(ColorFieldView.self) {
      Prop("base") { (view: ColorFieldView, color: UIColor?) in
        view.base = color ?? .black
      }
      Prop("spots") { (view: ColorFieldView, colors: [UIColor]?) in
        view.spots = colors ?? []
      }
      Prop("moving") { (view: ColorFieldView, moving: Bool?) in
        view.moving = moving ?? true
      }
      Prop("fadeMs") { (view: ColorFieldView, ms: Double?) in
        view.fade = (ms ?? 600) / 1000
      }
      OnViewDidUpdateProps { view in
        view.apply()
      }
    }
  }
}

/**
 * Apple Music's Now Playing backdrop: large, soft spots of the cover's colours, each where it sits
 * on the cover, drifting and breathing slowly over a base colour. Everything moves by Core
 * Animation, which runs in the render server: the app's threads do nothing while it plays, and
 * nothing per frame. Each spot is a radial gradient drawn once, small (it is a blur, so a quarter
 * of the screen's resolution loses nothing), then moved and scaled as a bitmap.
 *
 * `moving` false (Reduce Motion, or Now Playing closed) leaves the spots still where they rest. A
 * new song's colours fade in over `fade` seconds, at once when 0. It takes no touches and is not an
 * accessibility element.
 */
class ColorFieldView: ExpoView {
  /** Where each spot rests, as a share of the view (top left, top right, bottom left, bottom right). */
  private static let rests: [CGPoint] = [CGPoint(x: 0.18, y: 0.2), CGPoint(x: 0.86, y: 0.34), CGPoint(x: 0.2, y: 0.74), CGPoint(x: 0.82, y: 0.92)]
  /** Seconds a spot takes around its loop, and to breathe in and out: all different, so the field never repeats in step. */
  private static let loops: [CFTimeInterval] = [31, 37, 41, 29]
  private static let breaths: [CFTimeInterval] = [19, 23, 17, 21]

  private let baseLayer = CALayer()
  private var spotLayers: [CAGradientLayer] = []
  var base: UIColor = .black
  var spots: [UIColor] = []
  var moving = true
  var fade: CFTimeInterval = 0.6
  private var shown: (base: UIColor, spots: [UIColor])?
  private var laidOut: CGSize = .zero
  private var animating = false

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    isAccessibilityElement = false
    clipsToBounds = true
    layer.addSublayer(baseLayer)
    for _ in 0..<4 {
      let spot = CAGradientLayer()
      spot.type = .radial
      spot.startPoint = CGPoint(x: 0.5, y: 0.5)
      spot.endPoint = CGPoint(x: 1, y: 1)
      spot.locations = [0, 0.5, 1]
      spot.shouldRasterize = true
      spot.rasterizationScale = 0.25 * UIScreen.main.scale
      layer.addSublayer(spot)
      spotLayers.append(spot)
    }
  }

  /** Takes the props in, once per update. */
  func apply() {
    if shown?.base != base || shown?.spots != spots {
      let first = shown == nil
      CATransaction.begin()
      CATransaction.setAnimationDuration(first ? 0 : fade)
      CATransaction.setDisableActions(first || fade <= 0)
      CATransaction.setAnimationTimingFunction(CAMediaTimingFunction(name: .easeInEaseOut))
      baseLayer.backgroundColor = base.cgColor
      for (index, spot) in spotLayers.enumerated() {
        let color = index < spots.count ? spots[index] : base
        // The middle stop keeps the spot full for a while before it falls off, as a blur of a patch of colour does.
        spot.colors = [color.cgColor, color.withAlphaComponent(0.62).cgColor, color.withAlphaComponent(0).cgColor]
      }
      CATransaction.commit()
      shown = (base, spots)
    }
    animate()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard bounds.size != laidOut else {
      return
    }
    laidOut = bounds.size
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    baseLayer.frame = bounds
    let side = max(bounds.width, bounds.height) * 1.05
    for (index, spot) in spotLayers.enumerated() {
      spot.bounds = CGRect(x: 0, y: 0, width: side, height: side)
      spot.position = rest(index)
    }
    CATransaction.commit()
    // The loops are drawn for this size.
    animating = false
    animate()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    // Animations go with the layer when it leaves a window; put them back when it returns.
    animating = false
    animate()
  }

  private func rest(_ index: Int) -> CGPoint {
    let point = Self.rests[index]
    return CGPoint(x: bounds.width * point.x, y: bounds.height * point.y)
  }

  private func animate() {
    let run = moving && window != nil && bounds.width > 0
    guard run != animating else {
      return
    }
    animating = run
    for (index, spot) in spotLayers.enumerated() {
      spot.removeAnimation(forKey: "drift")
      spot.removeAnimation(forKey: "breath")
      guard run else {
        continue
      }
      // A loop that starts and ends where the spot rests, so starting and stopping never jumps it.
      let from = rest(index)
      let radius = CGSize(width: bounds.width * 0.2, height: bounds.height * 0.12)
      // Every other spot goes the other way round. The loop's centre is beside the rest point, so the
      // loop starts there, at its far side.
      let turn: CGFloat = index % 2 == 0 ? 1 : -1
      let start: CGFloat = turn > 0 ? .pi : 0
      let centre = CGPoint(x: from.x + turn * radius.width, y: from.y)
      let path = CGMutablePath()
      let steps = 48
      for step in 0...steps {
        let angle = start + turn * 2 * CGFloat.pi * CGFloat(step) / CGFloat(steps)
        let point = CGPoint(x: centre.x + radius.width * cos(angle), y: centre.y + radius.height * sin(angle))
        if step == 0 { path.move(to: point) } else { path.addLine(to: point) }
      }
      let drift = CAKeyframeAnimation(keyPath: "position")
      drift.path = path
      drift.calculationMode = .cubicPaced
      drift.duration = Self.loops[index]
      drift.repeatCount = .infinity
      drift.isRemovedOnCompletion = false
      spot.add(drift, forKey: "drift")

      let breath = CABasicAnimation(keyPath: "transform.scale")
      breath.fromValue = 1
      breath.toValue = index % 2 == 0 ? 1.25 : 0.8
      breath.duration = Self.breaths[index]
      breath.autoreverses = true
      breath.repeatCount = .infinity
      breath.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
      breath.isRemovedOnCompletion = false
      spot.add(breath, forKey: "breath")
    }
  }
}
#else
// Expo registers this class on Apple platforms. The TV has no Now Playing backdrop of this kind.
public class ColorFieldModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SquirmyColorFieldUnavailable")
  }
}
#endif
