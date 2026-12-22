import CoreGraphics
import Foundation
import JavaScriptCore
import OpenGLES.ES3
import UIKit

/// Pure Swift WebGL 2 -> OpenGL ES 3.0 bridge for Butterchurn running inside `JavaScriptCore`.
/// All GL calls execute on the caller's serial render queue while the backing `EAGLContext` is current.
final class MilkdropGLBridge {
  /// Backing FBO created against `CAEAGLLayer`. Bound whenever JS passes `null`/`0` to `bindFramebuffer`.
  var defaultFramebuffer: GLuint = 0

  private var unpackFlipY = false
  private var nextImageId: Int32 = 1
  private var decodedImages: [Int32: DecodedImage] = [:]
  private var flipScratch: [UInt8] = []
  private var floatScratch: [GLfloat] = []
  private var loggedErrors = 0

  private var textures = Set<GLuint>()
  private var framebuffers = Set<GLuint>()
  private var buffers = Set<GLuint>()
  private var samplers = Set<GLuint>()
  private var programs = Set<GLuint>()
  private var shaders = Set<GLuint>()

  private struct DecodedImage {
    let width: Int
    let height: Int
    let pixels: [UInt8]
  }

  /// Installs the `Image` data-URL shim, `console` shim, and returns a WebGL 2 context object
  /// bound to this bridge. Does not retain `context` to avoid retain cycles.
  func install(in context: JSContext) -> JSValue {
    installConsole(in: context)
    installImageShim(in: context)
    return makeGLObject(in: context)
  }

  /// Releases all tracked GL objects created through this bridge. Call with `EAGLContext` current.
  func disposeGLResources() {
    if !textures.isEmpty {
      var ids = Array(textures)
      glDeleteTextures(GLsizei(ids.count), &ids)
      textures.removeAll()
    }
    if !framebuffers.isEmpty {
      var ids = Array(framebuffers)
      glDeleteFramebuffers(GLsizei(ids.count), &ids)
      framebuffers.removeAll()
    }
    if !buffers.isEmpty {
      var ids = Array(buffers)
      glDeleteBuffers(GLsizei(ids.count), &ids)
      buffers.removeAll()
    }
    if !samplers.isEmpty {
      var ids = Array(samplers)
      glDeleteSamplers(GLsizei(ids.count), &ids)
      samplers.removeAll()
    }
    for id in programs { glDeleteProgram(id) }
    programs.removeAll()
    for id in shaders { glDeleteShader(id) }
    shaders.removeAll()
    decodedImages.removeAll()
    flipScratch.removeAll()
    floatScratch.removeAll()
    unpackFlipY = false
  }

  // MARK: - Helpers

  private func glId(_ value: JSValue?) -> GLuint {
    guard let value, !value.isNull, !value.isUndefined else { return 0 }
    if value.isNumber { return GLuint(max(0, value.toInt32())) }
    if let id = value.forProperty("__id"), id.isNumber {
      return GLuint(max(0, id.toInt32()))
    }
    return 0
  }

  private func uniformLoc(_ value: JSValue?) -> GLint? {
    guard let value, !value.isNull, !value.isUndefined else { return nil }
    if value.isNumber {
      let loc = value.toInt32()
      return loc >= 0 ? GLint(loc) : nil
    }
    if let locVal = value.forProperty("__loc"), locVal.isNumber {
      let loc = locVal.toInt32()
      return loc >= 0 ? GLint(loc) : nil
    }
    return nil
  }

  private func wrapId(_ id: GLuint, in context: JSContext?) -> JSValue? {
    guard let context else { return nil }
    guard id != 0 else { return JSValue(nullIn: context) }
    let obj = JSValue(newObjectIn: context)
    obj?.setObject(NSNumber(value: id), forKeyedSubscript: "__id" as NSString)
    return obj
  }

  private func wrapLocation(_ loc: GLint, in context: JSContext?) -> JSValue? {
    guard let context else { return nil }
    guard loc >= 0 else { return JSValue(nullIn: context) }
    let obj = JSValue(newObjectIn: context)
    obj?.setObject(NSNumber(value: loc), forKeyedSubscript: "__loc" as NSString)
    return obj
  }

  /// Extracts a raw byte slice (accounting for `byteOffset`!) from any JSC TypedArray or ArrayBuffer.
  private func extractBytes(_ value: JSValue?, in context: JSContext?) -> (UnsafeMutableRawPointer, Int)? {
    guard let value, !value.isNull, !value.isUndefined, let ctxRef = context?.jsGlobalContextRef else { return nil }
    let type = JSValueGetTypedArrayType(ctxRef, value.jsValueRef, nil)
    if type == kJSTypedArrayTypeNone {
      return nil
    }
    if type == kJSTypedArrayTypeArrayBuffer {
      guard let ptr = JSObjectGetArrayBufferBytesPtr(ctxRef, value.jsValueRef, nil) else { return nil }
      let len = JSObjectGetArrayBufferByteLength(ctxRef, value.jsValueRef, nil)
      return (ptr, len)
    }
    guard let base = JSObjectGetTypedArrayBytesPtr(ctxRef, value.jsValueRef, nil) else { return nil }
    let offset = JSObjectGetTypedArrayByteOffset(ctxRef, value.jsValueRef, nil)
    let len = JSObjectGetTypedArrayByteLength(ctxRef, value.jsValueRef, nil)
    return (base.advanced(by: offset), len)
  }

  /// Extracts a Float32 buffer from either a `Float32Array` (zero-copy) or a plain JS number array.
  private func withFloatValues(_ value: JSValue?, in context: JSContext?, body: (UnsafePointer<GLfloat>, Int) -> Void) {
    guard let value, !value.isNull, !value.isUndefined else { return }
    if let ctxRef = context?.jsGlobalContextRef {
      let type = JSValueGetTypedArrayType(ctxRef, value.jsValueRef, nil)
      if type == kJSTypedArrayTypeFloat32Array,
         let base = JSObjectGetTypedArrayBytesPtr(ctxRef, value.jsValueRef, nil) {
        let offset = JSObjectGetTypedArrayByteOffset(ctxRef, value.jsValueRef, nil)
        let count = JSObjectGetTypedArrayLength(ctxRef, value.jsValueRef, nil)
        let typed = base.advanced(by: offset).assumingMemoryBound(to: GLfloat.self)
        body(typed, count)
        return
      }
    }
    if let lenVal = value.forProperty("length"), lenVal.isNumber {
      let count = max(0, Int(lenVal.toInt32()))
      if count == 0 { return }
      if floatScratch.count < count { floatScratch = [GLfloat](repeating: 0, count: count) }
      for i in 0..<count {
        floatScratch[i] = GLfloat(value.atIndex(i)?.toDouble() ?? 0)
      }
      floatScratch.withUnsafeBufferPointer { buf in
        if let base = buf.baseAddress { body(base, count) }
      }
    }
  }

  private func hasExtension(_ glName: String) -> Bool {
    var count: GLint = 0
    glGetIntegerv(GLenum(GL_NUM_EXTENSIONS), &count)
    for i in 0..<max(0, Int(count)) {
      if let raw = glGetStringi(GLenum(GL_EXTENSIONS), GLuint(i)) {
        if String(cString: raw) == glName { return true }
      }
    }
    return false
  }

  private func logOnce(_ message: String) {
    guard loggedErrors < 20 else { return }
    loggedErrors += 1
    NSLog("[MilkDrop] %@", message)
  }

  // MARK: - Console & Image Shims

  private func installConsole(in context: JSContext) {
    if let existing = context.globalObject?.forProperty("console"), !existing.isUndefined { return }
    let consoleObj = JSValue(newObjectIn: context)
    let logFn: @convention(block) (String) -> Void = { message in
      NSLog("[MilkDrop JS] %@", message)
    }
    let warnFn: @convention(block) (String) -> Void = { message in
      NSLog("[MilkDrop JS warn] %@", message)
    }
    let errFn: @convention(block) (String) -> Void = { message in
      NSLog("[MilkDrop JS error] %@", message)
    }
    consoleObj?.setObject(unsafeBitCast(logFn, to: AnyObject.self), forKeyedSubscript: "log" as NSString)
    consoleObj?.setObject(unsafeBitCast(warnFn, to: AnyObject.self), forKeyedSubscript: "warn" as NSString)
    consoleObj?.setObject(unsafeBitCast(errFn, to: AnyObject.self), forKeyedSubscript: "error" as NSString)
    context.globalObject?.setObject(consoleObj, forKeyedSubscript: "console" as NSString)
  }

  private func installImageShim(in context: JSContext) {
    let decodeBlock: @convention(block) (String) -> JSValue? = { [weak self] src in
      guard let self, let ctx = JSContext.current() else { return nil }
      guard let decoded = self.decodeDataURL(src) else { return JSValue(nullIn: ctx) }
      let id = self.nextImageId
      self.nextImageId += 1
      self.decodedImages[id] = decoded
      let result = JSValue(newObjectIn: ctx)
      result?.setObject(NSNumber(value: id), forKeyedSubscript: "__imageId" as NSString)
      result?.setObject(NSNumber(value: decoded.width), forKeyedSubscript: "width" as NSString)
      result?.setObject(NSNumber(value: decoded.height), forKeyedSubscript: "height" as NSString)
      return result
    }
    context.globalObject?.setObject(
      unsafeBitCast(decodeBlock, to: AnyObject.self),
      forKeyedSubscript: "__squirmyDecodeImage" as NSString
    )
    context.evaluateScript("""
      (function(global) {
        function SquirmyImage() {
          this._src = '';
          this._onload = null;
          this._loaded = false;
          this.__imageId = 0;
          this.width = 0;
          this.height = 0;
        }
        Object.defineProperty(SquirmyImage.prototype, 'onload', {
          get: function() { return this._onload; },
          set: function(fn) {
            this._onload = typeof fn === 'function' ? fn : null;
            if (this._loaded && this._onload) { this._onload(); }
          }
        });
        Object.defineProperty(SquirmyImage.prototype, 'src', {
          get: function() { return this._src; },
          set: function(value) {
            this._src = String(value || '');
            var decoded = global.__squirmyDecodeImage(this._src);
            if (decoded && decoded.__imageId) {
              this.__imageId = decoded.__imageId;
              this.width = decoded.width;
              this.height = decoded.height;
              this._loaded = true;
              if (this._onload) { this._onload(); }
            }
          }
        });
        global.Image = SquirmyImage;
      })(globalThis);
    """)
  }

  private func decodeDataURL(_ src: String) -> DecodedImage? {
    guard let comma = src.firstIndex(of: ",") else { return nil }
    let header = src[..<comma]
    let payload = String(src[src.index(after: comma)...])
    let data: Data?
    if header.contains(";base64") {
      data = Data(base64Encoded: payload, options: .ignoreUnknownCharacters)
    } else {
      data = payload.removingPercentEncoding?.data(using: .utf8)
    }
    guard let raw = data, let uiImage = UIImage(data: raw), let cgImage = uiImage.cgImage else {
      return nil
    }
    let width = max(1, cgImage.width)
    let height = max(1, cgImage.height)
    guard let pixels = renderRGBA(cgImage: cgImage, width: width, height: height) else { return nil }
    return DecodedImage(width: width, height: height, pixels: pixels)
  }

  private func renderRGBA(cgImage: CGImage, width: Int, height: Int) -> [UInt8]? {
    var pixels = [UInt8](repeating: 0, count: width * height * 4)
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
    let ok = pixels.withUnsafeMutableBytes { raw -> Bool in
      guard let ptr = raw.baseAddress,
            let ctx = CGContext(
              data: ptr,
              width: width,
              height: height,
              bitsPerComponent: 8,
              bytesPerRow: width * 4,
              space: colorSpace,
              bitmapInfo: bitmapInfo
            ) else { return false }
      ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))
      return true
    }
    return ok ? pixels : nil
  }

  private func uploadFlippedRows(
    width: Int,
    height: Int,
    bytesPerRow: Int,
    source: UnsafeRawPointer,
    upload: (UnsafeRawPointer) -> Void
  ) {
    let total = bytesPerRow * height
    if flipScratch.count < total { flipScratch = [UInt8](repeating: 0, count: total) }
    flipScratch.withUnsafeMutableBytes { dstRaw in
      guard let dstBase = dstRaw.baseAddress else { return }
      for row in 0..<height {
        let srcRow = source.advanced(by: (height - 1 - row) * bytesPerRow)
        let dstRow = dstBase.advanced(by: row * bytesPerRow)
        memcpy(dstRow, srcRow, bytesPerRow)
      }
      upload(dstBase)
    }
  }

  // MARK: - WebGL 2 Context Object

  private func makeGLObject(in context: JSContext) -> JSValue {
    let gl = JSValue(newObjectIn: context)!

    func setConst(_ name: String, _ value: Int32) {
      gl.setObject(NSNumber(value: value), forKeyedSubscript: name as NSString)
    }

    // Core WebGL 2 constants used by Butterchurn and standard GLSL ES 3.00 paths.
    setConst("NO_ERROR", 0)
    setConst("ZERO", 0)
    setConst("ONE", 1)
    setConst("POINTS", GL_POINTS)
    setConst("LINES", GL_LINES)
    setConst("LINE_LOOP", GL_LINE_LOOP)
    setConst("LINE_STRIP", GL_LINE_STRIP)
    setConst("TRIANGLES", GL_TRIANGLES)
    setConst("TRIANGLE_STRIP", GL_TRIANGLE_STRIP)
    setConst("TRIANGLE_FAN", GL_TRIANGLE_FAN)
    setConst("SRC_COLOR", GL_SRC_COLOR)
    setConst("ONE_MINUS_SRC_COLOR", GL_ONE_MINUS_SRC_COLOR)
    setConst("SRC_ALPHA", GL_SRC_ALPHA)
    setConst("ONE_MINUS_SRC_ALPHA", GL_ONE_MINUS_SRC_ALPHA)
    setConst("DST_ALPHA", GL_DST_ALPHA)
    setConst("ONE_MINUS_DST_ALPHA", GL_ONE_MINUS_DST_ALPHA)
    setConst("DST_COLOR", GL_DST_COLOR)
    setConst("ONE_MINUS_DST_COLOR", GL_ONE_MINUS_DST_COLOR)
    setConst("FUNC_ADD", GL_FUNC_ADD)
    setConst("FUNC_SUBTRACT", GL_FUNC_SUBTRACT)
    setConst("FUNC_REVERSE_SUBTRACT", GL_FUNC_REVERSE_SUBTRACT)
    setConst("BLEND", GL_BLEND)
    setConst("COLOR_BUFFER_BIT", GL_COLOR_BUFFER_BIT)
    setConst("DEPTH_BUFFER_BIT", GL_DEPTH_BUFFER_BIT)
    setConst("STENCIL_BUFFER_BIT", GL_STENCIL_BUFFER_BIT)
    setConst("ARRAY_BUFFER", GL_ARRAY_BUFFER)
    setConst("ELEMENT_ARRAY_BUFFER", GL_ELEMENT_ARRAY_BUFFER)
    setConst("STATIC_DRAW", GL_STATIC_DRAW)
    setConst("DYNAMIC_DRAW", GL_DYNAMIC_DRAW)
    setConst("STREAM_DRAW", GL_STREAM_DRAW)
    setConst("BYTE", GL_BYTE)
    setConst("UNSIGNED_BYTE", GL_UNSIGNED_BYTE)
    setConst("SHORT", GL_SHORT)
    setConst("UNSIGNED_SHORT", GL_UNSIGNED_SHORT)
    setConst("INT", GL_INT)
    setConst("UNSIGNED_INT", GL_UNSIGNED_INT)
    setConst("FLOAT", GL_FLOAT)
    setConst("FRAGMENT_SHADER", GL_FRAGMENT_SHADER)
    setConst("VERTEX_SHADER", GL_VERTEX_SHADER)
    setConst("COMPILE_STATUS", GL_COMPILE_STATUS)
    setConst("LINK_STATUS", GL_LINK_STATUS)
    setConst("LOW_FLOAT", GL_LOW_FLOAT)
    setConst("MEDIUM_FLOAT", GL_MEDIUM_FLOAT)
    setConst("HIGH_FLOAT", GL_HIGH_FLOAT)
    setConst("LOW_INT", GL_LOW_INT)
    setConst("MEDIUM_INT", GL_MEDIUM_INT)
    setConst("HIGH_INT", GL_HIGH_INT)
    setConst("FRAMEBUFFER", GL_FRAMEBUFFER)
    setConst("COLOR_ATTACHMENT0", GL_COLOR_ATTACHMENT0)
    setConst("TEXTURE_2D", GL_TEXTURE_2D)
    setConst("TEXTURE_3D", GL_TEXTURE_3D)
    setConst("TEXTURE_MAG_FILTER", GL_TEXTURE_MAG_FILTER)
    setConst("TEXTURE_MIN_FILTER", GL_TEXTURE_MIN_FILTER)
    setConst("TEXTURE_WRAP_S", GL_TEXTURE_WRAP_S)
    setConst("TEXTURE_WRAP_T", GL_TEXTURE_WRAP_T)
    setConst("TEXTURE_WRAP_R", GL_TEXTURE_WRAP_R)
    setConst("NEAREST", GL_NEAREST)
    setConst("LINEAR", GL_LINEAR)
    setConst("NEAREST_MIPMAP_NEAREST", GL_NEAREST_MIPMAP_NEAREST)
    setConst("LINEAR_MIPMAP_NEAREST", GL_LINEAR_MIPMAP_NEAREST)
    setConst("NEAREST_MIPMAP_LINEAR", GL_NEAREST_MIPMAP_LINEAR)
    setConst("LINEAR_MIPMAP_LINEAR", GL_LINEAR_MIPMAP_LINEAR)
    setConst("REPEAT", GL_REPEAT)
    setConst("CLAMP_TO_EDGE", GL_CLAMP_TO_EDGE)
    setConst("MIRRORED_REPEAT", GL_MIRRORED_REPEAT)
    setConst("RGBA", GL_RGBA)
    setConst("RGB", GL_RGB)
    setConst("RGBA8", GL_RGBA8)
    setConst("RED", GL_RED)
    setConst("R8", GL_R8)
    setConst("UNPACK_ALIGNMENT", GL_UNPACK_ALIGNMENT)
    setConst("PACK_ALIGNMENT", GL_PACK_ALIGNMENT)
    setConst("UNPACK_FLIP_Y_WEBGL", 0x9240)
    setConst("UNPACK_PREMULTIPLY_ALPHA_WEBGL", 0x9241)
    for unit in 0..<32 {
      setConst("TEXTURE\(unit)", GL_TEXTURE0 + Int32(unit))
    }

    func setFn(_ name: String, _ block: Any) {
      gl.setObject(block, forKeyedSubscript: name as NSString)
    }

    // State & viewport
    let activeTexture: @convention(block) (UInt32) -> Void = { tex in
      glActiveTexture(GLenum(tex))
    }
    setFn("activeTexture", unsafeBitCast(activeTexture, to: AnyObject.self))

    let blendEquation: @convention(block) (UInt32) -> Void = { mode in
      glBlendEquation(GLenum(mode))
    }
    setFn("blendEquation", unsafeBitCast(blendEquation, to: AnyObject.self))

    let blendFunc: @convention(block) (UInt32, UInt32) -> Void = { sfactor, dfactor in
      glBlendFunc(GLenum(sfactor), GLenum(dfactor))
    }
    setFn("blendFunc", unsafeBitCast(blendFunc, to: AnyObject.self))

    let clear: @convention(block) (UInt32) -> Void = { mask in
      glClear(GLbitfield(mask))
    }
    setFn("clear", unsafeBitCast(clear, to: AnyObject.self))

    let clearColor: @convention(block) (Float, Float, Float, Float) -> Void = { r, g, b, a in
      glClearColor(r, g, b, a)
    }
    setFn("clearColor", unsafeBitCast(clearColor, to: AnyObject.self))

    let disable: @convention(block) (UInt32) -> Void = { cap in
      glDisable(GLenum(cap))
    }
    setFn("disable", unsafeBitCast(disable, to: AnyObject.self))

    let enable: @convention(block) (UInt32) -> Void = { cap in
      glEnable(GLenum(cap))
    }
    setFn("enable", unsafeBitCast(enable, to: AnyObject.self))

    let lineWidth: @convention(block) (Float) -> Void = { w in
      glLineWidth(w)
    }
    setFn("lineWidth", unsafeBitCast(lineWidth, to: AnyObject.self))

    let viewport: @convention(block) (Int32, Int32, Int32, Int32) -> Void = { x, y, w, h in
      glViewport(GLint(x), GLint(y), GLsizei(max(0, w)), GLsizei(max(0, h)))
    }
    setFn("viewport", unsafeBitCast(viewport, to: AnyObject.self))

    let pixelStorei: @convention(block) (UInt32, JSValue?) -> Void = { [weak self] pname, param in
      guard let self else { return }
      let val: Int32
      if let param, param.isBoolean {
        val = param.toBool() ? 1 : 0
      } else {
        val = param?.toInt32() ?? 0
      }
      if pname == 0x9240 { // UNPACK_FLIP_Y_WEBGL
        self.unpackFlipY = (val != 0)
        return
      }
      if pname == 0x9241 || pname == 0x9243 { // WebGL-only pixel store enums
        return
      }
      glPixelStorei(GLenum(pname), GLint(val))
    }
    setFn("pixelStorei", unsafeBitCast(pixelStorei, to: AnyObject.self))

    let getExtension: @convention(block) (String) -> JSValue? = { [weak self] name in
      guard let self, let ctx = JSContext.current() else { return nil }
      if name == "EXT_texture_filter_anisotropic"
          || name == "MOZ_EXT_texture_filter_anisotropic"
          || name == "WEBKIT_EXT_texture_filter_anisotropic" {
        if self.hasExtension("GL_EXT_texture_filter_anisotropic") {
          let ext = JSValue(newObjectIn: ctx)
          ext?.setObject(NSNumber(value: Int32(0x84FE)), forKeyedSubscript: "TEXTURE_MAX_ANISOTROPY_EXT" as NSString)
          ext?.setObject(NSNumber(value: Int32(0x84FF)), forKeyedSubscript: "MAX_TEXTURE_MAX_ANISOTROPY_EXT" as NSString)
          return ext
        }
      }
      return JSValue(nullIn: ctx)
    }
    setFn("getExtension", unsafeBitCast(getExtension, to: AnyObject.self))

    let getParameter: @convention(block) (UInt32) -> JSValue? = { pname in
      guard let ctx = JSContext.current() else { return nil }
      if pname == 0x84FF { // GL_MAX_TEXTURE_MAX_ANISOTROPY_EXT
        var value: GLfloat = 1.0
        glGetFloatv(GLenum(pname), &value)
        return JSValue(double: Double(value), in: ctx)
      }
      var value: GLint = 0
      glGetIntegerv(GLenum(pname), &value)
      return JSValue(int32: value, in: ctx)
    }
    setFn("getParameter", unsafeBitCast(getParameter, to: AnyObject.self))

    let getShaderPrecisionFormat: @convention(block) (UInt32, UInt32) -> JSValue? = { shaderType, precisionType in
      guard let ctx = JSContext.current() else { return nil }
      var range: [GLint] = [0, 0]
      var precision: GLint = 0
      glGetShaderPrecisionFormat(GLenum(shaderType), GLenum(precisionType), &range, &precision)
      let result = JSValue(newObjectIn: ctx)
      result?.setObject(NSNumber(value: range[0]), forKeyedSubscript: "rangeMin" as NSString)
      result?.setObject(NSNumber(value: range[1]), forKeyedSubscript: "rangeMax" as NSString)
      result?.setObject(NSNumber(value: precision), forKeyedSubscript: "precision" as NSString)
      return result
    }
    setFn("getShaderPrecisionFormat", unsafeBitCast(getShaderPrecisionFormat, to: AnyObject.self))

    let getError: @convention(block) () -> UInt32 = {
      UInt32(glGetError())
    }
    setFn("getError", unsafeBitCast(getError, to: AnyObject.self))

    let isContextLost: @convention(block) () -> Bool = { false }
    setFn("isContextLost", unsafeBitCast(isContextLost, to: AnyObject.self))

    let finish: @convention(block) () -> Void = { glFinish() }
    setFn("finish", unsafeBitCast(finish, to: AnyObject.self))

    let flush: @convention(block) () -> Void = { glFlush() }
    setFn("flush", unsafeBitCast(flush, to: AnyObject.self))

    // Buffers
    let createBuffer: @convention(block) () -> JSValue? = { [weak self] in
      guard let self else { return nil }
      var id: GLuint = 0
      glGenBuffers(1, &id)
      if id != 0 { self.buffers.insert(id) }
      return self.wrapId(id, in: JSContext.current())
    }
    setFn("createBuffer", unsafeBitCast(createBuffer, to: AnyObject.self))

    let deleteBuffer: @convention(block) (JSValue?) -> Void = { [weak self] buf in
      guard let self else { return }
      var id = self.glId(buf)
      guard id != 0 else { return }
      self.buffers.remove(id)
      glDeleteBuffers(1, &id)
    }
    setFn("deleteBuffer", unsafeBitCast(deleteBuffer, to: AnyObject.self))

    let bindBuffer: @convention(block) (UInt32, JSValue?) -> Void = { [weak self] target, buf in
      guard let self else { return }
      glBindBuffer(GLenum(target), self.glId(buf))
    }
    setFn("bindBuffer", unsafeBitCast(bindBuffer, to: AnyObject.self))

    let bufferData: @convention(block) (UInt32, JSValue?, UInt32) -> Void = { [weak self] target, dataOrSize, usage in
      guard let self else { return }
      if let dataOrSize, dataOrSize.isNumber {
        let size = max(0, Int(dataOrSize.toInt32()))
        glBufferData(GLenum(target), GLsizeiptr(size), nil, GLenum(usage))
        return
      }
      if let (ptr, len) = self.extractBytes(dataOrSize, in: JSContext.current()) {
        glBufferData(GLenum(target), GLsizeiptr(len), ptr, GLenum(usage))
      } else {
        glBufferData(GLenum(target), 0, nil, GLenum(usage))
      }
    }
    setFn("bufferData", unsafeBitCast(bufferData, to: AnyObject.self))

    let bufferSubData: @convention(block) (UInt32, Int32, JSValue?) -> Void = { [weak self] target, offset, data in
      guard let self else { return }
      if let (ptr, len) = self.extractBytes(data, in: JSContext.current()), len > 0 {
        glBufferSubData(GLenum(target), GLintptr(offset), GLsizeiptr(len), ptr)
      }
    }
    setFn("bufferSubData", unsafeBitCast(bufferSubData, to: AnyObject.self))

    // Framebuffers
    let createFramebuffer: @convention(block) () -> JSValue? = { [weak self] in
      guard let self else { return nil }
      var id: GLuint = 0
      glGenFramebuffers(1, &id)
      if id != 0 { self.framebuffers.insert(id) }
      return self.wrapId(id, in: JSContext.current())
    }
    setFn("createFramebuffer", unsafeBitCast(createFramebuffer, to: AnyObject.self))

    let deleteFramebuffer: @convention(block) (JSValue?) -> Void = { [weak self] fb in
      guard let self else { return }
      var id = self.glId(fb)
      guard id != 0 else { return }
      self.framebuffers.remove(id)
      glDeleteFramebuffers(1, &id)
    }
    setFn("deleteFramebuffer", unsafeBitCast(deleteFramebuffer, to: AnyObject.self))

    let bindFramebuffer: @convention(block) (UInt32, JSValue?) -> Void = { [weak self] target, fb in
      guard let self else { return }
      let id = self.glId(fb)
      glBindFramebuffer(GLenum(target), id == 0 ? self.defaultFramebuffer : id)
    }
    setFn("bindFramebuffer", unsafeBitCast(bindFramebuffer, to: AnyObject.self))

    let framebufferTexture2D: @convention(block) (UInt32, UInt32, UInt32, JSValue?, Int32) -> Void = { [weak self] target, attachment, textarget, tex, level in
      guard let self else { return }
      glFramebufferTexture2D(GLenum(target), GLenum(attachment), GLenum(textarget), self.glId(tex), GLint(level))
    }
    setFn("framebufferTexture2D", unsafeBitCast(framebufferTexture2D, to: AnyObject.self))

    // Samplers
    let createSampler: @convention(block) () -> JSValue? = { [weak self] in
      guard let self else { return nil }
      var id: GLuint = 0
      glGenSamplers(1, &id)
      if id != 0 { self.samplers.insert(id) }
      return self.wrapId(id, in: JSContext.current())
    }
    setFn("createSampler", unsafeBitCast(createSampler, to: AnyObject.self))

    let deleteSampler: @convention(block) (JSValue?) -> Void = { [weak self] samp in
      guard let self else { return }
      var id = self.glId(samp)
      guard id != 0 else { return }
      self.samplers.remove(id)
      glDeleteSamplers(1, &id)
    }
    setFn("deleteSampler", unsafeBitCast(deleteSampler, to: AnyObject.self))

    let bindSampler: @convention(block) (UInt32, JSValue?) -> Void = { [weak self] unit, samp in
      guard let self else { return }
      glBindSampler(GLuint(unit), self.glId(samp))
    }
    setFn("bindSampler", unsafeBitCast(bindSampler, to: AnyObject.self))

    let samplerParameteri: @convention(block) (JSValue?, UInt32, Int32) -> Void = { [weak self] samp, pname, param in
      guard let self else { return }
      let id = self.glId(samp)
      guard id != 0 else { return }
      glSamplerParameteri(id, GLenum(pname), GLint(param))
    }
    setFn("samplerParameteri", unsafeBitCast(samplerParameteri, to: AnyObject.self))

    // Textures
    let createTexture: @convention(block) () -> JSValue? = { [weak self] in
      guard let self else { return nil }
      var id: GLuint = 0
      glGenTextures(1, &id)
      if id != 0 { self.textures.insert(id) }
      return self.wrapId(id, in: JSContext.current())
    }
    setFn("createTexture", unsafeBitCast(createTexture, to: AnyObject.self))

    let deleteTexture: @convention(block) (JSValue?) -> Void = { [weak self] tex in
      guard let self else { return }
      var id = self.glId(tex)
      guard id != 0 else { return }
      self.textures.remove(id)
      glDeleteTextures(1, &id)
    }
    setFn("deleteTexture", unsafeBitCast(deleteTexture, to: AnyObject.self))

    let bindTexture: @convention(block) (UInt32, JSValue?) -> Void = { [weak self] target, tex in
      guard let self else { return }
      glBindTexture(GLenum(target), self.glId(tex))
    }
    setFn("bindTexture", unsafeBitCast(bindTexture, to: AnyObject.self))

    let generateMipmap: @convention(block) (UInt32) -> Void = { target in
      glGenerateMipmap(GLenum(target))
    }
    setFn("generateMipmap", unsafeBitCast(generateMipmap, to: AnyObject.self))

    let texParameterf: @convention(block) (UInt32, UInt32, Float) -> Void = { target, pname, param in
      glTexParameterf(GLenum(target), GLenum(pname), GLfloat(param))
    }
    setFn("texParameterf", unsafeBitCast(texParameterf, to: AnyObject.self))

    let texParameteri: @convention(block) (UInt32, UInt32, Int32) -> Void = { target, pname, param in
      glTexParameteri(GLenum(target), GLenum(pname), GLint(param))
    }
    setFn("texParameteri", unsafeBitCast(texParameteri, to: AnyObject.self))

    let texImage2D: @convention(block) () -> Void = { [weak self] in
      guard let self, let args = JSContext.currentArguments() as? [JSValue], args.count >= 6 else { return }
      let ctx = JSContext.current()
      let target = GLenum(args[0].toUInt32())
      let level = GLint(args[1].toInt32())
      let internalformat = GLint(args[2].toInt32())

      let width: GLsizei
      let height: GLsizei
      let border: GLint
      let format: GLenum
      let type: GLenum
      let source: JSValue?

      if args.count >= 9 {
        width = GLsizei(args[3].toInt32())
        height = GLsizei(args[4].toInt32())
        border = GLint(args[5].toInt32())
        format = GLenum(args[6].toUInt32())
        type = GLenum(args[7].toUInt32())
        source = args[8]
      } else {
        format = GLenum(args[3].toUInt32())
        type = GLenum(args[4].toUInt32())
        source = args[5]
        border = 0
        if let src = source, let imgIdVal = src.forProperty("__imageId"), imgIdVal.isNumber,
           let decoded = self.decodedImages[imgIdVal.toInt32()] {
          width = GLsizei(decoded.width)
          height = GLsizei(decoded.height)
        } else {
          width = GLsizei(source?.forProperty("width")?.toInt32() ?? 0)
          height = GLsizei(source?.forProperty("height")?.toInt32() ?? 0)
        }
      }

      if source == nil || source!.isNull || source!.isUndefined {
        glTexImage2D(target, level, internalformat, width, height, border, format, type, nil)
        return
      }

      // 1. Decoded Image object from `new Image()`
      if let imgIdVal = source?.forProperty("__imageId"), imgIdVal.isNumber,
         let decoded = self.decodedImages[imgIdVal.toInt32()] {
        let uploadW = GLsizei(decoded.width)
        let uploadH = GLsizei(decoded.height)
        decoded.pixels.withUnsafeBytes { raw in
          guard let ptr = raw.baseAddress else { return }
          if self.unpackFlipY && decoded.height > 1 {
            self.uploadFlippedRows(width: decoded.width, height: decoded.height, bytesPerRow: decoded.width * 4, source: ptr) { flipped in
              glTexImage2D(target, level, internalformat, uploadW, uploadH, border, format, type, flipped)
            }
          } else {
            glTexImage2D(target, level, internalformat, uploadW, uploadH, border, format, type, ptr)
          }
        }
        return
      }

      // 2. TypedArray / ArrayBuffer (or ImageData-like `{ data: TypedArray }`)
      let pixelValue: JSValue?
      if self.extractBytes(source, in: ctx) != nil {
        pixelValue = source
      } else if let dataProp = source?.forProperty("data"), !dataProp.isNull, !dataProp.isUndefined {
        pixelValue = dataProp
      } else {
        pixelValue = nil
      }

      if let (ptr, byteLen) = self.extractBytes(pixelValue, in: ctx) {
        let h = Int(height)
        if self.unpackFlipY && h > 1 && byteLen >= h {
          let bytesPerRow = byteLen / h
          self.uploadFlippedRows(width: Int(width), height: h, bytesPerRow: bytesPerRow, source: ptr) { flipped in
            glTexImage2D(target, level, internalformat, width, height, border, format, type, flipped)
          }
        } else {
          glTexImage2D(target, level, internalformat, width, height, border, format, type, ptr)
        }
      } else {
        glTexImage2D(target, level, internalformat, width, height, border, format, type, nil)
      }
    }
    setFn("texImage2D", unsafeBitCast(texImage2D, to: AnyObject.self))

    let texImage3D: @convention(block) () -> Void = { [weak self] in
      guard let self, let args = JSContext.currentArguments() as? [JSValue], args.count >= 9 else { return }
      let target = GLenum(args[0].toUInt32())
      let level = GLint(args[1].toInt32())
      let internalformat = GLint(args[2].toInt32())
      let width = GLsizei(args[3].toInt32())
      let height = GLsizei(args[4].toInt32())
      let depth = GLsizei(args[5].toInt32())
      let border = GLint(args[6].toInt32())
      let format = GLenum(args[7].toUInt32())
      let type = GLenum(args[8].toUInt32())
      let source = args.count >= 10 ? args[9] : nil
      if let (ptr, _) = self.extractBytes(source, in: JSContext.current()) {
        glTexImage3D(target, level, internalformat, width, height, depth, border, format, type, ptr)
      } else {
        glTexImage3D(target, level, internalformat, width, height, depth, border, format, type, nil)
      }
    }
    setFn("texImage3D", unsafeBitCast(texImage3D, to: AnyObject.self))

    let readPixels: @convention(block) (Int32, Int32, Int32, Int32, UInt32, UInt32, JSValue?) -> Void = { [weak self] x, y, w, h, format, type, pixels in
      guard let self else { return }
      guard let (ptr, _) = self.extractBytes(pixels, in: JSContext.current()) else { return }
      glReadPixels(GLint(x), GLint(y), GLsizei(w), GLsizei(h), GLenum(format), GLenum(type), ptr)
    }
    setFn("readPixels", unsafeBitCast(readPixels, to: AnyObject.self))

    // Shaders & programs
    let createShader: @convention(block) (UInt32) -> JSValue? = { [weak self] type in
      guard let self else { return nil }
      let id = glCreateShader(GLenum(type))
      if id != 0 { self.shaders.insert(id) }
      return self.wrapId(id, in: JSContext.current())
    }
    setFn("createShader", unsafeBitCast(createShader, to: AnyObject.self))

    let deleteShader: @convention(block) (JSValue?) -> Void = { [weak self] sh in
      guard let self else { return }
      let id = self.glId(sh)
      guard id != 0 else { return }
      self.shaders.remove(id)
      glDeleteShader(id)
    }
    setFn("deleteShader", unsafeBitCast(deleteShader, to: AnyObject.self))

    let shaderSource: @convention(block) (JSValue?, String) -> Void = { [weak self] shader, source in
      guard let self else { return }
      let id = self.glId(shader)
      guard id != 0 else { return }
      source.withCString { cStr in
        var ptr: UnsafePointer<GLchar>? = cStr
        var length = GLint(source.utf8.count)
        glShaderSource(id, 1, &ptr, &length)
      }
    }
    setFn("shaderSource", unsafeBitCast(shaderSource, to: AnyObject.self))

    let compileShader: @convention(block) (JSValue?) -> Void = { [weak self] shader in
      guard let self else { return }
      let id = self.glId(shader)
      guard id != 0 else { return }
      glCompileShader(id)
      var status: GLint = 0
      glGetShaderiv(id, GLenum(GL_COMPILE_STATUS), &status)
      if status == GL_FALSE {
        var logLen: GLint = 0
        glGetShaderiv(id, GLenum(GL_INFO_LOG_LENGTH), &logLen)
        if logLen > 1 {
          var buf = [GLchar](repeating: 0, count: Int(logLen))
          glGetShaderInfoLog(id, logLen, nil, &buf)
          self.logOnce("Shader compile failed: \(String(cString: buf))")
        } else {
          self.logOnce("Shader compile failed (empty info log)")
        }
      }
    }
    setFn("compileShader", unsafeBitCast(compileShader, to: AnyObject.self))

    let getShaderParameter: @convention(block) (JSValue?, UInt32) -> JSValue? = { [weak self] shader, pname in
      guard let self, let ctx = JSContext.current() else { return nil }
      let id = self.glId(shader)
      var value: GLint = 0
      if id != 0 { glGetShaderiv(id, GLenum(pname), &value) }
      if pname == UInt32(GL_COMPILE_STATUS) || pname == UInt32(GL_DELETE_STATUS) {
        return JSValue(bool: value != GL_FALSE, in: ctx)
      }
      return JSValue(int32: value, in: ctx)
    }
    setFn("getShaderParameter", unsafeBitCast(getShaderParameter, to: AnyObject.self))

    let getShaderInfoLog: @convention(block) (JSValue?) -> String = { [weak self] shader in
      guard let self else { return "" }
      let id = self.glId(shader)
      guard id != 0 else { return "" }
      var logLen: GLint = 0
      glGetShaderiv(id, GLenum(GL_INFO_LOG_LENGTH), &logLen)
      guard logLen > 1 else { return "" }
      var buf = [GLchar](repeating: 0, count: Int(logLen))
      glGetShaderInfoLog(id, logLen, nil, &buf)
      return String(cString: buf)
    }
    setFn("getShaderInfoLog", unsafeBitCast(getShaderInfoLog, to: AnyObject.self))

    let createProgram: @convention(block) () -> JSValue? = { [weak self] in
      guard let self else { return nil }
      let id = glCreateProgram()
      if id != 0 { self.programs.insert(id) }
      return self.wrapId(id, in: JSContext.current())
    }
    setFn("createProgram", unsafeBitCast(createProgram, to: AnyObject.self))

    let deleteProgram: @convention(block) (JSValue?) -> Void = { [weak self] prog in
      guard let self else { return }
      let id = self.glId(prog)
      guard id != 0 else { return }
      self.programs.remove(id)
      glDeleteProgram(id)
    }
    setFn("deleteProgram", unsafeBitCast(deleteProgram, to: AnyObject.self))

    let attachShader: @convention(block) (JSValue?, JSValue?) -> Void = { [weak self] prog, sh in
      guard let self else { return }
      glAttachShader(self.glId(prog), self.glId(sh))
    }
    setFn("attachShader", unsafeBitCast(attachShader, to: AnyObject.self))

    let linkProgram: @convention(block) (JSValue?) -> Void = { [weak self] prog in
      guard let self else { return }
      let id = self.glId(prog)
      guard id != 0 else { return }
      glLinkProgram(id)
      var status: GLint = 0
      glGetProgramiv(id, GLenum(GL_LINK_STATUS), &status)
      if status == GL_FALSE {
        var logLen: GLint = 0
        glGetProgramiv(id, GLenum(GL_INFO_LOG_LENGTH), &logLen)
        if logLen > 1 {
          var buf = [GLchar](repeating: 0, count: Int(logLen))
          glGetProgramInfoLog(id, logLen, nil, &buf)
          self.logOnce("Program link failed: \(String(cString: buf))")
        } else {
          self.logOnce("Program link failed (empty info log)")
        }
      }
    }
    setFn("linkProgram", unsafeBitCast(linkProgram, to: AnyObject.self))

    let getProgramParameter: @convention(block) (JSValue?, UInt32) -> JSValue? = { [weak self] prog, pname in
      guard let self, let ctx = JSContext.current() else { return nil }
      let id = self.glId(prog)
      var value: GLint = 0
      if id != 0 { glGetProgramiv(id, GLenum(pname), &value) }
      if pname == UInt32(GL_LINK_STATUS) || pname == UInt32(GL_DELETE_STATUS) || pname == UInt32(GL_VALIDATE_STATUS) {
        return JSValue(bool: value != GL_FALSE, in: ctx)
      }
      return JSValue(int32: value, in: ctx)
    }
    setFn("getProgramParameter", unsafeBitCast(getProgramParameter, to: AnyObject.self))

    let getProgramInfoLog: @convention(block) (JSValue?) -> String = { [weak self] prog in
      guard let self else { return "" }
      let id = self.glId(prog)
      guard id != 0 else { return "" }
      var logLen: GLint = 0
      glGetProgramiv(id, GLenum(GL_INFO_LOG_LENGTH), &logLen)
      guard logLen > 1 else { return "" }
      var buf = [GLchar](repeating: 0, count: Int(logLen))
      glGetProgramInfoLog(id, logLen, nil, &buf)
      return String(cString: buf)
    }
    setFn("getProgramInfoLog", unsafeBitCast(getProgramInfoLog, to: AnyObject.self))

    let useProgram: @convention(block) (JSValue?) -> Void = { [weak self] prog in
      guard let self else { return }
      glUseProgram(self.glId(prog))
    }
    setFn("useProgram", unsafeBitCast(useProgram, to: AnyObject.self))

    // Attributes & uniforms
    let getAttribLocation: @convention(block) (JSValue?, String) -> Int32 = { [weak self] prog, name in
      guard let self else { return -1 }
      let id = self.glId(prog)
      guard id != 0 else { return -1 }
      return Int32(glGetAttribLocation(id, name))
    }
    setFn("getAttribLocation", unsafeBitCast(getAttribLocation, to: AnyObject.self))

    let enableVertexAttribArray: @convention(block) (Int32) -> Void = { index in
      guard index >= 0 else { return }
      glEnableVertexAttribArray(GLuint(index))
    }
    setFn("enableVertexAttribArray", unsafeBitCast(enableVertexAttribArray, to: AnyObject.self))

    let vertexAttribPointer: @convention(block) (Int32, Int32, UInt32, Bool, Int32, Int32) -> Void = { index, size, type, normalized, stride, offset in
      guard index >= 0 else { return }
      glVertexAttribPointer(
        GLuint(index),
        GLint(size),
        GLenum(type),
        normalized ? GLboolean(GL_TRUE) : GLboolean(GL_FALSE),
        GLsizei(stride),
        UnsafeRawPointer(bitPattern: Int(offset))
      )
    }
    setFn("vertexAttribPointer", unsafeBitCast(vertexAttribPointer, to: AnyObject.self))

    let getUniformLocation: @convention(block) (JSValue?, String) -> JSValue? = { [weak self] prog, name in
      guard let self else { return nil }
      let id = self.glId(prog)
      guard id != 0 else { return JSValue(nullIn: JSContext.current()) }
      let loc = glGetUniformLocation(id, name)
      return self.wrapLocation(loc, in: JSContext.current())
    }
    setFn("getUniformLocation", unsafeBitCast(getUniformLocation, to: AnyObject.self))

    let uniform1f: @convention(block) (JSValue?, Float) -> Void = { [weak self] loc, x in
      guard let self, let l = self.uniformLoc(loc) else { return }
      glUniform1f(l, GLfloat(x))
    }
    setFn("uniform1f", unsafeBitCast(uniform1f, to: AnyObject.self))

    let uniform1i: @convention(block) (JSValue?, Int32) -> Void = { [weak self] loc, x in
      guard let self, let l = self.uniformLoc(loc) else { return }
      glUniform1i(l, GLint(x))
    }
    setFn("uniform1i", unsafeBitCast(uniform1i, to: AnyObject.self))

    let uniform2fv: @convention(block) (JSValue?, JSValue?) -> Void = { [weak self] loc, value in
      guard let self, let l = self.uniformLoc(loc) else { return }
      self.withFloatValues(value, in: JSContext.current()) { ptr, count in
        let vectors = count / 2
        if vectors > 0 { glUniform2fv(l, GLsizei(vectors), ptr) }
      }
    }
    setFn("uniform2fv", unsafeBitCast(uniform2fv, to: AnyObject.self))

    let uniform4fv: @convention(block) (JSValue?, JSValue?) -> Void = { [weak self] loc, value in
      guard let self, let l = self.uniformLoc(loc) else { return }
      self.withFloatValues(value, in: JSContext.current()) { ptr, count in
        let vectors = count / 4
        if vectors > 0 { glUniform4fv(l, GLsizei(vectors), ptr) }
      }
    }
    setFn("uniform4fv", unsafeBitCast(uniform4fv, to: AnyObject.self))

    // Draw calls
    let drawArrays: @convention(block) (UInt32, Int32, Int32) -> Void = { mode, first, count in
      guard count > 0 else { return }
      glDrawArrays(GLenum(mode), GLint(first), GLsizei(count))
    }
    setFn("drawArrays", unsafeBitCast(drawArrays, to: AnyObject.self))

    let drawElements: @convention(block) (UInt32, Int32, UInt32, Int32) -> Void = { mode, count, type, offset in
      guard count > 0 else { return }
      glDrawElements(GLenum(mode), GLsizei(count), GLenum(type), UnsafeRawPointer(bitPattern: Int(offset)))
    }
    setFn("drawElements", unsafeBitCast(drawElements, to: AnyObject.self))

    return gl
  }
}
