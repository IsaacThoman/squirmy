import SwiftUI

/// A resting title never runs an animation. When it overflows, the second
/// copy follows after 32 points and lands on the same pixel as the first.
struct JamMarquee: View {
  let text: String
  let font: Font
  var mini = false
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.scenePhase) private var scene
  @State private var length: CGFloat = 0
  @State private var offset: CGFloat = 0

  private struct Run: Hashable {
    let text: String
    let length: CGFloat
    let width: CGFloat
    let active: Bool
  }

  var body: some View {
    let line = Text(text).font(font).lineLimit(1)
    line.hidden()
      .frame(maxWidth: .infinity, alignment: .leading)
      .overlay {
        GeometryReader { geometry in
          let width = geometry.size.width
          let scrolls = length > width && !reduceMotion && scene == .active
          let fade = min(width * 0.4, mini ? 7 : 16)
          HStack(spacing: 32) {
            line.fixedSize()
              .background {
                GeometryReader { measure in
                  Color.clear
                    .onAppear { length = measure.size.width }
                    .onChange(of: measure.size.width) { length = measure.size.width }
                }
              }
            if scrolls { line.fixedSize() }
          }
          .offset(x: offset)
          .frame(width: width, alignment: .leading)
          .mask {
            if scrolls {
              LinearGradient(stops: [
                .init(color: .clear, location: 0), .init(color: .white, location: fade / (width + fade)),
                .init(color: .white, location: width / (width + fade)), .init(color: .clear, location: 1),
              ], startPoint: .leading, endPoint: .trailing)
              .padding(.leading, -fade)
            } else { Rectangle() }
          }
          .task(id: Run(text: text, length: length, width: width, active: scrolls)) {
            offset = 0
            guard scrolls, width > 0 else { return }
            let distance = length + 32
            while !Task.isCancelled {
              do {
                try await Task.sleep(for: .milliseconds(2_200))
                withAnimation(.easeInOut(duration: distance / 34)) { offset = -distance }
                try await Task.sleep(for: .seconds(distance / 34))
                offset = 0
              } catch { return }
            }
          }
        }
      }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(text)
  }
}

/// Only the cover in Now Playing and the changing lines in the mini-player
/// travel. Measure each page inside the clip so that resizing the tab accessory
/// never exposes a neighbouring title, even before the gesture's width updates.
struct JamSkipPages {
  let hasNext: Bool
  let next: TrackSummary?
  let offset: CGFloat
  let opacity: Double

  func sliding<Current: View, Neighbor: View>(_ current: Current, @ViewBuilder neighbor: () -> Neighbor) -> some View {
    let page = neighbor()
    return current
      .overlay {
        if hasNext {
          GeometryReader { area in
            page.frame(width: area.size.width, height: area.size.height, alignment: .leading)
              .offset(x: area.size.width)
              .allowsHitTesting(false)
              .accessibilityHidden(true)
          }
        }
      }
      .offset(x: offset)
      .opacity(opacity)
      .clipped()
  }
}

/// A release slides to the real queue entry, then asks the host to play it.
/// If another participant beats us to it, discard the gesture before dispatch.
struct JamSkipSurface<Content: View>: View {
  let live: JamSnapshot
  var visible = true
  var leading: CGFloat = 0
  var imageSize = 160
  var open: (() -> Void)?
  @ViewBuilder let content: (JamSkipPages) -> Content

  @EnvironmentObject private var client: JamClient
  @EnvironmentObject private var tracks: JamTrackStore
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @GestureState private var touching = false
  @State private var drag: JamSkipDrag?
  @State private var pending: Slide?
  @State private var width: CGFloat = 0
  @State private var offset: CGFloat = 0
  @State private var fade = 1.0

  private struct Slide: Equatable {
    let target: JamSkipEntries.Target
    let duration: TimeInterval
    let crossFade: Bool
  }

  var body: some View {
    let entries = JamSkipEntries(live)
    let target = entries.target
    let active = visible && client.connected
    let requests = active ? [entries.next, open == nil ? entries.ahead : nil].compactMap { $0 } : []
    let warm = active ? tracks.summary(open == nil ? entries.ahead : entries.next)?.album?.artwork : nil
    let valid = (drag?.target ?? pending?.target ?? target) == target
    let pages = JamSkipPages(hasNext: visible && entries.next != nil, next: tracks.summary(entries.next),
                             offset: valid ? offset : 0, opacity: valid ? fade : 1)
    let surface = content(pages).contentShape(Rectangle())
    let pan = gesture(target)
    Group {
      if let open {
        surface
          .gesture(pan.exclusively(before: TapGesture().onEnded { open() }))
          .accessibilityElement(children: .ignore)
          .accessibilityAddTraits(.isButton)
          .accessibilityAction(.default, open)
          .accessibilityActions {
            if active && target.current != nil {
              if target.canAdvance { Button("Next track") { client.send(.next) } }
              Button("Previous track") { client.send(.previous(restart: false)) }
            }
          }
      } else {
        surface.simultaneousGesture(pan)
      }
    }
    .onGeometryChange(for: CGFloat.self) { max(0, $0.size.width - leading) } action: { width = $0 }
    .task(id: requests.map { client.summaryRequest($0) }) {
      for entry in requests { client.request(entry) }
    }
    .task(id: warm.map { JamArtworkLoader.key(origin: client.artworkAPI.invitation.origin, artworkId: $0.id, size: imageSize) }) {
      guard let warm else { return }
      _ = await JamArtworkLoader.shared.image(artworkId: warm.id, size: imageSize, api: client.artworkAPI)
    }
    .onChange(of: touching) { if !touching && drag != nil { restore() } }
    .onChange(of: active) { if !active { restore(animated: false) } }
    .onChange(of: target) { if pending != nil { restore(animated: false) } }
    .task(id: pending) {
      guard let pending else { return }
      do {
        try await Task.sleep(for: .seconds(pending.duration))
        guard client.connected, let latest = client.live, JamSkipEntries(latest).target == pending.target else {
          restore(animated: false)
          return
        }
        client.send(.next)
        if pending.crossFade {
          offset = -width
          withAnimation(.easeOut(duration: 0.16)) { fade = 1 }
        }
        // Rejected or unconfirmed commands must never strand us on a preview.
        try await Task.sleep(for: .milliseconds(600))
        restore()
      } catch { /* Session changed or the player closed. */ }
    }
  }

  private func gesture(_ target: JamSkipEntries.Target) -> some Gesture {
    DragGesture(minimumDistance: 8, coordinateSpace: .global)
      .updating($touching) { _, active, _ in active = true }
      .onChanged { move in
        guard visible, pending == nil else { return }
        var gesture = drag ?? JamSkipDrag(target: target, mini: open != nil)
        gesture.move(move.translation)
        drag = gesture
        if !reduceMotion && client.connected { offset = gesture.offset(move.translation.width, width: width) }
      }
      .onEnded { move in
        guard let gesture = drag else { return }
        drag = nil
        guard let action = gesture.release(move.translation, velocity: move.velocity) else { return restore() }
        if action == .open { open?(); return }
        guard client.connected, gesture.target == target, let latest = client.live,
              JamSkipEntries(latest).target == target else { return restore(animated: false) }
        UISelectionFeedbackGenerator().selectionChanged()
        guard action == .next, target.next != nil else {
          // No prior history or next-cycle order is exposed to guests.
          client.send(action == .previous ? .previous(restart: false) : .next)
          return restore()
        }
        let duration = reduceMotion ? 0.09 : JamSkipDrag.duration(remaining: width + offset, velocity: move.velocity.width)
        pending = Slide(target: target, duration: duration, crossFade: reduceMotion)
        if reduceMotion {
          withAnimation(.easeOut(duration: duration)) { fade = 0 }
        } else {
          withAnimation(.timingCurve(0.215, 0.61, 0.355, 1, duration: duration)) { offset = -width }
        }
      }
  }

  private func restore(animated: Bool = true) {
    drag = nil
    pending = nil
    withAnimation(animated && !reduceMotion ? .interpolatingSpring(stiffness: 320, damping: 30) : nil) {
      offset = 0
      fade = 1
    }
  }
}
