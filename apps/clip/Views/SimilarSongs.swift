import SwiftUI

/// Album Similar Songs uses the same short native song lists as the artist
/// page. Only the outer rail scrolls, and every row plays from the full mix.
struct JamSimilarSongs: View {
  let mix: MixDetail
  let albumID: String
  let width: CGFloat
  let seeAll: () -> Void
  @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
  private var source = JamListSource()
  private var ink = CatalogInk()

  init(mix: MixDetail, albumID: String, width: CGFloat, seeAll: @escaping () -> Void) {
    self.mix = mix
    self.albumID = albumID
    self.width = width
    self.seeAll = seeAll
  }

  var body: some View {
    let layout = JamSimilarLayout(tracks: mix.tracks, albumID: albumID, width: width)
    if !layout.columns.isEmpty {
      let selection = JamSelection(tracks: mix.tracks, context: JamSimilarSeed.album(albumID).context)
      VStack(spacing: 13) {
        header.padding(.horizontal, 22)
        ScrollView(.horizontal) {
          HStack(alignment: .top, spacing: JamSimilarLayout.gap) {
            ForEach(layout.columns.indices, id: \.self) { index in
              column(selection, indices: layout.columns[index], width: layout.columnWidth)
            }
          }
          .padding(.horizontal, JamSimilarLayout.inset)
        }
        .scrollIndicators(.hidden)
        .scrollTargetBehavior(Columns(layout: layout))
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .fixedSize(horizontal: false, vertical: true)
      }
      .padding(.top, 28)
    }
  }

  // Unlike the cover rails above, this title shares a row with the phone's
  // 44-point BrowseButton. At large text sizes the button wraps underneath.
  private var header: some View {
    let title = Text("Similar Songs")
      .font(.title2.bold())
      .foregroundStyle(ink.text)
      .accessibilityAddTraits(.isHeader)
    let button = BrowseButton(label: "See all similar songs", icon: "chevron.right", title: "See All",
                              textColor: ink.text, accentColor: ink.muted, action: seeAll)
    return ViewThatFits(in: .horizontal) {
      HStack(spacing: 0) { title.lineLimit(1).fixedSize(); Spacer(minLength: 10); button.fixedSize() }
      VStack(alignment: .leading, spacing: 2) { title.lineLimit(2); button }.frame(maxWidth: .infinity, alignment: .leading)
    }
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
  }

  private struct Columns: ScrollTargetBehavior {
    let layout: JamSimilarLayout

    func properties(context: PropertiesContext) -> Properties {
      var properties = Properties()
      properties.limitsScrolls = true
      return properties
    }

    func updateTarget(_ target: inout ScrollTarget, context: TargetContext) {
      target.rect.origin.x = layout.snap(target.rect.minX, velocity: context.velocity.dx,
                                         maximum: context.contentSize.width - context.containerSize.width)
    }
  }

  private func column(_ selection: JamSelection, indices: [Int], width: CGFloat) -> some View {
    var list = JamListContent()
    list.bottomPadding = 0
    list.addSongs(selection, source: source, indices: indices, inset: 0, insetTrailing: 0, separatorTrailing: 16)
    // A sideways drag pages the rail instead of opening swipe actions,
    // while VoiceOver keeps those actions available on its rotor.
    if !voiceOver {
      list.swipes = [:]
      list.fullSwipe = []
    }
    let category = UIContentSizeCategory(source.type)
    let scale = source.displayScale
    let height = list.visibleItems([:]).values.reduce(CGFloat.zero) {
      $0 + SongRowLayout($1.song, width: width, category: category, scale: scale).height
    }
    return JamNativeList(content: list, fitsContent: true)
      .frame(width: width, height: ListMetrics.ceilToPixel(height, scale: scale))
  }
}
