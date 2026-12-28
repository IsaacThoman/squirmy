import SwiftUI

extension EnvironmentValues {
  @Entry var jamPageZoom: JamPageZoom? = nil
}

/// Resolve the actual cell again on return. The row can move or be reused
/// while the detail page is open. Neither end should keep a view alive.
@MainActor final class JamPageZoom: Hashable {
  nonisolated static func == (lhs: JamPageZoom, rhs: JamPageZoom) -> Bool { lhs === rhs }
  nonisolated func hash(into hasher: inout Hasher) { hasher.combine(ObjectIdentifier(self)) }

  private weak var list: ListView?
  private let item: String
  private let tile: String
  weak var target: UIView?
  private weak var lockOwner: AnyObject?
  var backLocked: Bool { lockOwner != nil }

  func setBackLocked(_ locked: Bool, owner: AnyObject) {
    if locked {
      lockOwner = owner
    } else if lockOwner === owner {
      lockOwner = nil
    }
  }

  init?(list: ListView, item: String, tile: String) {
    self.list = list
    self.item = item
    self.tile = tile
    guard source?.window != nil else { return nil }
  }

  private var source: UIView? {
    guard let list, let view = list.zoomView(tile, in: item),
          !view.bounds.isEmpty, list.bounds.intersects(view.convert(view.bounds, to: list)) else { return nil }
    return view
  }

  func transition() -> UIViewController.Transition {
    let options = UIViewController.Transition.ZoomOptions()
    options.interactiveDismissShouldBegin = { [self] _ in !backLocked }
    options.alignmentRectProvider = { [self] context in
      guard let target, let page = context.zoomedViewController.viewIfLoaded,
            target.isDescendant(of: page) else { return nil }
      return JamPageLayout.zoomAlignment(artwork: target.convert(target.bounds, to: page),
                                         source: context.sourceView.bounds.size)
    }
    return .zoom(options: options) { [self] _ in source }
  }
}

/// The signed-in stack adds two gestures on ordinary pushes. A zoomed
/// destination already has UIKit's interactive zoom dismissal.
struct JamPageNavigation: UIViewControllerRepresentable {
  let enabled: Bool

  func makeUIViewController(context: Context) -> Controller {
    let controller = Controller()
    controller.configure(zoom: context.environment.jamPageZoom, enabled: enabled)
    return controller
  }
  func updateUIViewController(_ controller: Controller, context: Context) {
    controller.configure(zoom: context.environment.jamPageZoom, enabled: enabled)
  }
  static func dismantleUIViewController(_ controller: Controller, coordinator: Void) {
    controller.uninstall()
  }

  final class Controller: UIViewController, UIGestureRecognizerDelegate, UINavigationControllerDelegate {
    fileprivate lazy var pan: UIPanGestureRecognizer = {
      let gesture = UIPanGestureRecognizer(target: self, action: #selector(handle))
      gesture.maximumNumberOfTouches = 1
      gesture.delegate = self
      return gesture
    }()
    private weak var page: UIViewController?
    private weak var previousDelegate: UINavigationControllerDelegate?
    private var interaction: JamPagePop?
    private var direction: JamBackGesture?
    private var sign: CGFloat = 1
    fileprivate var zoom: JamPageZoom?

    func configure(zoom nextZoom: JamPageZoom?, enabled: Bool) {
      if zoom !== nextZoom {
        zoom?.setBackLocked(false, owner: self)
        zoom = nextZoom
      }
      zoom?.setBackLocked(!enabled, owner: self)
      pan.isEnabled = enabled
      if !enabled { cancel() }
      if let zoom, let parent, parent.preferredTransition == nil {
        parent.preferredTransition = zoom.transition()
      }
    }

    // NavigationStack has already picked an animator by didMove or
    // viewWillAppear. Configure the destination as the child is attached.
    override func willMove(toParent parent: UIViewController?) {
      super.willMove(toParent: parent)
      guard let zoom, let parent else { return }
      parent.preferredTransition = zoom.transition()
    }

    override func viewDidAppear(_ animated: Bool) {
      super.viewDidAppear(animated)
      guard let stack = navigationController, let top = stack.topViewController,
            top.preferredTransition == nil, stack.viewControllers.count > 1 else { return }
      var owner = parent
      while let current = owner, current !== top { owner = current.parent }
      guard owner === top else { return }
      // SwiftUI can reset preferredTransition when a nested page pops.
      // Restore this page's own tile before another Back gesture begins.
      if let zoom {
        top.preferredTransition = zoom.transition()
        return
      }
      page = top
      if pan.view !== top.view { top.view.addGestureRecognizer(pan) }
    }

    func uninstall() {
      cancel()
      zoom?.setBackLocked(false, owner: self)
      pan.view?.removeGestureRecognizer(pan)
      page = nil
    }

    private func cancel() {
      interaction?.cancel()
      interaction = nil
      direction = nil
    }

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
      guard let page, let stack = page.navigationController, let view = page.viewIfLoaded,
            stack.topViewController === page, stack.viewControllers.count > 1, stack.transitionCoordinator == nil,
            page.preferredTransition == nil, page.presentedViewController == nil, interaction == nil else { return false }
      sign = view.effectiveUserInterfaceLayoutDirection == .rightToLeft ? -1 : 1
      let movement = pan.translation(in: view)
      let touch = pan.location(in: view)
      let start = CGPoint(x: touch.x - movement.x, y: touch.y - movement.y)
      guard let axis = JamBackGesture.begin(translation: reading(movement), velocity: reading(pan.velocity(in: view)),
                                           fromEdge: sign < 0 ? view.bounds.width - start.x : start.x) else { return false }
      var hit = view.hitTest(start, with: nil)
      while let current = hit, current !== view {
        if current is UITextField || current is UISlider { return false }
        if axis == .across, let song = current as? SongRowCell, song.squirmyHasLeadingSwipe { return false }
        if let cell = current as? UICollectionViewCell, cell.configurationState.isSwiped { return false }
        if axis == .down, let list = current as? UICollectionView, list.visibleCells.contains(where: { $0.configurationState.isSwiped }) {
          return false
        }
        if let scroll = current as? UIScrollView, scroll.isScrollEnabled {
          let inset = scroll.adjustedContentInset
          let right = scroll.contentSize.width + inset.right - scroll.bounds.width
          let offset = CGPoint(x: sign < 0 ? right - scroll.contentOffset.x : scroll.contentOffset.x + inset.left,
                               y: scroll.contentOffset.y + inset.top)
          let vertical = scroll.alwaysBounceVertical || scroll.contentSize.height + inset.top + inset.bottom > scroll.bounds.height + 0.5
          if !axis.allowsScroll(offset: offset, horizontal: right + inset.left > 0.5, vertical: vertical,
                                bouncing: scroll.isDecelerating, refreshable: scroll.refreshControl != nil) { return false }
        }
        hit = current.superview
      }
      direction = axis
      return true
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
      if let scroll = other.view as? UIScrollView, scroll.panGestureRecognizer === other { return true }
      return other === page?.navigationController?.interactiveContentPopGestureRecognizer
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
      // Touching the header can close a swiped cell before the finger has
      // moved far enough to start Back. Let the list finish that dismissal
      // and still arbitrate the pan at its original location.
      pan.state == .possible && other.state == .ended && other.view is UICollectionView
        && !(other is UIPanGestureRecognizer)
    }

    private func reading(_ point: CGPoint) -> CGPoint { CGPoint(x: point.x * sign, y: point.y) }

    @objc private func handle() {
      guard let page, let direction, let surface = pan.view?.window else { cancel(); return }
      // Measure in the stationary window while the page moves with the finger.
      let movement = reading(pan.translation(in: surface))
      let size = page.view.bounds.size
      switch pan.state {
      case .began:
        guard let stack = page.navigationController, stack.topViewController === page,
              stack.transitionCoordinator == nil else { return }
        interaction = JamPagePop(direction: direction, sign: sign)
        // UIKit obtains both animators synchronously during pop. Leave the
        // stack's delegate in charge of every subsequent navigation event.
        let original = stack.delegate
        previousDelegate = original
        stack.delegate = self
        defer {
          if stack.delegate === self { stack.delegate = original }
          previousDelegate = nil
        }
        if stack.popViewController(animated: true) == nil { interaction = nil }
      case .changed:
        interaction?.update(direction.progress(movement, size: size))
      case .ended, .cancelled, .failed:
        let finish = pan.state == .ended && direction.finishes(movement, velocity: reading(pan.velocity(in: surface)), size: size)
        if finish { interaction?.finish() } else { interaction?.cancel() }
        interaction = nil
        self.direction = nil
      default: break
      }
    }

    func navigationController(_ navigationController: UINavigationController, willShow viewController: UIViewController, animated: Bool) {
      previousDelegate?.navigationController?(navigationController, willShow: viewController, animated: animated)
    }

    func navigationController(_ navigationController: UINavigationController,
                              animationControllerFor operation: UINavigationController.Operation,
                              from: UIViewController, to: UIViewController) -> UIViewControllerAnimatedTransitioning? {
      operation == .pop && from === page ? interaction : nil
    }

    func navigationController(_ navigationController: UINavigationController,
                              interactionControllerFor animationController: UIViewControllerAnimatedTransitioning)
      -> UIViewControllerInteractiveTransitioning? {
      animationController as? JamPagePop
    }
  }
}

/// Like RNSPercentDrivenInteractiveTransition, scrub a linear property animator
/// directly under the finger, then give the remaining travel to UIKit's spring.
private final class JamPagePop: UIPercentDrivenInteractiveTransition, UIViewControllerAnimatedTransitioning {
  let direction: JamBackGesture
  let sign: CGFloat
  private var animator: UIViewPropertyAnimator?
  init(direction: JamBackGesture, sign: CGFloat) { self.direction = direction; self.sign = sign }

  func transitionDuration(using context: UIViewControllerContextTransitioning?) -> TimeInterval {
    UIAccessibility.isReduceMotionEnabled ? 0.18 : 0.5
  }

  override func update(_ percentComplete: CGFloat) {
    animator?.fractionComplete = percentComplete
    super.update(percentComplete)
  }

  override func finish() {
    settle(reversed: false)
    super.finish()
  }

  override func cancel() {
    settle(reversed: true)
    super.cancel()
  }

  private func settle(reversed: Bool) {
    guard let animator else { return }
    self.animator = nil
    let progress = animator.fractionComplete
    animator.pauseAnimation()
    animator.isReversed = reversed
    // RNSScreenStackAnimator uses this damping ratio to approximate UIKit's
    // default navigation spring while respecting the transition duration.
    let timing: UITimingCurveProvider = UIAccessibility.isReduceMotionEnabled
      ? UICubicTimingParameters(animationCurve: .easeOut)
      : UISpringTimingParameters(dampingRatio: 4.56)
    let durationFactor = reversed ? max(0.05, progress) : 1 - progress
    animator.continueAnimation(withTimingParameters: timing, durationFactor: durationFactor)
  }

  func animateTransition(using context: UIViewControllerContextTransitioning) {
    guard let from = context.view(forKey: .from), let to = context.view(forKey: .to) else {
      context.completeTransition(false)
      return
    }
    let container = context.containerView
    let radius = from.layer.cornerRadius
    let curve = from.layer.cornerCurve
    let clips = from.clipsToBounds
    let down = direction == .down
    let width = sign * container.bounds.width
    container.insertSubview(to, belowSubview: from)
    let shade = UIView(frame: container.bounds)
    shade.backgroundColor = .black
    shade.alpha = 0.1
    container.insertSubview(shade, belowSubview: from)
    if down {
      from.layer.cornerRadius = 34
      from.layer.cornerCurve = .continuous
      from.clipsToBounds = true
    } else if !UIAccessibility.isReduceMotionEnabled {
      to.transform = CGAffineTransform(translationX: -width * 0.3, y: 0)
    }
    let animator = UIViewPropertyAnimator(duration: transitionDuration(using: context), curve: .linear) {
      from.transform = CGAffineTransform(translationX: down ? 0 : width, y: down ? container.bounds.height : 0)
      to.transform = .identity
      shade.alpha = 0
    }
    animator.addCompletion { _ in
      shade.removeFromSuperview()
      from.transform = .identity
      to.transform = .identity
      from.layer.cornerRadius = radius
      from.layer.cornerCurve = curve
      from.clipsToBounds = clips
      context.completeTransition(!context.transitionWasCancelled)
    }
    animator.isUserInteractionEnabled = true
    self.animator = animator
  }
}
