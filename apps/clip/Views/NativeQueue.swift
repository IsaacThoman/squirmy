import SwiftUI

/// Use the same collection view reorder accessory and ListMoves as the phone.
/// The handle owns the drag, so moving a row cannot trigger its swipe actions.
struct JamQueueList<Header: View, Heading: View>: UIViewRepresentable {
  let live: JamSnapshot
  let browse: (JamPage?) -> Void
  @ViewBuilder let header: () -> Header
  @ViewBuilder let heading: (UpcomingList, Int) -> Heading
  @EnvironmentObject private var client: JamClient

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeUIView(context: Context) -> QueueCollection {
    let coordinator = context.coordinator
    var style = UICollectionLayoutListConfiguration(appearance: .plain)
    style.backgroundColor = .clear
    style.showsSeparators = false
    style.leadingSwipeActionsConfigurationProvider = { [weak coordinator] path in
      coordinator?.swipes(at: path, leading: true)
    }
    style.trailingSwipeActionsConfigurationProvider = { [weak coordinator] path in
      coordinator?.swipes(at: path, leading: false)
    }
    let configuration = style
    let layout = UICollectionViewCompositionalLayout { index, environment in
      let section = NSCollectionLayoutSection.list(using: configuration, layoutEnvironment: environment)
      // The player is first. Each upcoming list follows its own heading.
      if index > 0 && index.isMultiple(of: 2) { section.contentInsets.trailing = 24 }
      return section
    }
    let list = QueueCollection(frame: .zero, collectionViewLayout: layout)
    list.delegate = coordinator
    list.backgroundColor = .clear
    list.overrideUserInterfaceStyle = .dark
    list.allowsSelection = false
    list.contentInsetAdjustmentBehavior = .never
    list.onRelease = { [weak coordinator] in coordinator?.refresh() }
    coordinator.configure(list)
    return list
  }

  func updateUIView(_ list: QueueCollection, context: Context) {
    context.coordinator.parent = self
    if !list.moving { context.coordinator.refresh() }
  }

  final class QueueCollection: UICollectionView {
    var onRelease: (() -> Void)?
    private(set) var moving = false

    override func beginInteractiveMovementForItem(at indexPath: IndexPath) -> Bool {
      moving = super.beginInteractiveMovementForItem(at: indexPath)
      return moving
    }

    override func endInteractiveMovement() {
      super.endInteractiveMovement()
      moving = false
      onRelease?()
    }

    override func cancelInteractiveMovement() {
      super.cancelInteractiveMovement()
      moving = false
      onRelease?()
    }
  }

  @MainActor final class Coordinator: NSObject, UICollectionViewDelegate {
    typealias Snapshot = NSDiffableDataSourceSnapshot<String, String>
    var parent: JamQueueList
    private var data: UICollectionViewDiffableDataSource<String, String>!
    private var rows: [String: (UpcomingList, QueueEntry)] = [:]
    private var version: Int?
    private var autoplay: Bool?

    init(_ parent: JamQueueList) { self.parent = parent }

    func configure(_ list: UICollectionView) {
      let cell = UICollectionView.CellRegistration<UICollectionViewListCell, String> { [weak self] cell, _, id in
        self?.render(cell, id: id)
      }
      data = UICollectionViewDiffableDataSource(collectionView: list) { list, index, id in
        list.dequeueConfiguredReusableCell(using: cell, for: index, item: id)
      }
      data.reorderingHandlers.canReorderItem = { [weak self] id in self?.rows[id] != nil }
      data.reorderingHandlers.didReorder = { [weak self] transaction in
        self?.reordered(transaction.initialSnapshot, transaction.finalSnapshot)
      }
    }

    private func render(_ cell: UICollectionViewListCell, id: String) {
      cell.backgroundConfiguration = .clear()
      let parent = parent
      let live = parent.live
      if let (part, entry) = rows[id] {
        cell.accessories = rows.count > 1 ? [.reorder(displayed: .always)] : []
        cell.contentConfiguration = UIHostingConfiguration {
          JamQueueRow(live: live, entry: entry, list: part, browse: parent.browse)
            .id(entry.id)
            .foregroundStyle(.white).buttonStyle(.plain)
            .environmentObject(parent.client)
        }
        .margins(.all, 0).margins(.leading, 24)
      } else {
        cell.accessories = []
        cell.contentConfiguration = UIHostingConfiguration {
          Group {
            if id == "player" { parent.header() }
            else if let part = UpcomingList(rawValue: id), let queue = live.queue {
              parent.heading(part, part.entries(in: queue).count)
            }
          }
          .buttonStyle(.plain).foregroundStyle(.white).tint(.white)
          .environmentObject(parent.client)
        }
        .margins(.all, 0)
      }
    }

    func refresh() {
      let live = parent.live
      let previous = data.snapshot()
      let rebuild = version != live.queueVersion || autoplay != live.state.autoplay || parent.client.notice != nil
      var next = previous
      if rebuild {
        version = live.queueVersion
        autoplay = live.state.autoplay
        rows.removeAll(keepingCapacity: true)
        next = Snapshot()
        next.appendSections(["player"])
        next.appendItems(["player"])
        if let queue = live.queue {
          for part in live.visibleLists {
            let entries = part.entries(in: queue)
            guard !entries.isEmpty else { continue }
            // Headings are separate, non-movable sections like the full app.
            next.appendSections(["heading:\(part.rawValue)"])
            next.appendItems([part.rawValue])
            next.appendSections([part.rawValue])
            next.appendItems(entries.map(\.id))
            for entry in entries { rows[entry.id] = (part, entry) }
          }
        }
      }
      // Summary and heart updates are observed by each hosted SwiftUI row.
      // A transport-only update needs just the player and its toggles.
      let existing = Set(previous.itemIdentifiers)
      next.reconfigureItems(rebuild ? next.itemIdentifiers.filter(existing.contains) : ["player"])
      data.apply(next, animatingDifferences: rebuild && !existing.isEmpty && !UIAccessibility.isReduceMotionEnabled)
    }

    func collectionView(_ list: UICollectionView, targetIndexPathForMoveOfItemFromOriginalIndexPath original: IndexPath,
                        atCurrentIndexPath current: IndexPath, toProposedIndexPath proposed: IndexPath) -> IndexPath {
      let snapshot = data.snapshot()
      let sections = snapshot.sectionIdentifiers.map { id in
        let movable = UpcomingList(rawValue: id) != nil
        return ListMoves.Section(id: id, items: snapshot.itemIdentifiers(inSection: id),
                                 group: movable ? "queue" : nil, reorders: movable)
      }
      return ListMoves.target(original: original, current: current, proposed: proposed, sections: sections)
    }

    private func reordered(_ before: Snapshot, _ after: Snapshot) {
      func sections(_ value: Snapshot) -> [(id: String, items: [String])] {
        value.sectionIdentifiers.map { ($0, value.itemIdentifiers(inSection: $0)) }
      }
      guard let move = ListMoves.moved(before: sections(before), after: sections(after)),
            let (_, entry) = rows[move.item], let part = UpcomingList(rawValue: move.toSection),
            let live = parent.client.live, parent.client.connected,
            let target = JamQueueDestination.place(entryID: entry.id, into: part, after: move.after, in: live) else {
        version = nil
        return
      }
      parent.client.move(entry, to: part, index: target.index)
    }

    func swipes(at path: IndexPath, leading: Bool) -> UISwipeActionsConfiguration? {
      guard let id = data.itemIdentifier(for: path), let (part, entry) = rows[id] else { return nil }
      let client = parent.client
      let available = entry.isPlayable && client.summary(entry)?.playableInJam == true
      let manual = parent.live.queue?.manual
      var actions: [UIContextualAction] = []
      if !leading {
        let remove = UIContextualAction(style: .destructive, title: "Remove") { _, _, done in
          client.send(.removeFromQueue(entryId: entry.id))
          done(true)
        }
        remove.image = UIImage(systemName: "trash")
        actions.append(remove)
      }
      if available && (leading ? manual?.last?.id : manual?.first?.id) != id {
        let add = UIContextualAction(style: .normal, title: leading ? "Add to Queue" : "Play Next") { _, _, done in
          client.queue(entry, in: part, placement: leading ? .last : .next)
          done(true)
        }
        add.image = UIImage(systemName: leading ? "text.append" : "text.line.first.and.arrowtriangle.forward")
        add.backgroundColor = UIColor(leading ? .jamSwipeQueue : .jamSwipeNext)
        actions.append(add)
      }
      return actions.isEmpty ? nil : UISwipeActionsConfiguration(actions: actions)
    }
  }
}
