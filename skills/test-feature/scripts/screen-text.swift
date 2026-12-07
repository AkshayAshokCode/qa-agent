// Reads the text that is actually visible in a screenshot (Apple Vision OCR),
// so it can be compared with the full text in the screen tree.
// Usage: swift screen-text.swift <screenshot.png>
// Prints JSON: { "width": px, "height": px, "lines": [{ "text", "x", "y", "w", "h" }] } in pixels, top-left origin.
import Foundation
import Vision
import AppKit

let args = CommandLine.arguments
guard args.count > 1, let image = NSImage(contentsOfFile: args[1]),
      let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
  FileHandle.standardError.write("Usage: swift screen-text.swift <screenshot.png>\n".data(using: .utf8)!)
  exit(2)
}
let W = Double(cg.width), H = Double(cg.height)
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = false
try VNImageRequestHandler(cgImage: cg, options: [:]).perform([request])
var lines: [[String: Any]] = []
for obs in request.results ?? [] {
  guard let top = obs.topCandidates(1).first else { continue }
  let b = obs.boundingBox // normalized, bottom-left origin
  lines.append(["text": top.string, "x": b.minX * W, "y": (1 - b.maxY) * H, "w": b.width * W, "h": b.height * H])
}
let out = try JSONSerialization.data(withJSONObject: ["width": W, "height": H, "lines": lines], options: [])
print(String(data: out, encoding: .utf8)!)
