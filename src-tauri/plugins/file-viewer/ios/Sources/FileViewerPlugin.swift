import Foundation
import QuickLook
import Tauri
import UIKit

struct OpenFileArgs: Decodable {
  let path: String
  let mime: String?
}

class FileViewerPlugin: Plugin, QLPreviewControllerDataSource {
  private var previewURL: URL?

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
