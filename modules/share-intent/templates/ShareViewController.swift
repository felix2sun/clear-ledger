import UIKit
import UniformTypeIdentifiers

/// 系统分享面板 → "简账识图"：把分享过来的图片落盘到 App Group 收件箱，再唤起宿主 App 自动识图。
/// 模板文件，由 config plugin 在 prebuild 时写入 ios/ShareExtension/ 并替换占位符。
class ShareViewController: UIViewController {
  private static let appGroupId = "__APP_GROUP_ID__"
  private static let hostUrl = URL(string: "__HOST_URL__")!

  private let spinner = UIActivityIndicatorView(style: .large)
  private let label = UILabel()
  private var savedCount = 0

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = UIColor.systemBackground
    setupViews()

    let attachments = (extensionContext?.inputItems as? [NSExtensionItem])?.flatMap { $0.attachments ?? [] } ?? []
    let imageProviders = attachments.filter {
      $0.hasItemConformingToTypeIdentifier(UTType.image.identifier) || $0.canLoadObject(ofClass: UIImage.self)
    }

    if imageProviders.isEmpty {
      finish(message: "没有可识别的图片")
      return
    }

    // 串行处理，避免 Share Extension ~120MB 内存上限下并发解码触发 Jetsam，同时消除 savedCount 数据竞争
    saveNext(index: 0, providers: imageProviders)
  }

  private func setupViews() {
    let card = UIView()
    card.backgroundColor = UIColor.secondarySystemBackground
    card.layer.cornerRadius = 16
    card.translatesAutoresizingMaskIntoConstraints = false

    spinner.style = .large
    spinner.startAnimating()
    spinner.translatesAutoresizingMaskIntoConstraints = false

    label.text = "正在发送到简账…"
    label.font = .preferredFont(forTextStyle: .body)
    label.textAlignment = .center
    label.numberOfLines = 0
    label.translatesAutoresizingMaskIntoConstraints = false

    view.addSubview(card)
    card.addSubview(spinner)
    card.addSubview(label)
    NSLayoutConstraint.activate([
      card.centerXAnchor.constraint(equalTo: view.centerXAnchor),
      card.centerYAnchor.constraint(equalTo: view.centerYAnchor),
      card.widthAnchor.constraint(equalToConstant: 260),
      card.heightAnchor.constraint(equalToConstant: 140),
      spinner.centerXAnchor.constraint(equalTo: card.centerXAnchor),
      spinner.topAnchor.constraint(equalTo: card.topAnchor, constant: 24),
      label.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 16),
      label.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -16),
      label.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -24),
    ])
  }

  // MARK: - 串行保存图片

  private var inboxUrl: URL? {
    guard let container = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: Self.appGroupId
    ) else { return nil }
    let inbox = container.appendingPathComponent("SharedInbox", isDirectory: true)
    try? FileManager.default.createDirectory(at: inbox, withIntermediateDirectories: true)
    return inbox
  }

  private func saveNext(index: Int, providers: [NSItemProvider]) {
    if index >= providers.count {
      if savedCount == 0 {
        finish(message: "图片保存失败")
        return
      }
      label.text = "已发送 \(savedCount) 张到简账"
      openHostAndFinish()
      return
    }

    let provider = providers[index]
    saveImage(provider) { [weak self] ok in
      DispatchQueue.main.async {
        guard let self = self else { return }
        if ok {
          self.savedCount += 1
        }
        self.saveNext(index: index + 1, providers: providers)
      }
    }
  }

  private func saveImage(_ provider: NSItemProvider, completion: @escaping (Bool) -> Void) {
    guard let inbox = inboxUrl else {
      completion(false)
      return
    }

    if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
      // loadFileRepresentation 给出的临时 URL 只在回调期间有效，必须同步拷贝走
      provider.loadFileRepresentation(forTypeIdentifier: UTType.image.identifier) { [weak self] url, _ in
        guard let self = self else {
          completion(false)
          return
        }
        if let url = url, self.copyOrConvertFile(from: url, into: inbox) {
          completion(true)
          return
        }
        self.fallbackLoadUIImage(provider, into: inbox, completion: completion)
      }
      return
    }

    fallbackLoadUIImage(provider, into: inbox, completion: completion)
  }

  private func copyOrConvertFile(from url: URL, into inbox: URL) -> Bool {
    return autoreleasepool {
      let ext = url.pathExtension.lowercased()
      let needsJpegConvert = ["heic", "heif", "tif", "tiff"].contains(ext)
      let targetExt = (needsJpegConvert || ext.isEmpty) ? "jpg" : ext
      let fileName = "share-\(UUID().uuidString).\(targetExt)"
      let target = inbox.appendingPathComponent(fileName)
      do {
        // HEIC/HEIF/TIFF 等照片格式统一转成 JPEG，并同步将扩展名设为 .jpg 以匹配真实内容
        if needsJpegConvert {
          guard let image = UIImage(contentsOfFile: url.path),
                let data = image.jpegData(compressionQuality: 0.9) else {
            return false
          }
          try data.write(to: target, options: .atomic)
        } else {
          try FileManager.default.copyItem(at: url, to: target)
        }
        return true
      } catch {
        try? FileManager.default.removeItem(at: target)
        return false
      }
    }
  }

  private func fallbackLoadUIImage(
    _ provider: NSItemProvider,
    into inbox: URL,
    completion: @escaping (Bool) -> Void
  ) {
    guard provider.canLoadObject(ofClass: UIImage.self) else {
      completion(false)
      return
    }
    provider.loadObject(ofClass: UIImage.self) { object, _ in
      let ok = autoreleasepool { () -> Bool in
        guard let image = object as? UIImage,
              let data = image.jpegData(compressionQuality: 0.9) else {
          return false
        }
        let target = inbox.appendingPathComponent("share-\(UUID().uuidString).jpg")
        do {
          try data.write(to: target, options: .atomic)
          return true
        } catch {
          try? FileManager.default.removeItem(at: target)
          return false
        }
      }
      completion(ok)
    }
  }

  // MARK: - 唤起宿主

  private func openHostAndFinish() {
    let manualHint = "图片已发送到简账，请切回「简账」App 查看识别结果"
    let openOptionsSelector = NSSelectorFromString("openURL:options:completionHandler:")
    let legacyOpenSelector = NSSelectorFromString("openURL:")

    var responder: UIResponder? = self
    while let current = responder {
      if current.responds(to: openOptionsSelector) {
        typealias OpenURLOptionsIMP = @convention(c) (
          AnyObject,
          Selector,
          NSURL,
          NSDictionary,
          (@convention(block) (Bool) -> Void)?
        ) -> Void
        let imp = current.method(for: openOptionsSelector)
        let openURL = unsafeBitCast(imp, to: OpenURLOptionsIMP.self)
        openURL(current, openOptionsSelector, Self.hostUrl as NSURL, [:] as NSDictionary) { [weak self] success in
          DispatchQueue.main.async {
            guard let self = self else { return }
            if success {
              // 留出短暂窗口避免立刻 completeRequest 打断跳转
              DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
                self?.finish(message: nil)
              }
            } else {
              self.finish(message: manualHint)
            }
          }
        }
        return
      }
      responder = current.next
    }

    // 兜底旧签名 openURL:
    responder = self
    while let current = responder {
      if current.responds(to: legacyOpenSelector) {
        typealias LegacyOpenURLIMP = @convention(c) (AnyObject, Selector, NSURL) -> Bool
        let imp = current.method(for: legacyOpenSelector)
        let openURL = unsafeBitCast(imp, to: LegacyOpenURLIMP.self)
        let opened = openURL(current, legacyOpenSelector, Self.hostUrl as NSURL)
        if opened {
          DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in
            self?.finish(message: nil)
          }
        } else {
          finish(message: manualHint)
        }
        return
      }
      responder = current.next
    }

    finish(message: manualHint)
  }

  private func finish(message: String?) {
    if let message = message {
      spinner.stopAnimating()
      let alert = UIAlertController(title: "简账", message: message, preferredStyle: .alert)
      alert.addAction(UIAlertAction(title: "好", style: .default) { [weak self] _ in
        self?.extensionContext?.completeRequest(returningItems: nil)
      })
      present(alert, animated: true)
      return
    }
    extensionContext?.completeRequest(returningItems: nil)
  }
}
