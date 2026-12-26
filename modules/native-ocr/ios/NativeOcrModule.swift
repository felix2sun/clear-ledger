import ExpoModulesCore
import Vision
import UIKit
import ImageIO

public class NativeOcrModule: Module {
  public func definition() -> ModuleDefinition {
    Name("NativeOcr")

    AsyncFunction("recognizeText") { (imageUri: String, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        guard let uiImage = Self.loadImage(from: imageUri),
              let cgImage = uiImage.cgImage else {
          promise.reject("ERR_IMAGE_LOAD", "无法读取所选截图文件: \(imageUri)")
          return
        }

        let orientation = Self.cgOrientation(from: uiImage.imageOrientation)
        let request = VNRecognizeTextRequest { req, err in
          if let err = err {
            promise.reject("ERR_VISION_OCR", err.localizedDescription)
            return
          }

          let observations = (req.results as? [VNRecognizedTextObservation]) ?? []
          var lineDicts: [[String: Any]] = []

          for obs in observations {
            guard let candidate = obs.topCandidates(1).first else { continue }
            let box = obs.boundingBox
            // Vision 坐标系原点在左下角，转换为左上角归一化坐标 (0~1)
            let top = Double(1.0 - box.origin.y - box.size.height)
            let left = Double(box.origin.x)
            let width = Double(box.size.width)
            let height = Double(box.size.height)

            lineDicts.append([
              "text": candidate.string,
              "confidence": Double(candidate.confidence),
              "top": top,
              "left": left,
              "width": width,
              "height": height
            ])
          }

          // 按从上到下、同行从左到右排序
          lineDicts.sort { a, b in
            let topA = a["top"] as? Double ?? 0
            let topB = b["top"] as? Double ?? 0
            if abs(topA - topB) > 0.012 {
              return topA < topB
            }
            let leftA = a["left"] as? Double ?? 0
            let leftB = b["left"] as? Double ?? 0
            return leftA < leftB
          }

          let fullText = lineDicts.compactMap { $0["text"] as? String }.joined(separator: "\n")
          promise.resolve([
            "engine": "apple_vision",
            "fullText": fullText,
            "lines": lineDicts
          ])
        }

        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = true
        request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]

        let handler = VNImageRequestHandler(cgImage: cgImage, orientation: orientation, options: [:])
        do {
          try handler.perform([request])
        } catch {
          promise.reject("ERR_VISION_PERFORM", error.localizedDescription)
        }
      }
    }
  }

  private static func loadImage(from uriString: String) -> UIImage? {
    if let url = URL(string: uriString), url.isFileURL {
      return UIImage(contentsOfFile: url.path)
    }
    let cleanPath = uriString.replacingOccurrences(of: "file://", with: "")
    return UIImage(contentsOfFile: cleanPath)
  }

  private static func cgOrientation(from uiOrientation: UIImage.Orientation) -> CGImagePropertyOrientation {
    switch uiOrientation {
    case .up: return .up
    case .down: return .down
    case .left: return .left
    case .right: return .right
    case .upMirrored: return .upMirrored
    case .downMirrored: return .downMirrored
    case .leftMirrored: return .leftMirrored
    case .rightMirrored: return .rightMirrored
    @unknown default: return .up
    }
  }
}
