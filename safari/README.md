# Locoloader for iPhone Safari

This is an iOS Safari Web Extension port of the Chrome extension, targeting Safari 26 or later (including iPhone 17). It extends **www.locoloader.com**; it is not a replacement for Locoloader’s extraction service.

## Install on your iPhone

You need a Mac with full Xcode installed, the iOS SDK, and Apple signing configured for device testing. A ZIP of JavaScript cannot be installed directly as an iPhone Safari extension. Apple requires a signed containing iOS app.

From a checkout of this repository on your Mac, with Node.js 22 or later:

```sh
sh scripts/package-safari.sh com.yourname.Locoloader
```

Use your own unique bundle identifier. The script stages the Safari resources in `dist/safari` and uses Apple’s `safari-web-extension-packager` (or its older name, `safari-web-extension-converter`) to generate an iOS containing app and extension in `safari/Locoloader`.

1. Open the generated `.xcodeproj` in Xcode.
2. In **Signing & Capabilities**, choose your Apple development team for **both** the iOS app and its extension. Fix any signing issues Xcode reports.
3. Choose the iOS app scheme, connect your iPhone, select it as the run destination, and press **Run**. Follow Xcode’s device pairing and Developer Mode prompts if shown. You can also build for an iOS simulator without device signing.
4. On your iPhone, open **Settings → Apps → Safari → Extensions → Locoloader** and enable the extension.
5. Allow website access to **www.locoloader.com** and the source/media websites you want to use. Extraction or playback across multiple sites requires access to each involved domain. You can choose **All Websites** if that matches your intended use.
6. Open or reload **https://www.locoloader.com/** in Safari. An already-open page must reload before it detects the newly enabled extension.

For distributing to other devices without Xcode, archive and sign the generated app for TestFlight/App Store using your Apple Developer account. No signed IPA or TestFlight release is produced by this repository’s JavaScript build.

## Saving files

Tap Download or Download All in Locoloader. The extension opens a save queue:

1. Tap **Open file**. Safari opens the remote file with its download headers. Use the Download prompt, or **Share → Save to Files** if Safari displays the media instead.
2. Return to the save queue and tap **I saved this file**.
3. Repeat for each file. Raw playlists have a direct **Save file** link.

Safari does not expose the WebExtensions `downloads` API. Consequently, the extension cannot silently save batches, create download folders, cancel Safari transfers, or verify when a Safari download finishes. Queue progress reflects your explicit confirmation. A suggested album folder is displayed; choose the folder in Files. **End queue** stops the queue, not transfers already started in Safari. Large remote media is handed directly to Safari instead of buffering an entire video into iPhone memory. Downloading an M3U8 saves the playlist; it does not merge its media segments into an MP4.

Queue state lives in extension session storage and survives background-page suspension and tab switching. Keep the queue tab open while saving. Closing it ends the queue; quitting Safari or restarting the device can expire session state. The extension handles one queue at a time.

## Player and extraction

- Remote HLS uses native Safari playback first, retaining inline video, system fullscreen controls and AirPlay. Autoplay restrictions show a **Play** button instead of failing silently.
- If Safari rejects a raw HLS Blob playlist, the player can fall back to the bundled hls.js using Managed Media Source when available. Raw playlists need usable media URLs; source-site CORS policies, DRM, codec support and expired URLs can still prevent playback.
- Reloading a player tab preserves its preview session. Closing it removes the stored source.
- Both loaded-page and document-start extraction use the page execution world, with the isolated-world relay for early results. Errors return an extraction result rather than leaving the website waiting forever.
- Safari rejects DNR `tabIds`, so header rules are scoped to supplied URL filters or the exact media/page URL, with ownership retained for cleanup. Safari may apply a URL-scoped rule to another tab requesting that same URL while the job is open. Rules are removed when the owning tab closes or a saved file is confirmed.
- iOS can suspend browser/background activity. Very long extractions, sources that require denied website permissions, and source-site restrictions still need a real-device check. This extension cannot change Locoloader’s server or third-party website behavior.

## Build and verify

```sh
npm ci
npm run check
npm test
npm run build
npx playwright install --with-deps webkit chromium
npm run test:webkit
```

The test suite covers Safari-shaped extension API mocks, header cleanup after a background restart, queue confirmations, page-message origin validation, native-HLS selection, autoplay restrictions, repeat extraction, failure responses, and layouts at 402×874, 874×402 and 320×568 CSS pixels. A separate smoke test loads the actual unpacked extension in Chromium to catch Chrome regressions.

Playwright WebKit tests run the web UI and the bridge with mocked extension APIs; they do **not** install a Safari extension or validate Safari’s actual extension APIs, codecs, AirPlay, iOS signing, or device downloads. The macOS CI job generates the Xcode project and builds it unsigned for the simulator. Passing that build does not replace device testing.

Before calling the iPhone release verified, run this checklist on your physical iPhone 17:

- Enable/disable the extension and reload Locoloader; verify detection and permissions.
- Extract a normal page and a document-start source, then cancel an extraction and retry.
- Save one file, a raw playlist, and a multi-file queue to Files; switch tabs midway and confirm progress.
- Deny source-site access and verify the error is recoverable after granting it.
- Preview MP4, remote HLS and a raw HLS playlist; test Play, seek, rotate, fullscreen, AirPlay, reload and returning from the background.
- Check a large file, an expired link, interrupted connectivity and Private Browsing if used.

## Why the marker says “firefox”

The live Locoloader site supports two transports: Chrome’s external runtime messaging, and a `window.postMessage` transport it names `firefox`. iOS Safari cannot use the former. The Safari build uses the latter protocol and adds `data-extension-browser="safari"` for accurate platform identification. It does not spoof Safari’s user agent or inject a fake `chrome.runtime`. Version 1.9.0 also satisfies the live site’s current transport version gates.

## Apple references

- [Packaging a web extension for Safari](https://developer.apple.com/documentation/safariservices/packaging-a-web-extension-for-safari)
- [Running your Safari web extension](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension)
- [Assessing browser compatibility](https://developer.apple.com/documentation/safariservices/assessing-your-safari-web-extension-s-browser-compatibility)
- [Blocking content and Safari header-rule permissions](https://developer.apple.com/documentation/safariservices/blocking-content-with-your-safari-web-extension)
