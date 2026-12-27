import SwiftUI

/// Album Similar Songs uses the same short native song lists as the artist
/// page. Only the outer rail scrolls, and every row plays from the full mix.
struct JamSimilarSongs: View {
  let mix: MixDetail
  let albumID: String
  let width: CGFloat
  private var source = JamListSource()

  init(mix: MixDetail, albumID: String, width: CGFloat) {
    self.mix = mix
    self.albumID = albumID
    self.width = width
  }

  var body: some View {
    let layout = JamSimilarLayout(tracks: mix.tracks, albumID: albumID, width: width)
    if !layout.columns.isEmpty {
      let selection = JamSelection(tracks: mix.tracks, context: JamSimilarSeed.album(albumID).context)
      ScrollView(.horizontal) {
        HStack(alignment: .top, spacing: JamSimilarLayout.gap) {
          ForEach(layout.columns.indices, id: \.self) { index in
            column(selection, indices: layout.columns[index], width: layout.columnWidth)
          }
        }
        .scrollTargetLayout()
      }
      .contentMargins(.horizontal, JamSimilarLayout.inset, for: .scrollContent)
      .scrollIndicators(.hidden)
      .scrollTargetBehavior(.viewAligned(limitBehavior: .alwaysByOne, anchor: .leading))
      .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.top, 12)
    }
  }

  private func column(_ selection: JamSelection, indices: [Int], width: CGFloat) -> some View {
    var list = JamListContent()
    list.bottomPadding = 0
    list.addSongs(selection, source: source, indices: indices, inset: 0, insetTrailing: 0, separatorTrailing: 16,
                  onSelect: { _ in UISelectionFeedbackGenerator().selectionChanged() })
    // A sideways drag always pages the rail. The long-press menu retains
    // Play Next and Add to Queue.
    list.swipes = [:]
    list.fullSwipe = []
    let category = UIContentSizeCategory(source.type)
    let scale = source.displayScale
    let height = list.visibleItems([:]).values.reduce(CGFloat.zero) {
      $0 + SongRowLayout($1.song, width: width, category: category, scale: scale).height
    }
    return JamNativeList(content: list, fitsContent: true)
      .frame(width: width, height: ListMetrics.ceilToPixel(height, scale: scale))
  }
}
