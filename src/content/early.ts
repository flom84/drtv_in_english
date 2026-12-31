// Runs at document_start in the isolated content-script world. Its only
// job is to bridge the page-world sniffer (content/inject.ts, which runs
// in the MAIN world) to the background service worker: it listens for
// the window messages inject.ts posts and relays subtitle URLs via
// chrome.runtime.sendMessage.
//
// Why this split:
//   - The MAIN-world script can wrap the page's fetch()/XHR but has no
//     access to chrome.runtime.
//   - This isolated-world script has chrome.runtime but can't see the
//     page's fetch()/XHR.
//   - DR's `script-src 'self' …` CSP blocks injecting an inline patch
//     from here (it's blocked in Chrome), so the patch must be a
//     declared MAIN-world content script instead.

import { isVttUrlMessage } from "../shared/messaging.js";

(() => {
  const TAG = "[drtv-en/early]";
  let bridgeStopped = false;

  /**
   * Stop relaying page messages after runtime messaging becomes unavailable.
   *
   * @param error - Runtime messaging error.
   */
  const stopBridge = (error: unknown): void => {
    if (bridgeStopped) return;
    bridgeStopped = true;
    window.removeEventListener("message", onPageMessage);
    console.warn(TAG, "runtime messaging unavailable; stopping bridge", error);
  };

  /**
   * Relay validated page-world VTT URL messages to the background.
   *
   * @param e - Window message event.
   */
  const onPageMessage = (e: MessageEvent): void => {
    if (bridgeStopped) return;
    if (e.source !== window) return;
    if (!isVttUrlMessage(e.data)) return;
    try {
      chrome.runtime
        .sendMessage({
          source: "drtv-en",
          type: "vtt-url",
          url: e.data.url,
        })
        .catch(() => {
          // Background may be asleep at document_start; the next call wakes it.
        });
    } catch (error) {
      stopBridge(error);
    }
  };

  window.addEventListener("message", onPageMessage);
  console.log(TAG, "page-world bridge installed");
})();
