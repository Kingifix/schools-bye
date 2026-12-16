import Foundation
import QuickLook
import Tauri
import UIKit
import UserNotifications

struct OpenFileArgs: Decodable {
  let path: String
  let mime: String?
}

struct HapticArgs: Decodable {
  let kind: String
  let level: Int
}

struct TestNotifyArgs: Decodable {
  let title: String
  let text: String
}

struct NotifyItem: Decodable {
  let at: Double
  let title: String
  let text: String
}

struct ScheduleArgs: Decodable {
  let items: [NotifyItem]
}

class FileViewerPlugin: Plugin, QLPreviewControllerDataSource, UNUserNotificationCenterDelegate {
  private var previewURL: URL?
  private lazy var lightGen = UIImpactFeedbackGenerator(style: .light)
  private lazy var mediumGen = UIImpactFeedbackGenerator(style: .medium)
  private lazy var heavyGen = UIImpactFeedbackGenerator(style: .heavy)

  override init() {
    super.init()
    UNUserNotificationCenter.current().delegate = self
  }

  // Show notification banner even when the app is in the foreground (helpful for testNotify).
  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    if #available(iOS 14.0, *) {
      completionHandler([.banner, .sound, .list])
    } else {
      completionHandler([.alert, .sound])
    }
  }

  @objc public func open(_ invoke: Invoke) {
    do {
      let args = try invoke.parseArgs(OpenFileArgs.self)
      let url = URL(fileURLWithPath: args.path)
      DispatchQueue.main.async {
        guard let vc = self.manager.viewController else {
          invoke.reject("No active view controller")
          return
        }
        if QLPreviewController.canPreview(url as NSURL) {
          self.previewURL = url
          let preview = QLPreviewController()
          preview.dataSource = self
          vc.present(preview, animated: true)
          invoke.resolve()
        } else {
          self.presentShareSheet(url: url, from: vc, invoke: invoke)
        }
      }
    } catch {
      invoke.reject(error.localizedDescription)
    }
  }

  @objc public func share(_ invoke: Invoke) {
    do {
      let args = try invoke.parseArgs(OpenFileArgs.self)
      let url = URL(fileURLWithPath: args.path)
      DispatchQueue.main.async {
        guard let vc = self.manager.viewController else {
          invoke.reject("No active view controller")
          return
        }
        self.presentShareSheet(url: url, from: vc, invoke: invoke)
      }
    } catch {
      invoke.reject(error.localizedDescription)
    }
  }

  @objc public func haptic(_ invoke: Invoke) {
    do {
      let args = try invoke.parseArgs(HapticArgs.self)
      invoke.resolve()
      if args.level <= 0 {
        return
      }
      DispatchQueue.main.async {
        let gen: UIImpactFeedbackGenerator
        if args.kind == "thud" {
          gen = self.heavyGen
        } else {
          gen = args.level >= 2 ? self.mediumGen : self.lightGen
        }
        gen.impactOccurred()
        gen.prepare()
      }
    } catch {
      invoke.reject(error.localizedDescription)
    }
  }

  @objc public func askNotifications(_ invoke: Invoke) {
    UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { granted, error in
      if let error = error {
        invoke.reject(error.localizedDescription)
      } else {
        invoke.resolve(["allowed": granted])
      }
    }
  }

  @objc public func canNotify(_ invoke: Invoke) {
    UNUserNotificationCenter.current().getNotificationSettings { settings in
      let allowed = settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional
      invoke.resolve(["allowed": allowed])
    }
  }

  @objc public func openNotificationSettings(_ invoke: Invoke) {
    DispatchQueue.main.async {
      guard let url = URL(string: UIApplication.openSettingsURLString) else {
        invoke.resolve()
        return
      }
      UIApplication.shared.open(url, options: [:]) { _ in
        invoke.resolve()
      }
    }
  }

  @objc public func testNotify(_ invoke: Invoke) {
    do {
      let args = try invoke.parseArgs(TestNotifyArgs.self)
      let center = UNUserNotificationCenter.current()
      center.requestAuthorization(options: [.alert, .sound, .badge]) { granted, error in
        if let error = error {
          invoke.resolve(["status": "Ошибка: \(error.localizedDescription)"])
          return
        }
        if !granted {
          invoke.resolve(["status": "Уведомления запрещены в настройках iOS"])
          return
        }
        let content = UNMutableNotificationContent()
        content.title = args.title
        content.body = args.text
        content.sound = .default
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: 1, repeats: false)
        let req = UNNotificationRequest(identifier: "schoolsbye-test", content: content, trigger: trigger)
        center.add(req) { err in
          if let err = err {
            invoke.resolve(["status": "Ошибка: \(err.localizedDescription)"])
          } else {
            invoke.resolve(["status": "Отправлено"])
          }
        }
      }
    } catch {
      invoke.reject(error.localizedDescription)
    }
  }

  @objc public func schedule(_ invoke: Invoke) {
    do {
      let args = try invoke.parseArgs(ScheduleArgs.self)
      let center = UNUserNotificationCenter.current()
      center.removeAllPendingNotificationRequests()
      let cal = Calendar.current
      for (i, item) in args.items.enumerated() {
        let date = Date(timeIntervalSince1970: item.at / 1000.0)
        if date <= Date() { continue }
        let comps = cal.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
        let content = UNMutableNotificationContent()
        content.title = item.title
        content.body = item.text
        content.sound = .default
        let trigger = UNCalendarNotificationTrigger(dateMatching: comps, repeats: false)
        let req = UNNotificationRequest(identifier: "schoolsbye-\(i)", content: content, trigger: trigger)
        center.add(req, withCompletionHandler: nil)
      }
      invoke.resolve()
    } catch {
      invoke.reject(error.localizedDescription)
    }
  }

  @objc public func cancelAll(_ invoke: Invoke) {
    UNUserNotificationCenter.current().removeAllPendingNotificationRequests()
    invoke.resolve()
  }

  private func presentShareSheet(url: URL, from vc: UIViewController, invoke: Invoke) {
    let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
    if let popover = sheet.popoverPresentationController {
      popover.sourceView = vc.view
      popover.sourceRect = CGRect(x: vc.view.bounds.midX, y: vc.view.bounds.midY, width: 0, height: 0)
      popover.permittedArrowDirections = []
    }
    vc.present(sheet, animated: true)
    invoke.resolve()
  }

  func numberOfPreviewItems(in controller: QLPreviewController) -> Int {
    return previewURL == nil ? 0 : 1
  }

  func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
    return previewURL! as NSURL
  }
}

@_cdecl("init_plugin_file_viewer")
func initPlugin() -> Plugin {
  return FileViewerPlugin()
}
