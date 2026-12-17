import ExpoModulesCore
import Foundation
import SwiftUI

final class EqualizerPlotProps: ExpoSwiftUI.ViewProps {
  @Field var bands: [Double] = []
  @Field var points: [Double] = []
  @Field var rangeDb: Double = 12
  @Field var color: Color = .accentColor
  @Field var compact: Bool = false
}

/// Preview of either ten graphic band settings or a sampled parametric frequency response,
/// before the preamp. The compact version is a profile thumbnail.
struct EqualizerPlot: ExpoSwiftUI.View {
  @ObservedObject var props: EqualizerPlotProps

  init(props: EqualizerPlotProps) {
    self.props = props
  }

  var body: some View {
    let compact = props.compact
    let color = props.color
    let bands = props.bands
    let samples = props.points
    let rangeDb = props.rangeDb
    Canvas { context, size in
      let inset: CGFloat = compact ? 1 : 4
      let mid = size.height / 2
      if samples.count >= 2 {
        let width = size.width - inset * 2
        let maxAbs = samples.reduce(0.0) { best, value in
          value.isFinite ? max(best, abs(value)) : best
        }
        let scale = CGFloat(max(12.0, rangeDb.isFinite ? rangeDb : 12.0, maxAbs))
        let coords = samples.enumerated().map { index, gain in
          let t = CGFloat(index) / CGFloat(samples.count - 1)
          let finite = gain.isFinite ? gain : 0
          return CGPoint(x: inset + t * width, y: mid - CGFloat(finite) / scale * (mid - inset))
        }
        if !compact {
          var grid = Path()
          // Log-spaced 20 Hz .. 20 kHz spans 3 decades; draw vertical markers at 100 Hz, 1 kHz and 10 kHz.
          for hz in [100.0, 1_000.0, 10_000.0] {
            let x = inset + CGFloat(log10(hz / 20.0) / 3.0) * width
            grid.move(to: CGPoint(x: x, y: 0))
            grid.addLine(to: CGPoint(x: x, y: size.height))
          }
          context.stroke(grid, with: .color(.secondary.opacity(0.16)), lineWidth: 0.7)
        }
        var baseline = Path()
        baseline.move(to: CGPoint(x: 0, y: mid))
        baseline.addLine(to: CGPoint(x: size.width, y: mid))
        context.stroke(baseline, with: .color(.secondary.opacity(0.42)), style: StrokeStyle(lineWidth: 1, dash: [3, 3]))
        var line = Path()
        line.move(to: coords[0])
        if coords.count == 2 {
          line.addLine(to: coords[1])
        } else {
          for index in 1..<(coords.count - 1) {
            let next = coords[index + 1]
            let midPoint = CGPoint(x: (coords[index].x + next.x) / 2, y: (coords[index].y + next.y) / 2)
            line.addQuadCurve(to: midPoint, control: coords[index])
          }
          line.addLine(to: coords[coords.count - 1])
        }
        var area = line
        area.addLine(to: CGPoint(x: coords[coords.count - 1].x, y: size.height))
        area.addLine(to: CGPoint(x: coords[0].x, y: size.height))
        area.closeSubpath()
        context.fill(area, with: .linearGradient(Gradient(colors: [color.opacity(0.4), color.opacity(0.02)]),
          startPoint: .zero, endPoint: CGPoint(x: 0, y: size.height)))
        context.stroke(line, with: .color(color), style: StrokeStyle(lineWidth: compact ? 1.8 : 2.5, lineCap: .round, lineJoin: .round))
        return
      }
      guard bands.count == 10 else { return }
      let step = (size.width - inset * 2) / 9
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
