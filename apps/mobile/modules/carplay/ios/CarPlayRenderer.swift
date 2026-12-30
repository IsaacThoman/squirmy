import CarPlay
import UIKit

@MainActor
final class CarPlayRenderer {
  private struct RenderedRow {
    let model: CarPlayRow
    let item: CPListTemplateItem
  }

  private struct RenderedSection {
    let title: String?
    let rows: [RenderedRow]

    func hasSameLayout(as other: RenderedSection) -> Bool {
      title == other.title && rows.count == other.rows.count &&
        zip(rows, other.rows).allSatisfy { $0.item === $1.item }
    }
  }

  private final class ListState {
    var model: CarPlayList?
    var sections: [RenderedSection] = []
    var headerActions: [CarPlayRow] = []
    var retryHeader = false
  }

  /// Tracks in-flight batched tile updates on a `CPListImageRowItem` so 8 covers arriving together
  /// emit 1–2 XPC updates instead of 8 full-array re-serializations.
  private final class ImageRowState {
    var pendingImages: [Int: UIImage] = [:]
    var failed: [Int: URL] = [:]
    var flushScheduled = false
  }

  let artwork: CarPlayArtwork
  private let lists = NSHashTable<CPListTemplate>.weakObjects()
  var traits: UITraitCollection
  var select: ((String, String, (() -> Void)?) -> Void)?

  init(traits: UITraitCollection, artwork: CarPlayArtwork? = nil) {
    self.traits = traits
    self.artwork = artwork ?? CarPlayArtwork()
  }

  var scale: CGFloat { max(traits.displayScale, 1) }
  var listImagePixels: Int { pixels(for: CPListItem.maximumImageSize) }

  var chipImagePixels: Int { pixels(for: CPListImageRowItemCondensedElement.maximumImageSize) }
  var imageRowImagePixels: Int { pixels(for: CPListImageRowItemImageGridElement.maximumImageSize) }

  var headerImagePixels: Int {
    if #available(iOS 27.0, *) {
      return pixels(for: CPThumbnailImage.maximumImageSize(forAspectRatio: 1))
    }
    return Int(180 * scale)
  }

  var maximumImageRowItems: Int {
    // CPMaximumNumberOfGridImages covers multi-line layouts too. Reserve those for Jump back in.
    min(8, Int(CPMaximumNumberOfGridImages))
  }

  func make(_ model: CarPlayList) -> CPListTemplate {
    let template = CPListTemplate(title: model.title, sections: [])
    template.userInfo = ListState()
    lists.add(template)
    render(model, into: template)
    return template
  }

  func id(of template: CPTemplate) -> String? {
    (template.userInfo as? ListState)?.model?.id
  }

  /// CarPlay can keep displaying the previous stack when installing a new account's root
  /// fails. Retire its callbacks and clear the old account's content before the handoff.
  func invalidate() {
    select = nil
    artwork.resetInFlight()
    for list in lists.allObjects where id(of: list) != "_launch" {
      list.userInfo = nil
      if #available(iOS 26.4, *) { list.listHeader = nil }
      list.emptyViewTitleVariants = [NSLocalizedString("Opening Squirmy…", comment: "CarPlay startup")]
      list.emptyViewSubtitleVariants = []
      list.showsSpinnerWhileEmpty = true
      list.updateSections([])
    }
  }

  func update(_ model: CarPlayList) {
    for list in lists.allObjects where id(of: list) == model.id {
      render(model, into: list)
    }
  }

  func render(_ model: CarPlayList, into template: CPListTemplate) {
    guard let state = template.userInfo as? ListState else { return }
    let oldModel = state.model
    let actions = headerActions(for: model)
    let headerIds = Set(actions.map(\.id))
    // Match prior rows across all sections so inserting or removing a section above preserves
    // existing `CPListItem` / `CPListImageRowItem` instances and their loaded artwork.
    var oldById = Dictionary(
      state.sections.flatMap(\.rows).map { ($0.model.id, $0) },
      uniquingKeysWith: { first, _ in first }
    )
    var remaining = Int(CPListTemplate.maximumItemCount)
    var sections: [RenderedSection] = []
    for section in model.sections {
      guard remaining > 0, sections.count < CPListTemplate.maximumSectionCount else { break }
      let rows = section.items.filter { !headerIds.contains($0.id) }
      guard !rows.isEmpty else { continue }
      let items = rows.prefix(remaining).map { row in
        render(row, previous: oldById.removeValue(forKey: row.id), templateId: model.id)
      }
      remaining -= items.count
      sections.append(RenderedSection(title: section.title, rows: items))
    }
    if sections.count != state.sections.count ||
      !zip(sections, state.sections).allSatisfy({ $0.hasSameLayout(as: $1) }) {
      template.updateSections(sections.map { CPListSection(items: $0.rows.map(\.item), header: $0.title, sectionIndexTitle: nil) })
    }
    if oldModel == nil || oldModel?.emptyTitle != model.emptyTitle {
      template.emptyViewTitleVariants = model.emptyTitle.map { [$0] } ?? []
    }
    if oldModel == nil || oldModel?.emptyDetail != model.emptyDetail {
      template.emptyViewSubtitleVariants = model.emptyDetail.map { [$0] } ?? []
    }
    if oldModel?.loading != model.loading {
      template.showsSpinnerWhileEmpty = model.loading == true
    }
    if oldModel == nil || oldModel?.title != model.title || oldModel?.tabIcon != model.tabIcon {
      template.tabTitle = model.title
      template.tabImage = model.tabIcon.flatMap { UIImage(systemName: $0) }
    }
    if #available(iOS 26.4, *), oldModel?.header != model.header || state.headerActions != actions || state.retryHeader {
      state.retryHeader = false
      template.listHeader = model.header.map { makeHeader($0, actions: actions, templateId: model.id, list: template) }
    }
    state.sections = sections
    state.headerActions = actions
    state.model = model
  }

  private func render(_ model: CarPlayRow, previous: RenderedRow?, templateId: String) -> RenderedRow {
    let existing = previous?.item as? CPListItem
    let retryImage = existing != nil && model.imageUrl != nil && existing?.userInfo == nil
    if let previous, previous.model == model, !retryImage {
      // A cover can become available without a change to its URL. Keep successful tiles
      // and any batch already scheduled for this row.
      if let row = previous.item as? CPListImageRowItem, let state = row.userInfo as? ImageRowState, !state.failed.isEmpty {
        let pixels = model.chips == true ? chipImagePixels : imageRowImagePixels
        let failed = state.failed
        state.failed.removeAll()
        for (index, url) in failed { loadTile(url, index: index, into: row, state: state, pixels: pixels) }
      }
      return previous
    }
    let limit = model.chips == true ? maximumImageRowItems : min(4, maximumImageRowItems)
    if let tiles = model.images?.prefix(limit), !tiles.isEmpty {
      let existingRow = previous?.model.chips == model.chips ? (previous?.item as? CPListImageRowItem) : nil
      let row = model.chips == true
        ? renderChips(Array(tiles), into: existingRow, templateId: templateId)
        : renderRail(model.title, tiles: Array(tiles), into: existingRow, templateId: templateId)
      row.isEnabled = model.enabled != false
      return RenderedRow(model: model, item: row)
    }

    let row = existing ?? CPListItem(text: model.title, detailText: model.detail)
    if existing == nil {
      row.playingIndicatorLocation = .trailing
      row.handler = { [weak self] _, completion in
        guard let select = self?.select else { completion(); return }
        select(templateId, model.id, completion)
      }
    }
    if row.text != model.title { row.setText(model.title) }
    if row.detailText != model.detail { row.setDetailText(model.detail) }
    if row.isEnabled != (model.enabled != false) { row.isEnabled = model.enabled != false }
    if row.isPlaying != (model.playing == true) { row.isPlaying = model.playing == true }
    let accessory: CPListItemAccessoryType = model.disclosure == true ? .disclosureIndicator : .none
    if row.accessoryType != accessory { row.accessoryType = accessory }
    if existing == nil || retryImage || previous?.model.imageUrl != model.imageUrl || previous?.model.icon != model.icon {
      row.userInfo = model.imageUrl
      if let url = model.imageUrl {
        if let cached = artwork.cached(url, pixels: listImagePixels, scale: scale) {
          row.setImage(cached)
        } else {
          row.setImage(placeholder(pixels: listImagePixels, symbol: model.icon))
          artwork.load(url, pixels: listImagePixels, scale: scale) { [weak row] image in
            guard let row, row.userInfo as? URL == url else { return }
            guard let image else { row.userInfo = nil; return }
            row.setImage(image)
          }
        }
      } else {
        row.setImage(model.icon.flatMap { UIImage(systemName: $0) })
      }
    }
    return RenderedRow(model: model, item: row)
  }

  private func renderRail(_ title: String, tiles: [CarPlayTile], into existing: CPListImageRowItem?, templateId: String) -> CPListImageRowItem {
    let pixels = imageRowImagePixels
    let initialImages = tiles.map { tile -> UIImage in
      tile.imageUrl.flatMap { artwork.cached($0, pixels: pixels, scale: scale) }
        ?? placeholder(pixels: pixels, symbol: tile.icon)
    }
    let row: CPListImageRowItem
    let elements = zip(tiles, initialImages).map { tile, image in
      let element = CPListImageRowItemImageGridElement(
        image: image, imageShape: tile.round == true ? .circular : .roundedRectangle,
        title: tile.title, accessorySymbolName: nil
      )
      element.isEnabled = tile.enabled != false
      return element
    }
    if let existing {
      if existing.text != title { existing.text = title }
      existing.elements = elements
      row = existing
    } else {
      row = CPListImageRowItem(text: title, imageGridElements: elements, allowsMultipleLines: false)
    }

    loadUncached(tiles, into: row, pixels: pixels)
    row.listImageRowHandler = { [weak self] _, index, completion in
      guard tiles.indices.contains(index), tiles[index].enabled != false, let select = self?.select else { completion(); return }
      select(templateId, tiles[index].id, completion)
    }
    return row
  }

  /**
   Home's Jump back in, as the phone's pills: two to a line, each its cover (round for an artist) and
   title side by side, under no title.
   */
  private func renderChips(_ tiles: [CarPlayTile], into existing: CPListImageRowItem?, templateId: String) -> CPListImageRowItem {
    let pixels = chipImagePixels
    let elements = tiles.map { tile in
      let image = tile.imageUrl.flatMap { artwork.cached($0, pixels: pixels, scale: scale) }
        ?? placeholder(pixels: pixels, symbol: tile.imageUrl == nil ? tile.icon : nil)
      let element = CPListImageRowItemCondensedElement(
        image: image,
        imageShape: tile.round == true ? .circular : .roundedRectangle,
        title: tile.title, subtitle: nil, accessorySymbolName: nil
      )
      element.isEnabled = tile.enabled != false
      return element
    }
    let row: CPListImageRowItem
    if let existing {
      existing.elements = elements
      row = existing
    } else {
      row = CPListImageRowItem(text: nil, condensedElements: elements, allowsMultipleLines: true)
    }
    loadUncached(tiles, into: row, pixels: pixels)
    row.listImageRowHandler = { [weak self] _, index, completion in
      guard tiles.indices.contains(index), tiles[index].enabled != false, let select = self?.select else { completion(); return }
      select(templateId, tiles[index].id, completion)
    }
    return row
  }

  /** Loads uncached tile covers and coalesces arrivals so each rail emits minimal CarPlay XPC updates. */
  private func loadUncached(_ tiles: [CarPlayTile], into row: CPListImageRowItem, pixels: Int) {
    // A re-render replaces the whole batch, including a flush scheduled for the old elements.
    let state = ImageRowState()
    row.userInfo = state

    for (index, tile) in tiles.enumerated() {
      guard let url = tile.imageUrl, artwork.cached(url, pixels: pixels, scale: scale) == nil else { continue }
      loadTile(url, index: index, into: row, state: state, pixels: pixels)
    }
  }

  private func loadTile(_ url: URL, index: Int, into row: CPListImageRowItem, state: ImageRowState, pixels: Int) {
    artwork.load(url, pixels: pixels, scale: scale) { [weak row, weak state] image in
      guard let row, let state, (row.userInfo as? ImageRowState) === state else { return }
      guard let image else { state.failed[index] = url; return }
      state.pendingImages[index] = image
      guard !state.flushScheduled else { return }
      state.flushScheduled = true
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.025) { [weak row, weak state] in
        guard let row, let state, (row.userInfo as? ImageRowState) === state else { return }
        state.flushScheduled = false
        let updates = state.pendingImages
        state.pendingImages.removeAll(keepingCapacity: true)
        guard !updates.isEmpty else { return }
        let elements = row.elements
        for (index, image) in updates where elements.indices.contains(index) {
          elements[index].image = image
        }
        row.elements = elements
      }
    }
  }

  private func headerActions(for model: CarPlayList) -> [CarPlayRow] {
    guard #available(iOS 26.4, *), let header = model.header else { return [] }
    let rows = model.sections.flatMap(\.items)
    return Array(header.actionIds.compactMap { id in
      rows.first { $0.id == id && $0.icon.flatMap { UIImage(systemName: $0) } != nil }
    }.prefix(CPListTemplateDetailsHeader.maximumActionButtonCount))
  }

  @available(iOS 26.4, *)
  private func makeHeader(_ model: CarPlayHeader, actions: [CarPlayRow], templateId: String,
                          list: CPListTemplate) -> CPListTemplateDetailsHeader {
    let pixels = headerImagePixels
    let initial = model.imageUrl.flatMap { artwork.cached($0, pixels: pixels, scale: scale) }
      ?? placeholder(pixels: pixels, symbol: model.icon)
    let thumbnail = CPThumbnailImage(image: initial)
    let buttons = actions.compactMap { action -> CPButton? in
      guard let icon = action.icon, let image = CarPlayArtwork.buttonImage(icon, label: action.title) else { return nil }
      let button = CPButton(image: image) { [weak self] _ in self?.select?(templateId, action.id, nil) }
      button.isEnabled = action.enabled != false
      return button
    }
    let header = CPListTemplateDetailsHeader(thumbnail: thumbnail, title: model.title, subtitle: model.detail, actionButtons: buttons)
    header.wantsAdaptiveBackgroundStyle = true
    if let url = model.imageUrl, artwork.cached(url, pixels: pixels, scale: scale) == nil {
      artwork.load(url, pixels: pixels, scale: scale) { [weak list, weak header] image in
        guard let list, let header, list.listHeader === header else { return }
        guard let image else { (list.userInfo as? ListState)?.retryHeader = true; return }
        header.thumbnail = CPThumbnailImage(image: image)
        list.listHeader = header
      }
    }
    return header
  }

  private func pixels(for size: CGSize) -> Int {
    let points = max(size.width, size.height)
    return Int(min(max(points * scale, 32), 800))
  }

  private func placeholder(pixels: Int, symbol: String? = nil) -> UIImage {
    CarPlayArtwork.placeholder(size: CGFloat(pixels) / scale, scale: scale, dark: traits.userInterfaceStyle == .dark,
                               symbol: symbol ?? "music.note")
  }
}
