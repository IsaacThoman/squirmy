import Metal
import QuartzCore
import Foundation

/// Compile once per process. Creating a pipeline can take several frames on first use.
final class VisualizerPipeline {
  static let shared = VisualizerPipeline()
  let device: MTLDevice
  let state: MTLRenderPipelineState

  private init?() {
    guard let device = MTLCreateSystemDefaultDevice() else { return nil }
    self.device = device
    let vertex = """

    vertex float4 fullscreen(uint index [[vertex_id]]) {
      return float4(index == 1 ? 3.0 : -1.0, index == 2 ? 3.0 : -1.0, 0.0, 1.0);
    }
    """
    do {
      let library = try device.makeLibrary(source: VisualizerShader.source + vertex, options: nil)
      let descriptor = MTLRenderPipelineDescriptor()
      descriptor.vertexFunction = library.makeFunction(name: "fullscreen")
      descriptor.fragmentFunction = library.makeFunction(name: "main0")
      descriptor.colorAttachments[0].pixelFormat = .bgra8Unorm
      state = try device.makeRenderPipelineState(descriptor: descriptor)
    } catch {
      NSLog("Visualizer shader unavailable: %@", String(describing: error))
      return nil
    }
  }
}

final class VisualizerRenderer {
  private let pipeline: VisualizerPipeline
  private let queue: MTLCommandQueue
  private let available = DispatchSemaphore(value: 3)
  private var previous: [Float]?

  init?(_ pipeline: VisualizerPipeline) {
    self.pipeline = pipeline
    guard let queue = pipeline.device.makeCommandQueue() else { return nil }
    self.queue = queue
  }

  func draw(drawable: CAMetalDrawable, uniforms u: inout [Float]) {
    guard let command = queue.makeCommandBuffer(),
          available.wait(timeout: .now()) == .success else { return }
    let pass = MTLRenderPassDescriptor()
    pass.colorAttachments[0].texture = drawable.texture
    pass.colorAttachments[0].loadAction = .dontCare
    pass.colorAttachments[0].storeAction = .store
    guard let encoder = command.makeRenderCommandEncoder(descriptor: pass) else { available.signal(); return }

    u[0] = Float(drawable.texture.width)
    u[1] = Float(drawable.texture.height)
    smoothVisualizerAudio(&u, previous: previous)
    encoder.setRenderPipelineState(pipeline.state)
    encoder.setFragmentBytes(u, length: u.count * MemoryLayout<Float>.stride, index: 0)
    encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
    encoder.endEncoding()
    command.addCompletedHandler { [available] _ in available.signal() }
    command.present(drawable)
    command.commit()
    previous = u
  }
}
