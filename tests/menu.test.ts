import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

import { attachMenu } from "../src/content/menu.ts";

test("menu remains available when the DR subtitle control is missing", async () => {
  const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>");
  const globals = globalThis as unknown as Record<string, unknown>;
  const names = ["window", "document", "MutationObserver", "MouseEvent", "setTimeout"];
  const previous = new Map(names.map((name) => [name, globals[name]]));
  const timers: TimerHandler[] = [];
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    MutationObserver: dom.window.MutationObserver,
    MouseEvent: dom.window.MouseEvent,
    setTimeout: (callback: TimerHandler) => {
      timers.push(callback);
      return timers.length;
    },
  });

  let controller: Awaited<ReturnType<typeof attachMenu>> | undefined;
  try {
    const menuPromise = attachMenu({
      initialTopPosition: true,
      onPick() {},
      onTogglePosition() {},
    });

    const fallback = timers[0];
    assert.equal(typeof fallback, "function");
    if (typeof fallback !== "function") throw new Error("fallback timer missing");
    fallback();
    controller = await menuPromise;

    const pill = dom.window.document.querySelector<HTMLButtonElement>(
      '[data-drtv-en="pill"]'
    );
    assert.ok(pill);
    pill.click();
    await new Promise((resolve) => setImmediate(resolve));

    const labels = [
      ...dom.window.document.querySelectorAll(".drtv-en-menu button"),
    ].map((button) => button.textContent);
    assert.deepEqual(labels.slice(0, 3), ["Off", "Dansk", "English"]);

    const drButton = dom.window.document.createElement("button");
    drButton.setAttribute("aria-label", "Subtitles");
    dom.window.document.body.append(drButton);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(dom.window.document.querySelector('[data-drtv-en="pill"]'), null);
    drButton.click();
    assert.ok(dom.window.document.querySelector(".drtv-en-menu"));
  } finally {
    controller?.destroy();
    for (const [name, value] of previous) {
      if (value === undefined) delete globals[name];
      else globals[name] = value;
    }
    dom.window.close();
  }
});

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
