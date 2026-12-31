import ExpoModulesCore
import SwiftUI
import UIKit

final class TVTabPageProps: ExpoSwiftUI.ViewProps {
  @Field var hideSidebar: Bool = false
  @Field var interceptExit: Bool = false
  var onExit = EventDispatcher()
}

/** The React Native pages already account for overscan. Request a hidden tab bar on pushed pages and idle artwork. */
struct TVTabPage: ExpoSwiftUI.View {
  @ObservedObject var props: TVTabPageProps

  init(props: TVTabPageProps) {
    self.props = props
  }

  var body: some View {
    Children()
      .ignoresSafeArea()
      .onExitCommand(perform: props.interceptExit ? { props.onExit() } : nil)
      .toolbar(props.hideSidebar ? .hidden : .automatic, for: .tabBar)
  }
}

/** One event across a content boundary, including moves from UIKit controls that don't emit React focus events. */
final class TVTabFocusView: ExpoView {
  let onFocusWithinChange = EventDispatcher()

  override func didUpdateFocus(in context: UIFocusUpdateContext, with coordinator: UIFocusAnimationCoordinator) {
    super.didUpdateFocus(in: context, with: coordinator)
    let wasInside = context.previouslyFocusedView?.isDescendant(of: self) == true
    guard let next = context.nextFocusedView else { return }
    let inside = next.isDescendant(of: self)
    if wasInside != inside { onFocusWithinChange(["inside": inside]) }
  }
}

struct TVCategory: Record, Identifiable {
  @Field var id: String = ""
  @Field var title: String = ""
  @Field var icon: String = ""
}

final class TVLibraryListProps: ExpoSwiftUI.ViewProps {
  @Field var categories: [TVCategory] = []
  @Field var genres: [TVCategory] = []
  @Field var selected: String = ""
  @Field var suspended: Bool = false
  var onSelect = EventDispatcher()
}

/** The Library's persistent column, separate from the system's transient tab sidebar. */
struct TVLibraryList: ExpoSwiftUI.View {
  @ObservedObject var props: TVLibraryListProps
  @FocusState private var focused: String?

  init(props: TVLibraryListProps) {
    self.props = props
  }

  var body: some View {
    List {
      ForEach(props.categories) { row($0, genre: false) }
      if !props.genres.isEmpty {
        Section("Genres") {
          ForEach(props.genres) { row($0, genre: true) }
        }
      }
    }
    .listStyle(.plain)
    .scrollClipDisabled()
    .padding(.trailing, 25)
    .padding(.top, 12)
    .task(id: focused) {
      guard let focused, !props.suspended, focused != props.selected else { return }
      // A click selects immediately. Moving past a category shouldn't load its albums.
      try? await Task.sleep(for: .milliseconds(220))
      guard !Task.isCancelled, !props.suspended, focused != props.selected else { return }
      props.onSelect(["id": focused])
    }
  }

  private func row(_ item: TVCategory, genre: Bool) -> some View {
    Button {
      props.onSelect(["id": item.id])
    } label: {
      HStack(spacing: 16) {
        if !genre { Image(systemName: item.icon).frame(width: 34) }
        Text(item.title).lineLimit(1)
        Spacer(minLength: 0)
        if item.id == props.selected && focused != item.id { Image(systemName: "checkmark") }
      }
      .font(.system(size: 28, weight: .medium))
    }
    .focused($focused, equals: item.id)
    .accessibilityAddTraits(item.id == props.selected ? .isSelected : [])
  }
}
