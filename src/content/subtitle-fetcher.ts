// Fetch subtitle playlists/segments in the page context (no CORS issues).
// Listens for messages from the background service worker and uses
// the page's fetch to retrieve subtitle data.

(() => {
  const TAG = "[drtv-en/fetcher]";

  // Listen for fetch requests from background
  chrome.runtime.onMessage.addListener(
    (msg: unknown, _sender, sendResponse) => {
      if (
        typeof msg !== "object" ||
        msg === null ||
        (msg as Record<string, unknown>).type !== "fetch-url" ||
        typeof (msg as Record<string, unknown>).url !== "string"
      ) {
        return;
      }
      const request = msg as { type: "fetch-url"; url: string };

      // Fetch in page context (inherits dr.dk origin, no CORS issue)
      fetch(request.url)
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
