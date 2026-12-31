// Fetch subtitle playlists/segments in the page context (no CORS issues).
// Listens for messages from the background service worker and uses
// the page's fetch to retrieve subtitle data.

import { isFetchUrlMessage } from "../shared/messaging.js";

(() => {
  const TAG = "[drtv-en/fetcher]";

  // Listen for fetch requests from background
  chrome.runtime.onMessage.addListener(
    (msg: unknown, _sender, sendResponse) => {
      if (!isFetchUrlMessage(msg)) return;

      // Fetch in page context (inherits dr.dk origin, no CORS issue)
      fetch(msg.url)
        .then((res) => {
          if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
          }
          return res.text();
        })
        .then(sendResponse)
        .catch((err: unknown) =>
          sendResponse({
            error: err instanceof Error ? err.message : String(err),
          }),
        );

      return true; // Keep channel open for async response
    },
  );

  console.log(TAG, "subtitle fetcher ready");
})();
