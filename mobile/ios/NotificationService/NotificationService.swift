import Foundation
import UniformTypeIdentifiers
import UserNotifications

final class NotificationService: UNNotificationServiceExtension {
  private var contentHandler: ((UNNotificationContent) -> Void)?
  private var bestAttemptContent: UNMutableNotificationContent?
  private var downloadTask: URLSessionDownloadTask?

  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    self.contentHandler = contentHandler
    let mutableContent = (request.content.mutableCopy() as? UNMutableNotificationContent)
    self.bestAttemptContent = mutableContent

    guard let bestAttemptContent = mutableContent else {
      contentHandler(request.content)
      return
    }

    guard let urlString = extractImageUrl(from: bestAttemptContent.userInfo),
          let imageUrl = URL(string: urlString),
          imageUrl.scheme?.lowercased() == "https" else {
      contentHandler(bestAttemptContent)
      return
    }

    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForRequest = 10
    config.timeoutIntervalForResource = 15
    let session = URLSession(configuration: config)

    let task = session.downloadTask(with: imageUrl) { [weak self] tempLocation, response, error in
      defer { session.finishTasksAndInvalidate() }
      guard let self = self else { return }

      if error == nil,
         let httpResponse = response as? HTTPURLResponse,
         (200...299).contains(httpResponse.statusCode),
         let tempLocation = tempLocation,
         let attachment = self.makeJpegAttachment(from: tempLocation) {
        bestAttemptContent.attachments = [attachment]
      }

      self.deliver(bestAttemptContent)
    }

    self.downloadTask = task
    task.resume()
  }

  override func serviceExtensionTimeWillExpire() {
    downloadTask?.cancel()
    downloadTask = nil
    if let bestAttemptContent = bestAttemptContent {
      deliver(bestAttemptContent)
    }
  }

  private func deliver(_ content: UNNotificationContent) {
    guard let handler = contentHandler else { return }
    contentHandler = nil
    handler(content)
  }

  private func extractImageUrl(from userInfo: [AnyHashable: Any]) -> String? {
    if let fcmOptions = userInfo["fcm_options"] as? [AnyHashable: Any],
       let image = fcmOptions["image"] as? String,
       !image.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      return image.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    if let direct = userInfo["imageUrl"] as? String,
       !direct.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      return direct.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    return nil
  }

  private func makeJpegAttachment(from downloadedUrl: URL) -> UNNotificationAttachment? {
    let fm = FileManager.default
    let targetUrl = fm.temporaryDirectory
      .appendingPathComponent("lookout-alert-\(UUID().uuidString)")
      .appendingPathExtension("jpg")
    do {
      if fm.fileExists(atPath: targetUrl.path) {
        try fm.removeItem(at: targetUrl)
      }
      try fm.moveItem(at: downloadedUrl, to: targetUrl)
      return try UNNotificationAttachment(
        identifier: "lookout-alert-image",
        url: targetUrl,
        options: [UNNotificationAttachmentOptionsTypeHintKey: UTType.jpeg.identifier]
      )
    } catch {
      return nil
    }
  }
}
