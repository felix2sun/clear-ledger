import ExpoModulesCore
import UIKit

/// 宿主 App 侧：将 Share Extension 写入 App Group 收件箱的图片原子移入临时暂存目录，提供给 JS 识图流水线。
/// App Group 标识由 config plugin 写入宿主 Info.plist 的 `ClearLedgerShareAppGroup` 字段。
public class ShareIntentModule: Module {
  static let appGroupId = Bundle.main.object(forInfoDictionaryKey: "ClearLedgerShareAppGroup") as? String
  static let event = "onShareIntentReceived"
  private static let maxRawBytes = 1_500_000
  private static let maxShortSide: CGFloat = 1600
  private static let maxPixels: CGFloat = 8_000_000
  private static let jpegQuality: CGFloat = 0.85
  private static let staleMaxAge: TimeInterval = 12 * 60 * 60
  private static let directExtensions: Set<String> = ["jpg", "jpeg", "png", "webp"]

  private var isObserving = false
  private let queue = DispatchQueue(label: "expo.shareintent", qos: .userInitiated)

  public func definition() -> ModuleDefinition {
    Name("ShareIntent")

    Events(ShareIntentModule.event)

    OnCreate {
      // 冷启动不主动发事件（交由 JS 就绪后通过 getInitialSharedImages 拉取），仅清理过期暂存文件
      self.queue.async {
        self.purgeStaleStagingFiles()
      }
    }

    OnStartObserving(ShareIntentModule.event) {
      self.queue.async {
        self.isObserving = true
      }
    }

    OnStopObserving(ShareIntentModule.event) {
      self.queue.async {
        self.isObserving = false
      }
    }

    OnAppEntersForeground {
      self.notifyIfNewImages()
    }

    OnAppBecomesActive {
      self.notifyIfNewImages()
    }

    AsyncFunction("getInitialSharedImages") { (promise: Promise) in
      self.queue.async {
        let images = self.drainInboxToStaging()
        promise.resolve(images)
      }
    }

    AsyncFunction("readAsDataUrl") { (uri: String, promise: Promise) in
      self.queue.async {
        do {
          let url = try self.resolveStagingFile(uri)
          let dataUrl = try Self.encodeFileAsDataUrl(url)
          promise.resolve(dataUrl)
        } catch {
          promise.reject("ERR_READ_IMAGE", "无法读取分享的图片: \(error.localizedDescription)")
        }
      }
    }

    AsyncFunction("clearSharedImages") { (uris: [String], promise: Promise) in
      self.queue.async {
        for uri in uris {
          if let url = try? self.resolveStagingFile(uri) {
            try? FileManager.default.removeItem(at: url)
          }
        }
        promise.resolve(nil)
      }
    }
  }

  private var inboxUrl: URL? {
    guard let groupId = ShareIntentModule.appGroupId, !groupId.isEmpty,
          let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: groupId) else {
      return nil
    }
    let inbox = container.appendingPathComponent("SharedInbox", isDirectory: true)
    try? FileManager.default.createDirectory(at: inbox, withIntermediateDirectories: true)
    return inbox
  }

  private var stagingUrl: URL {
    let dir = FileManager.default.temporaryDirectory
      .appendingPathComponent("ClearLedgerSharedStaging", isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  /// 将 App Group 收件箱中的图片原子移入宿主临时暂存目录，保证拿完即空、不会跨重启重复识图
  private func drainInboxToStaging() -> [[String: Any]] {
    let fm = FileManager.default
    guard let inbox = inboxUrl,
          let files = try? fm.contentsOfDirectory(
            at: inbox,
            includingPropertiesForKeys: [.isRegularFileKey, .creationDateKey],
            options: [.skipsHiddenFiles]
          ) else {
      return []
    }

    let regularFiles = files.filter { url in
      (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true
    }.sorted { lhs, rhs in
      let dateL = (try? lhs.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast
      let dateR = (try? rhs.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast
      if dateL != dateR {
        return dateL < dateR
      }
      return lhs.lastPathComponent < rhs.lastPathComponent
    }

    let staging = stagingUrl
    var result: [[String: Any]] = []
    for file in regularFiles {
      var dest = staging.appendingPathComponent(file.lastPathComponent)
      if fm.fileExists(atPath: dest.path) {
        let ext = file.pathExtension
        let name = ext.isEmpty
          ? "share-\(UUID().uuidString)"
          : "share-\(UUID().uuidString).\(ext)"
        dest = staging.appendingPathComponent(name)
      }
      do {
        try fm.moveItem(at: file, to: dest)
      } catch {
        // 极端跨卷场景回退为拷贝后删除原文件
        do {
          try fm.copyItem(at: file, to: dest)
          try? fm.removeItem(at: file)
        } catch {
          try? fm.removeItem(at: dest)
          continue
        }
      }
      result.append([
        "uri": dest.absoluteString,
        "name": file.lastPathComponent,
        "mimeType": Self.mimeType(forExtension: dest.pathExtension)
      ])
    }
    return result
  }

  private func notifyIfNewImages() {
    queue.async {
      guard self.isObserving else { return }
      let images = self.drainInboxToStaging()
      if !images.isEmpty {
        self.sendEvent(ShareIntentModule.event, ["images": images])
      }
    }
  }

  private func purgeStaleStagingFiles() {
    let fm = FileManager.default
    let dir = stagingUrl
    guard let files = try? fm.contentsOfDirectory(
      at: dir,
      includingPropertiesForKeys: [.contentModificationDateKey],
      options: [.skipsHiddenFiles]
    ) else {
      return
    }
    let cutoff = Date().addingTimeInterval(-Self.staleMaxAge)
    for file in files {
      let modified = (try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
      if modified < cutoff {
        try? fm.removeItem(at: file)
      }
    }
  }

  /// 只允许访问宿主临时暂存目录内的文件
  private func resolveStagingFile(_ uri: String) throws -> URL {
    guard let url = URL(string: uri), url.isFileURL else {
      throw NSError(domain: "ShareIntent", code: 2, userInfo: [NSLocalizedDescriptionKey: "非法的图片路径"])
    }
    let standardized = url.standardizedFileURL.path
    let prefix = stagingUrl.standardizedFileURL.path + "/"
    guard standardized.hasPrefix(prefix) else {
      throw NSError(domain: "ShareIntent", code: 3, userInfo: [NSLocalizedDescriptionKey: "只能访问分享暂存目录内的文件"])
    }
    return url
  }

  private static func encodeFileAsDataUrl(_ url: URL) throws -> String {
    let ext = url.pathExtension.lowercased()
    let mime = mimeType(forExtension: ext)
    let fileSize = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? Int.max

    if fileSize <= maxRawBytes && directExtensions.contains(ext) {
      let data = try Data(contentsOf: url)
      return "data:\(mime);base64,\(data.base64EncodedString())"
    }

    return try autoreleasepool {
      guard let image = UIImage(contentsOfFile: url.path) else {
        let data = try Data(contentsOf: url)
        return "data:\(mime);base64,\(data.base64EncodedString())"
      }

      let pixelWidth = image.size.width * image.scale
      let pixelHeight = image.size.height * image.scale
      let minSide = min(pixelWidth, pixelHeight)
      let pixels = pixelWidth * pixelHeight
      let shortScale = minSide > maxShortSide ? maxShortSide / minSide : 1.0
      let pixelScale = pixels > maxPixels ? sqrt(maxPixels / pixels) : 1.0
      let scale = min(1.0, min(shortScale, pixelScale))

      let targetSize = CGSize(
        width: max(1, (pixelWidth * scale).rounded()),
        height: max(1, (pixelHeight * scale).rounded())
      )
      let format = UIGraphicsImageRendererFormat()
      format.scale = 1.0
      let renderer = UIGraphicsImageRenderer(size: targetSize, format: format)
      let rendered = renderer.image { _ in
        image.draw(in: CGRect(origin: .zero, size: targetSize))
      }

      guard let jpegData = rendered.jpegData(compressionQuality: jpegQuality) else {
        let data = try Data(contentsOf: url)
        return "data:\(mime);base64,\(data.base64EncodedString())"
      }
      return "data:image/jpeg;base64,\(jpegData.base64EncodedString())"
    }
  }

  private static func mimeType(forExtension ext: String) -> String {
    switch ext.lowercased() {
    case "png": return "image/png"
    case "webp": return "image/webp"
    case "gif": return "image/gif"
    case "heic", "heif": return "image/heic"
    default: return "image/jpeg"
    }
  }
}
