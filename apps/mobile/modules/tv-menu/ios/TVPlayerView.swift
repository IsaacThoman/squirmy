import ExpoModulesCore
import UIKit

struct PlayerItem: Record {
  @Field var id: String = ""
  @Field var label: String = ""
  @Field var icon: String?
  @Field var active: Bool = false
  @Field var disabled: Bool = false
  @Field var failed: Bool = false
  @Field var actions: [MenuAction] = []
}

/// Stable UIKit focus targets. The playback clock updates a separate view, never this menu tree.
final class TVPlayerView: ExpoView {
  let onCommand = EventDispatcher()
  let timer = UILabel()
  private var buttons: [String: TrackedMenuButton] = [:]
  private var items: [PlayerItem] = []
  private let panels = UIVisualEffectView()
  private let selection = UIView()
  private var indicators: [String: UIView] = [:]
  private let size: CGFloat = 70
  private let spacing: CGFloat = 24

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = false
    if #available(tvOS 26.0, *) {
      panels.effect = UIGlassEffect(style: .clear)
    } else {
      panels.effect = UIBlurEffect(style: .dark)
    }
    panels.layer.cornerRadius = size / 2
    panels.clipsToBounds = true
    selection.backgroundColor = UIColor.white.withAlphaComponent(0.30)
    selection.layer.cornerRadius = (size - 8) / 2
    panels.contentView.addSubview(selection)
    addSubview(panels)
    timer.font = .monospacedDigitSystemFont(ofSize: 25, weight: .medium)
    timer.textColor = .secondaryLabel
    addSubview(timer)
  }

  func update(_ next: [PlayerItem]) {
    items = next
    for id in buttons.keys.filter({ id in !next.contains { $0.id == id } }) {
      buttons.removeValue(forKey: id)?.removeFromSuperview()
      indicators.removeValue(forKey: id)?.removeFromSuperview()
    }
    for item in next {
      let id = item.id
      if buttons[id] == nil {
        let button = TrackedMenuButton(type: .system)
        button.preferredMenuElementOrder = .fixed
        button.addAction(UIAction { [weak self] _ in self?.onCommand(["id": id]) }, for: .primaryActionTriggered)
        button.onMenuDidClose = { [weak self] in
          guard let self, let current = self.items.first(where: { $0.id == id }) else { return }
          self.configure(current)
        }
        buttons[id] = button
        addSubview(button)
      }
      configure(item)
    }
    setNeedsLayout()
  }

  private func configure(_ item: PlayerItem) {
    guard let button = buttons[item.id], !button.isMenuOpen else { return }
    let segment = item.id == "lyrics" || item.id == "queue"
    // A dot keeps the active backdrop and remote output distinct from white focus.
    if !segment && item.active && indicators[item.id] == nil {
      let dot = UIView()
      dot.isUserInteractionEnabled = false
      dot.layer.cornerRadius = 2.5
      dot.backgroundColor = .white
      button.addSubview(dot)
      indicators[item.id] = dot
    }
    let dot = indicators[item.id]
    dot?.isHidden = !item.active
    var style: UIButton.Configuration
    if segment {
      style = .plain()
    } else if #available(tvOS 26.0, *) {
      style = .clearGlass()
    } else {
      style = .bordered()
    }
    style.cornerStyle = .capsule
    style.contentInsets = .zero
    if let icon = item.icon {
      style.image = UIImage(systemName: icon)
      style.preferredSymbolConfigurationForImage = UIImage.SymbolConfiguration(pointSize: 26, weight: .medium)
    } else {
      style.attributedTitle = AttributedString(item.label, attributes: AttributeContainer([.font: UIFont.systemFont(ofSize: 29, weight: .semibold)]))
    }
    button.configuration = style
    button.isEnabled = !item.disabled
    button.accessibilityLabel = item.label
    button.accessibilityTraits = item.active ? [.button, .selected] : .button
    button.configurationUpdateHandler = { button in
      guard var config = button.configuration else { return }
      config.baseForegroundColor = button.isFocused ? .black : item.failed ? .systemRed : .white
      if segment {
        config.background.backgroundColor = button.isFocused ? .white : .clear
      } else if item.active {
        dot?.backgroundColor = button.isFocused ? .black : .white
      }
      button.configuration = config
    }
    button.setNeedsUpdateConfiguration()
    let elements = item.actions.compactMap { menuElement($0) { [weak self] action in
      self?.onCommand(["id": item.id, "action": action])
    } }
    button.menu = elements.isEmpty ? nil : UIMenu(children: elements)
    button.showsMenuAsPrimaryAction = !elements.isEmpty
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let bottom = bounds.height - size
    var x = bounds.width
    for id in ["more", "heart", "modes"] {
      x -= size
      buttons[id]?.frame = CGRect(x: x, y: 0, width: size, height: size)
      x -= spacing
    }
    timer.sizeToFit()
    timer.frame.origin = CGPoint(x: x - timer.bounds.width, y: (size - timer.bounds.height) / 2)
    buttons["info"]?.frame = CGRect(x: 0, y: bottom, width: 122, height: size)
    let width: CGFloat = 172
    panels.frame = CGRect(x: bounds.width - width, y: bottom, width: width, height: size)
    selection.isHidden = true
    for (index, id) in ["lyrics", "queue"].enumerated() {
      let slot = CGRect(x: CGFloat(index) * width / 2, y: 0, width: width / 2, height: size).insetBy(dx: 4, dy: 4)
      buttons[id]?.frame = slot.offsetBy(dx: panels.frame.minX, dy: bottom)
      if items.contains(where: { $0.id == id && $0.active }) {
        selection.frame = slot
        selection.isHidden = false
      }
    }
    x = panels.frame.minX
    for id in ["device", "guests", "artwork", "liquid"] {
      x -= spacing + size
      buttons[id]?.frame = CGRect(x: x, y: bottom, width: size, height: size)
      indicators[id]?.frame = CGRect(x: (size - 5) / 2, y: size - 11, width: 5, height: 5)
    }
  }
}

/// The focus guide owns remote input. UIKit draws the timeline and measures the time labels.
final class TVTimelineView: ExpoView {
  let elapsed = UILabel()
  let remaining = UILabel()
  var progress: Double = 0
  var preview = false
  var active = false
  private let track = UIView()
  private let fill = UIView()
  private let marker = UIView()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    accessibilityElementsHidden = true
    track.clipsToBounds = true
    track.backgroundColor = UIColor.white.withAlphaComponent(0.10)
    track.layer.borderColor = UIColor.white.withAlphaComponent(0.14).cgColor
    track.layer.borderWidth = 1
    track.addSubview(fill)
    addSubview(track)
    addSubview(marker)
    for label in [elapsed, remaining] {
      label.font = .monospacedDigitSystemFont(ofSize: 24, weight: .semibold)
      addSubview(label)
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let height: CGFloat = active ? 14 : 6
    let x = bounds.width * CGFloat(progress)
    track.frame = CGRect(x: 0, y: 21 - height / 2, width: bounds.width, height: height)
    track.layer.cornerRadius = height / 2
    fill.frame = CGRect(x: 0, y: 0, width: x, height: height)
    fill.backgroundColor = UIColor.white.withAlphaComponent(active ? 0.58 : 0.38)
    marker.frame = CGRect(x: min(bounds.width - 3, max(0, x - 1.5)), y: 21 - height / 2 - 2, width: 3, height: height + 4)
    marker.layer.cornerRadius = 1.5
    marker.backgroundColor = preview ? .systemOrange : .white
    for label in [elapsed, remaining] {
      label.textColor = active ? .white : .secondaryLabel
      label.sizeToFit()
    }
    remaining.frame.origin = CGPoint(x: bounds.width - remaining.bounds.width, y: 38)
    elapsed.frame.origin = CGPoint(x: max(0, min(x - elapsed.bounds.width / 2, remaining.frame.minX - elapsed.bounds.width - 16)), y: 38)
  }
}
