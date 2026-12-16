import ExpoModulesCore
import SwiftUI

final class EqualizerPlotProps: ExpoSwiftUI.ViewProps {
  @Field var bands: [Double] = []
  @Field var color: Color = .accentColor
  @Field var compact: Bool = false
}

/// Preview of the ten band settings, before the preamp. The compact version is a profile thumbnail.
struct EqualizerPlot: ExpoSwiftUI.View {
  @ObservedObject var props: EqualizerPlotProps

  init(props: EqualizerPlotProps) {
    self.props = props
  }

  var body: some View {
    let compact = props.compact
    let color = props.color
    let bands = props.bands
    Canvas { context, size in
      guard bands.count == 10 else { return }
      let inset: CGFloat = compact ? 1 : 4
      let step = (size.width - inset * 2) / 9
      let mid = size.height / 2
      let points = bands.enumerated().map { index, gain in
        CGPoint(x: inset + CGFloat(index) * step, y: mid - CGFloat(gain) / 12 * (mid - inset))
      }
      var grid = Path()
      if !compact {
        for point in points {
          grid.move(to: CGPoint(x: point.x, y: 0))
          grid.addLine(to: CGPoint(x: point.x, y: size.height))
        }
        context.stroke(grid, with: .color(.secondary.opacity(0.16)), lineWidth: 0.7)
      }
      var baseline = Path()
      baseline.move(to: CGPoint(x: 0, y: mid))
      baseline.addLine(to: CGPoint(x: size.width, y: mid))
      context.stroke(baseline, with: .color(.secondary.opacity(0.42)), style: StrokeStyle(lineWidth: 1, dash: [3, 3]))
      var line = Path()
      line.move(to: points[0])
      for (a, b) in zip(points, points.dropFirst()) {
        line.addCurve(to: b, control1: CGPoint(x: a.x + step / 2, y: a.y), control2: CGPoint(x: b.x - step / 2, y: b.y))
      }
      var area = line
      area.addLine(to: CGPoint(x: size.width - inset, y: size.height))
      area.addLine(to: CGPoint(x: inset, y: size.height))
      area.closeSubpath()
      context.fill(area, with: .linearGradient(Gradient(colors: [color.opacity(0.4), color.opacity(0.02)]),
        startPoint: .zero, endPoint: CGPoint(x: 0, y: size.height)))
      context.stroke(line, with: .color(color), style: StrokeStyle(lineWidth: compact ? 1.8 : 2.5, lineCap: .round))
      if !compact {
        for point in points {
          context.fill(Path(ellipseIn: CGRect(x: point.x - 3.5, y: point.y - 3.5, width: 7, height: 7)), with: .color(color))
        }
      }
    }
    .frame(width: compact ? 54 : nil, height: compact ? 30 : 86)
    .accessibilityHidden(true)
  }
}
