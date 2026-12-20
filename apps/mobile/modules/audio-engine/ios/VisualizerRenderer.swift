import Metal
import Foundation

/// Compile once per process. Creating a pipeline can take several frames on first use.
final class VisualizerPipeline {
  static let shared = VisualizerPipeline()
  let device: MTLDevice
  let state: MTLRenderPipelineState
  let sampler: MTLSamplerState

  private init?() {
    guard let device = MTLCreateSystemDefaultDevice() else { return nil }
    self.device = device
    let samplerDescriptor = MTLSamplerDescriptor()
    samplerDescriptor.minFilter = .linear
    samplerDescriptor.magFilter = .linear
    guard let sampler = device.makeSamplerState(descriptor: samplerDescriptor) else { return nil }
    self.sampler = sampler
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
  private let texture = VisualizerTexture()
  private let audio: [MTLTexture]
  private var cover: MTLTexture?
  private var read: MTLTexture?
  private var write: MTLTexture?
  private var previousMode: Float?
  private var previousRemote: Float?
  private var current = 0
  private let available = DispatchSemaphore(value: 3)

  init?(_ pipeline: VisualizerPipeline) {
    self.pipeline = pipeline
    guard let queue = pipeline.device.makeCommandQueue() else { return nil }
    self.queue = queue
    // An upload must never overwrite a texture still in use by the GPU.
    audio = (0..<3).compactMap { _ in
      pipeline.device.makeTexture(descriptor: .texture2DDescriptor(pixelFormat: .rgba8Unorm, width: 256, height: 258, mipmapped: false))
    }
    guard audio.count == 3 else { return nil }
    setCover(nil)
  }

  func setCover(_ rgba: [UInt8]?) {
    let pixels = rgba ?? [0, 0, 0, 255]
    let size = pixels.count == 4096 ? 32 : 1
    cover = pipeline.device.makeTexture(descriptor: .texture2DDescriptor(pixelFormat: .rgba8Unorm, width: size, height: size, mipmapped: false))
    cover?.replace(region: MTLRegionMake2D(0, 0, size, size), mipmapLevel: 0, withBytes: pixels, bytesPerRow: size * 4)
  }

  func draw(to output: MTLTexture, drawable: MTLDrawable?, input: VisualizerFrame, uniforms: [Float]) -> MTLCommandBuffer? {
    let width = output.width, height = output.height
    if read?.width != width || read?.height != height {
      let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .bgra8Unorm, width: width, height: height, mipmapped: false)
      descriptor.usage = [.shaderRead, .renderTarget]
      descriptor.storageMode = .private
      read = pipeline.device.makeTexture(descriptor: descriptor)
      write = pipeline.device.makeTexture(descriptor: descriptor)
      previousMode = nil
    }
    guard let read, let write, let cover, let command = queue.makeCommandBuffer(),
          available.wait(timeout: .now()) == .success else { return nil }
    let data = audio[current]
    let pass = MTLRenderPassDescriptor()
    pass.colorAttachments[0].texture = write
    pass.colorAttachments[0].loadAction = .dontCare
    pass.colorAttachments[0].storeAction = .store
    guard let encoder = command.makeRenderCommandEncoder(descriptor: pass) else { available.signal(); return nil }

    var u = uniforms
    u[0] = Float(width)
    u[1] = Float(height)
    u[6] = previousMode == u[4] && previousRemote == u[11] ? 1 : 0
    u[7] = cover.width > 1 ? 1 : 0
    // Remote Scope uses balance and frequency, so no rasterized XY texture is needed.
    let mode = u[11] > 0 && u[4] == 2 ? 0 : Int(u[4])
    let rows = mode == 2 ? 258 : mode == 3 ? 66 : 2
    texture.update(input, seconds: u[3], mode: mode)
    data.replace(region: MTLRegionMake2D(0, 0, 256, rows), mipmapLevel: 0, withBytes: texture.pixels, bytesPerRow: 1024)

    encoder.setRenderPipelineState(pipeline.state)
    encoder.setFragmentBytes(u, length: u.count * MemoryLayout<Float>.stride, index: 0)
    for (index, image) in [data, read, cover].enumerated() {
      encoder.setFragmentTexture(image, index: index)
      encoder.setFragmentSamplerState(pipeline.sampler, index: index)
    }
    encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
    encoder.endEncoding()
    guard let copy = command.makeBlitCommandEncoder() else { available.signal(); return nil }
    copy.copy(from: write, to: output)
    copy.endEncoding()
    command.addCompletedHandler { [available] _ in available.signal() }
    if let drawable { command.present(drawable) }
    command.commit()
    current = (current + 1) % audio.count
    previousMode = u[4]
    previousRemote = u[11]
    swap(&self.read, &self.write)
    return command
  }
}
