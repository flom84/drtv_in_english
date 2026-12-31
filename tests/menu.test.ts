import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

import { attachMenu } from "../src/content/menu.ts";

test("subtitle menu attaches late and follows a replaced DR control", async () => {
  const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>");
  const globals = globalThis as unknown as Record<string, unknown>;
  const names = ["window", "document", "MutationObserver", "MouseEvent"];
  const previous = new Map(names.map((name) => [name, globals[name]]));
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    MutationObserver: dom.window.MutationObserver,
    MouseEvent: dom.window.MouseEvent,
  });

  let selected = "";
  let controller: Awaited<ReturnType<typeof attachMenu>> | undefined;
  try {
    const menuPromise = attachMenu({
      initialTopPosition: true,
      onPick: (mode) => {
        selected = mode;
      },
      onTogglePosition() {},
    });

    const firstButton = dom.window.document.createElement("button");
    firstButton.setAttribute("aria-label", "Subtitles");
    dom.window.document.body.append(firstButton);
    controller = await menuPromise;

    const replacement = dom.window.document.createElement("button");
    replacement.setAttribute("aria-label", "Subtitles");
    firstButton.replaceWith(replacement);
    await new Promise((resolve) => setImmediate(resolve));

    replacement.click();
    const english = [
      ...dom.window.document.querySelectorAll<HTMLButtonElement>(
        ".drtv-en-menu button"
      ),
    ].find((button) => button.textContent === "English");
    assert.ok(english);
    english.click();
    assert.equal(selected, "english");
    await new Promise((resolve) => setTimeout(resolve, 0));
  } finally {
    controller?.destroy();
    for (const [name, value] of previous) {
      if (value === undefined) delete globals[name];
      else globals[name] = value;
    }
    dom.window.close();
  }
});
