// modules/lidar-scanner/ios/LidarScannerModule.swift
// Overwrite the generated file with this one and delete the generated LidarScannerView.swift (the view lives here).
import ExpoModulesCore
import ARKit
import RealityKit

public class LidarScannerModule: Module {
  public func definition() -> ModuleDefinition {
    Name("LidarScanner")
    Function("isSupported") { ARWorldTrackingConfiguration.supportsSceneReconstruction(.meshWithClassification) }
    View(LidarScannerView.self) {
      Events("onScan")
      Prop("resetKey") { (v: LidarScannerView, _: Int) in v.reset() }                    // bump to restart the scan
      Prop("pointKey") { (v: LidarScannerView, k: Int) in if k > 0 { v.dropPoint() } }  // bump to drop a measure point
    }
  }
}

final class LidarScannerView: ExpoView, ARSessionDelegate {
  let onScan = EventDispatcher()
  private let ar = ARView(frame: .zero, cameraMode: .ar, automaticallyConfigureSession: false)
  private let q = DispatchQueue(label: "lidar.scan") // all scan state lives on this queue
  private struct Door { var p: SIMD3<Float>; var n = 1; var reached = false }
  private var doors: [Door] = [], walls = Set<Int>(), floors = Set<Int>(), pts: [SIMD3<Float>] = []
  private var frames = 0, vp = CGSize(width: 1, height: 1), lastPos = SIMD3<Float>(), lastT = 0.0, speed: Float = 0

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    ar.frame = bounds
    ar.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    ar.debugOptions = [.showSceneUnderstanding] // draws the live LiDAR mesh over the camera feed
    addSubview(ar)
    ar.session.delegateQueue = q
    ar.session.delegate = self
    run(reset: false)
  }
  deinit { ar.session.pause() }
  override func layoutSubviews() { super.layoutSubviews(); vp = bounds.size }

  private func run(reset: Bool) {
    let c = ARWorldTrackingConfiguration()
    if ARWorldTrackingConfiguration.supportsSceneReconstruction(.meshWithClassification) { c.sceneReconstruction = .meshWithClassification }
    if ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth) { c.frameSemantics = .sceneDepth }
    ar.session.run(c, options: reset ? [.resetTracking, .removeExistingAnchors] : [])
  }

  func reset() {
    q.async { self.doors = []; self.walls = []; self.floors = []; self.pts = [] }
    run(reset: true)
  }

  // Raycast from screen centre onto the LiDAR mesh; two points = one distance measurement.
  func dropPoint() {
    let mid = CGPoint(x: bounds.midX, y: bounds.midY)
    guard let t = ar.raycast(from: mid, allowing: .estimatedPlane, alignment: .any).first?.worldTransform.columns.3 else { return }
    q.async { self.pts = (self.pts.count == 2 ? [] : self.pts) + [SIMD3(t.x, t.y, t.z)] }
  }

  // MARK: mesh → doors / walls / floor (0.2 m grid in the XZ plane)
  func session(_ s: ARSession, didAdd a: [ARAnchor]) { ingest(a) }
  func session(_ s: ARSession, didUpdate a: [ARAnchor]) { ingest(a) }

  private func cell(_ w: SIMD4<Float>) -> Int { (Int(floor(w.x / 0.2)) + 5000) * 10000 + Int(floor(w.z / 0.2)) + 5000 }

  private func ingest(_ anchors: [ARAnchor]) {
    for case let m as ARMeshAnchor in anchors {
      let g = m.geometry
      guard let cls = g.classification else { continue }
      let vb = g.vertices.buffer.contents(), ib = g.faces.buffer.contents(), cb = cls.buffer.contents()
      for f in 0..<g.faces.count {
        let raw = cb.load(fromByteOffset: cls.offset + cls.stride * f, as: UInt8.self)
        guard let kind = ARMeshClassification(rawValue: Int(raw)), kind == .wall || kind == .floor || kind == .door else { continue }
        var c = SIMD4<Float>(0, 0, 0, 0)
        for i in 0..<3 {
          let vi = Int(ib.load(fromByteOffset: (f * 3 + i) * g.faces.bytesPerIndex, as: UInt32.self))
          let p = vb.advanced(by: g.vertices.offset + g.vertices.stride * vi).assumingMemoryBound(to: Float.self)
          c += m.transform * SIMD4<Float>(p[0], p[1], p[2], 1)
        }
        c /= 3
        switch kind {
        case .wall: walls.insert(cell(c))
        case .floor: floors.insert(cell(c))
        default: // door faces within 0.8 m merge into one door
          let w = SIMD3<Float>(c.x, c.y, c.z)
          if let j = doors.firstIndex(where: { simd_distance(SIMD2($0.p.x, $0.p.z), SIMD2(w.x, w.z)) < 0.8 }) {
            doors[j].p = (doors[j].p * Float(doors[j].n) + w) / Float(doors[j].n + 1)
            doors[j].n += 1
          } else { doors.append(Door(p: w)) }
        }
      }
    }
  }

  // MARK: per-frame snapshot → JS (~30 Hz)
  func session(_ s: ARSession, didUpdate f: ARFrame) {
    frames += 1
    guard frames % 2 == 0 else { return }
    let cam = f.camera, t = cam.transform, inv = t.inverse
    let pos = SIMD3<Float>(t.columns.3.x, t.columns.3.y, t.columns.3.z)
    let dt = Float(f.timestamp - lastT)
    if lastT > 0 && dt > 0 { speed = 0.8 * speed + 0.2 * simd_distance(pos, lastPos) / dt }
    lastPos = pos; lastT = f.timestamp

    func px(_ p: SIMD3<Float>) -> (Double, Double) {
      let s = cam.projectPoint(p, orientation: .portrait, viewportSize: vp)
      return (Double(s.x), Double(s.y))
    }
    var doorsOut: [[String: Any]] = []
    for j in doors.indices where doors[j].n >= 20 { // ignore tiny, likely misclassified clusters
      let p = doors[j].p, dist = simd_distance(pos, p), c = inv * SIMD4<Float>(p.x, p.y, p.z, 1)
      if dist < 1.0 { doors[j].reached = true }     // walked up to / through it → counts as mapped
      let a = px(p + SIMD3(0, 1, 0)), b = px(p - SIMD3(0, 1, 0))
      doorsOut.append(["id": j, "x": (a.0 + b.0) / 2, "y": (a.1 + b.1) / 2, "h": abs(a.1 - b.1), "front": c.z < 0,
                       "bearing": atan2(c.x, -c.z) * 180 / .pi, "dist": dist, "covered": doors[j].reached,
                       "wx": p.x, "wz": p.z])
    }

    var range: Float = 0, conf: Float = 0
    if let d = f.sceneDepth, let cm = d.confidenceMap { (range, conf) = depthCenter(d.depthMap, cm) }

    var stats: [String: Any] = ["tracking": trackingText(cam.trackingState), "range": range, "conf": conf, "speed": speed]
    var msg: [String: Any] = [
      "cam": ["x": pos.x, "z": pos.z, "yaw": atan2(-t.columns.2.x, t.columns.2.z) * 180 / .pi],
      "doors": doorsOut,
      "pts": pts.map { w -> [Double] in let s = px(w); return [s.0, s.1] },
    ]
    if pts.count == 2 { msg["mm"] = Double(simd_distance(pts[0], pts[1])) * 1000 }
    if frames % 30 == 0 { // heavier fields at ~1 Hz
      msg["walls"] = walls.flatMap { [$0 / 10000 - 5000, $0 % 10000 - 5000] }
      stats["faces"] = f.anchors.reduce(0) { $0 + (($1 as? ARMeshAnchor)?.geometry.faces.count ?? 0) }
      stats["area"] = Float(floors.count) * 0.04
    }
    msg["stats"] = stats
    DispatchQueue.main.async { self.onScan(msg) }
  }

  // Mean LiDAR depth (m) and % high-confidence pixels in the 24×24 centre window of the 256×192 depth map.
  private func depthCenter(_ z: CVPixelBuffer, _ c: CVPixelBuffer) -> (Float, Float) {
    CVPixelBufferLockBaseAddress(z, .readOnly); CVPixelBufferLockBaseAddress(c, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(z, .readOnly); CVPixelBufferUnlockBaseAddress(c, .readOnly) }
    let zb = CVPixelBufferGetBaseAddress(z)!, cb = CVPixelBufferGetBaseAddress(c)!
    let zr = CVPixelBufferGetBytesPerRow(z), cr = CVPixelBufferGetBytesPerRow(c)
    let cx = CVPixelBufferGetWidth(z) / 2, cy = CVPixelBufferGetHeight(z) / 2
    var sum: Float = 0, n: Float = 0, hi: Float = 0
    for y in (cy - 12)..<(cy + 12) {
      for x in (cx - 12)..<(cx + 12) {
        let d = zb.load(fromByteOffset: y * zr + x * 4, as: Float32.self)
        if d.isFinite && d > 0 { sum += d; n += 1 }
        if cb.load(fromByteOffset: y * cr + x, as: UInt8.self) == 2 { hi += 1 } // ARConfidenceLevel.high
      }
    }
    return (n > 0 ? sum / n : 0, 100 * hi / 576)
  }

  private func trackingText(_ s: ARCamera.TrackingState) -> String {
    switch s {
    case .normal: return "Normal"
    case .notAvailable: return "Unavailable"
    case .limited(let r): return "Limited (\(r))"
    }
  }
}
