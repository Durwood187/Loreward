//
//  ViewController.swift
//  Loreward
//
//  The app's one screen: setup steps plus the Loreward Pro purchase.
//  Pro is a one-time, non-consumable purchase (StoreKit 2). The Safari extension
//  checks it itself (see SafariWebExtensionHandler.swift); we also record it in
//  the shared App Group as a backup once that capability is turned on.
//

import UIKit
import WebKit
import StoreKit

let proProductID = "com.durwoodextensions.Loreward.pro"
let appGroupID = "group.com.durwoodextensions.Loreward"

class ViewController: UIViewController, WKNavigationDelegate, WKScriptMessageHandler {

    @IBOutlet var webView: WKWebView!

    private var product: Product?
    private var updates: Task<Void, Never>?

    override func viewDidLoad() {
        super.viewDidLoad()

        self.webView.navigationDelegate = self
        self.webView.scrollView.isScrollEnabled = true  // the welcome page is taller than a phone screen

        self.webView.configuration.userContentController.add(self, name: "controller")

        self.webView.loadFileURL(Bundle.main.url(forResource: "Main", withExtension: "html")!, allowingReadAccessTo: Bundle.main.resourceURL!)

        // Purchases can finish outside the app (Ask to Buy, another device, refunds).
        updates = Task { [weak self] in
            for await result in Transaction.updates {
                await result.unsafePayloadValue.finish()  // finish verified or not, so nothing stays stuck
                await self?.refresh()
            }
        }

        // Re-check Pro whenever the app comes back to the screen, not only at launch.
        NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            Task { await self?.refresh() }
        }
    }

    deinit { updates?.cancel() }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        Task {
            product = try? await Product.products(for: [proProductID]).first
            await refresh()
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        Task {
            switch type {
            case "buy": await buy()
            case "restore":
                show(note: "Checking your purchases…")
                try? await AppStore.sync()
                await refresh(note: "Restore finished.")
            default: break
            }
        }
    }

    // MARK: - Pro

    private func buy() async {
        show(note: "Opening the App Store…")
        if product == nil { product = try? await Product.products(for: [proProductID]).first }
        guard let product else { show(note: "The App Store isn't reachable right now. Try again in a moment."); return }
        do {
            switch try await product.purchase() {
            case .success(let result):
                switch result {
                case .verified(let transaction):
                    await transaction.finish()
                    await refresh()
                case .unverified(let transaction, let error):
                    await transaction.finish()
                    await refresh(note: "The purchase couldn't be verified (\(error.localizedDescription)). Tap Restore purchase, or try again.")
                }
            case .pending:
                show(note: "Waiting for approval. Pro unlocks as soon as it's approved.")
            case .userCancelled:
                show(note: "Purchase cancelled.")
            @unknown default:
                show(note: "The purchase didn't finish. Please try again.")
            }
        } catch {
            show(note: "The purchase didn't go through (\(error.localizedDescription)). Please try again.")
        }
    }

    /// Re-checks Pro, records it for the extension, and updates the page.
    private func refresh(note: String? = nil) async {
        var pro = false
        var problem: String?
        for await result in Transaction.currentEntitlements {
            switch result {
            case .verified(let t):
                if t.productID == proProductID, t.revocationDate == nil { pro = true }
            case .unverified(let t, let error):
                if t.productID == proProductID { problem = "Your purchase is on file but couldn't be verified (\(error.localizedDescription))." }
            }
        }
        // Fallback: the latest transaction for Pro, in case currentEntitlements comes back empty.
        var latestState = "none"
        if let latest = await Transaction.latest(for: proProductID) {
            switch latest {
            case .verified(let t):
                latestState = t.revocationDate == nil ? "verified" : "revoked"
                if t.revocationDate == nil { pro = true }
            case .unverified(_, let error):
                latestState = "unverified: \(error.localizedDescription)"
            }
        }
        var entitlementCount = 0, allCount = 0
        for await _ in Transaction.currentEntitlements { entitlementCount += 1 }
        for await _ in Transaction.all { allCount += 1 }
        let debug = "[test info] entitlements: \(entitlementCount), all: \(allCount), latest: \(latestState)"  // TODO remove before release
        UserDefaults(suiteName: appGroupID)?.set(pro, forKey: "isPro")
        show(pro: pro, note: [note ?? (pro ? nil : problem), debug].compactMap { $0 }.joined(separator: "\n"))
    }

    private func show(pro: Bool? = nil, note: String? = nil) {
        var state: [String: Any] = [:]
        if let pro { state["pro"] = pro }
        if let price = product?.displayPrice { state["price"] = price }
        if let note { state["note"] = note }
        guard let data = try? JSONSerialization.data(withJSONObject: state),
              let json = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript("setProState(\(json))")
    }
}
