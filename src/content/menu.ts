// Three-way Off / Dansk / English selector hooked into DR's existing
// subtitle button. Off and Dansk are driven by forwarding a synthetic
// click to DR's own button (we can't reliably toggle DR's Danish track
// from outside — see docs/extension-plan.md §4 degrade path).
//
// Sibling "EN" pill is the fallback if DR's button can't be found.

import type { SubMode } from "../shared/types.js";

const MARK = "data-drtv-en";
const BUTTON_RE = /subtitle|caption|undertekst|cc\b|sprog|language/;

/** Controls the extension menu attached to DR's subtitle UI. */
export interface MenuController {
  setSelection(mode: SubMode): void;
  setTopPosition(top: boolean): void;
  dispatchDrClick(): boolean; // returns true if a click was dispatched
  destroy(): void;
}

/** Callbacks and lifecycle options used when attaching the menu. */
export interface MenuOptions {
  onPick: (mode: SubMode) => void;
  onTogglePosition: (top: boolean) => void;
  initialTopPosition: boolean;
  signal?: AbortSignal;
}

/** State passed when opening the three-way menu. */
interface OpenMenuOptions {
  currentSelection: SubMode;
  currentTopPosition: boolean;
  onPick: (mode: SubMode) => void;
  onTogglePosition: (top: boolean) => void;
}

/** State and callbacks passed to the fallback EN pill. */
interface FallbackPillOptions {
  onPick: (mode: SubMode) => void;
  onTogglePosition: (top: boolean) => void;
  getCurrentSelection: () => SubMode;
  getCurrentTopPosition: () => boolean;
}

// Bypass flag for synthetic clicks we dispatch on DR's button. The
// capture-phase interceptor checks this and lets the event through
// unmodified so DR's own handler runs.
let bypassNext = false;

/**
 * Attach the subtitle menu to DR's existing button or a fallback pill.
 *
 * @param opts - Menu callbacks and lifecycle signal.
 * @returns Resolved menu controller.
 */
export function attachMenu(opts: MenuOptions): Promise<MenuController> {
  ensureStyles();
  return new Promise((resolve) => {
    let currentSelection: SubMode = "off";
    let currentTop = opts.initialTopPosition;
    let drButton: HTMLElement | null = null;
    let clickHandler: ((event: MouseEvent) => void) | null = null;
    let observer: MutationObserver | null = null;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
    let fallbackPill: HTMLElement | null = null;
    let settled = false;
    let destroyed = false;
    let onAbort: () => void = () => {};

    const cleanup = (): void => {
      if (destroyed) return;
      destroyed = true;
      observer?.disconnect();
      observer = null;
      if (fallbackTimer !== null) clearTimeout(fallbackTimer);
      if (drButton && clickHandler) {
        drButton.removeEventListener("click", clickHandler, true);
      }
      if (drButton?.getAttribute(MARK) === "hooked") {
        drButton.removeAttribute(MARK);
      }
      drButton = null;
      clickHandler = null;
      fallbackPill?.remove();
      fallbackPill = null;
      closeMenu();
      opts.signal?.removeEventListener("abort", onAbort);
    };

    const controller: MenuController = {
      setSelection(mode) {
        currentSelection = mode;
      },
      setTopPosition(top) {
        currentTop = top;
      },
      dispatchDrClick() {
        if (!drButton?.isConnected) return false;
        bypassNext = true;
        try {
          drButton.dispatchEvent(
            new MouseEvent("click", { bubbles: true, cancelable: true })
          );
        } finally {
          bypassNext = false;
        }
        return true;
      },
      destroy: cleanup,
    };

    const resolveController = (next: MenuController = controller): void => {
      if (settled) return;
      settled = true;
      resolve(next);
    };

    onAbort = (): void => {
      cleanup();
      resolveController(NOOP_MENU);
    };
    if (opts.signal?.aborted) {
      onAbort();
      return;
    }
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    const detachButton = (): void => {
      const hadDrButton = drButton !== null;
      if (drButton && clickHandler) {
        drButton.removeEventListener("click", clickHandler, true);
      }
      if (drButton?.getAttribute(MARK) === "hooked") {
        drButton.removeAttribute(MARK);
      }
      drButton = null;
      clickHandler = null;
      if (hadDrButton) closeMenu();
    };

    const tryAttach = (): boolean => {
      if (destroyed) return false;
      if (drButton?.isConnected && isSubtitleButton(drButton)) return true;
      detachButton();
      const btn = findSubtitleButton();
      if (!btn) return false;
      if (btn.hasAttribute(MARK) && btn.getAttribute(MARK) !== "hooked") {
        return false;
      }
      btn.setAttribute(MARK, "hooked");
      drButton = btn;
      clickHandler = (e: MouseEvent): void => {
        if (bypassNext) return; // synthetic click — let DR handle it
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        openMenu(btn, {
          currentSelection,
          currentTopPosition: currentTop,
          onPick: (mode) => {
            currentSelection = mode;
            opts.onPick(mode);
          },
          onTogglePosition: (top) => {
            currentTop = top;
            opts.onTogglePosition(top);
          },
        });
      };
      btn.addEventListener("click", clickHandler, true);
      fallbackPill?.remove();
      fallbackPill = null;
      console.log("[drtv-en/content] hooked DR subtitle button");
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      resolveController();
      return true;
    };

    observer = new MutationObserver(() => {
      tryAttach();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-label", "class"],
    });
    if (tryAttach()) return;

    fallbackTimer = setTimeout(() => {
      fallbackTimer = null;
      if (destroyed || drButton) return;
      const candidate = findSubtitleButton();
      fallbackPill = insertPill(candidate, {
        onPick: (mode) => {
          currentSelection = mode;
          opts.onPick(mode);
        },
        onTogglePosition: (top) => {
          currentTop = top;
          opts.onTogglePosition(top);
        },
        getCurrentSelection: () => currentSelection,
        getCurrentTopPosition: () => currentTop,
      });
      resolveController();
    }, 20_000);
  });
}

const NOOP_MENU: MenuController = {
  setSelection() {},
  setTopPosition() {},
  dispatchDrClick() {
    return false;
  },
  destroy() {},
};

/** Find an unhooked DR subtitle button in the page DOM. */
function findSubtitleButton(): HTMLElement | null {
  const all = document.querySelectorAll<HTMLElement>("button, [role='button']");
  for (const el of all) {
    if (el.hasAttribute(MARK) && el.getAttribute(MARK) !== "hooked") continue;
    if (isSubtitleButton(el)) return el;
  }
  return null;
}

/**
 * Test whether an element looks like DR's subtitle button.
 *
 * @param el - Candidate element.
 * @returns True when accessible label or class matches subtitle controls.
 */
function isSubtitleButton(el: HTMLElement): boolean {
  const aria = (el.getAttribute("aria-label") || "").toLowerCase();
  const rawCls: unknown = el.className;
  const cls = (
    typeof rawCls === "string" ? rawCls : String(rawCls ?? "")
  ).toLowerCase();
  return BUTTON_RE.test(`${aria} ${cls}`);
}

let openEl: HTMLElement | null = null;
/** Remove the currently open extension menu, if present. */
function closeMenu() {
  if (openEl) {
    openEl.remove();
    openEl = null;
  }
}

/**
 * Open the three-way subtitle menu below a reference element.
 *
 * @param anchor - Element used for menu positioning.
 * @param options - Current selection and callbacks.
 */
function openMenu(anchor: HTMLElement, options: OpenMenuOptions): void {
  closeMenu();
  const menu = document.createElement("div");
  menu.className = "drtv-en-menu";
  menu.setAttribute(MARK, "menu");

  for (const [key, label] of [
    ["off", "Off"],
    ["dansk", "Dansk"],
    ["english", "English"],
  ] as [SubMode, string][]) {
    const item = document.createElement("button");
    item.type = "button";
    item.textContent = label;
    item.setAttribute("aria-checked", String(key === options.currentSelection));
    item.addEventListener("click", (e) => {
      e.stopPropagation();
      options.onPick(key);
      closeMenu();
    });
    menu.appendChild(item);
  }

  const sep = document.createElement("div");
  sep.className = "drtv-en-sep";
  menu.appendChild(sep);

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "drtv-en-toggle";
  toggle.textContent = options.currentTopPosition
    ? "Move subs to bottom"
    : "Move subs to top";
  toggle.title =
    "Use this if Danish subtitles are baked into the video and overlap with the English ones";
  toggle.addEventListener("click", (e) => {
    e.stopPropagation();
    options.onTogglePosition(!options.currentTopPosition);
    closeMenu();
  });
  menu.appendChild(toggle);

  const r = anchor.getBoundingClientRect();
  menu.style.left = `${window.scrollX + r.left}px`;
  menu.style.top = `${window.scrollY + r.top - 8}px`;
  menu.style.transform = "translateY(-100%)";
  document.body.appendChild(menu);
  openEl = menu;

  setTimeout(() => {
    if (openEl !== menu) return;
    const away = (e: MouseEvent) => {
      if (!menu.contains(e.target as Node)) {
        closeMenu();
        document.removeEventListener("click", away, true);
      }
    };
    document.addEventListener("click", away, true);
  }, 0);
}

/**
 * Insert the fallback EN pill beside a control or fixed to the viewport.
 *
 * @param reference - Element to place the pill after, or null if unavailable.
 * @param options - Pill state and callbacks.
 * @returns Newly inserted pill element.
 */
function insertPill(
  reference: HTMLElement | null,
  options: FallbackPillOptions
): HTMLElement {
  const pill = document.createElement("button");
  pill.setAttribute(MARK, "pill");
  pill.textContent = "EN";
  pill.title = "DRTV in English";
  Object.assign(pill.style, {
    marginLeft: "8px",
    padding: "2px 8px",
    background: "#0a84ff",
    color: "white",
    border: "0",
    borderRadius: "999px",
    font: "600 12px system-ui, sans-serif",
    cursor: "pointer",
  });
  if (!reference) {
    Object.assign(pill.style, {
      position: "fixed",
      right: "24px",
      bottom: "24px",
      zIndex: "2147483647",
    });
  }
  pill.addEventListener("click", (e) => {
    e.stopPropagation();
    openMenu(pill, {
      currentSelection: options.getCurrentSelection(),
      currentTopPosition: options.getCurrentTopPosition(),
      onPick: options.onPick,
      onTogglePosition: options.onTogglePosition,
    });
  });
  if (reference) reference.insertAdjacentElement("afterend", pill);
  else document.body.appendChild(pill);
  return pill;
}

/** Install the menu stylesheet once per page. */
function ensureStyles() {
  if (document.getElementById("drtv-en-style")) return;
  const style = document.createElement("style");
  style.id = "drtv-en-style";
  style.textContent = `
    .drtv-en-menu {
      position: absolute;
      z-index: 2147483647;
      min-width: 140px;
      padding: 4px 0;
      background: rgba(20,20,20,0.95);
      color: white;
      border-radius: 6px;
      box-shadow: 0 4px 16px rgba(0,0,0,0.4);
      font: 500 14px system-ui, -apple-system, sans-serif;
    }
    .drtv-en-menu button {
      display: block;
      width: 100%;
      padding: 8px 14px;
      background: transparent;
      color: inherit;
      border: 0;
      text-align: left;
      cursor: pointer;
      font: inherit;
    }
    .drtv-en-menu button:hover {
      background: rgba(255,255,255,0.12);
    }
    .drtv-en-menu button[aria-checked="true"]::before {
      content: "✓ ";
    }
    .drtv-en-menu .drtv-en-sep {
      height: 1px;
      margin: 4px 0;
      background: rgba(255,255,255,0.15);
    }
    .drtv-en-menu button.drtv-en-toggle {
      font-size: 12px;
      opacity: 0.85;
    }
    .drtv-en-status {
      position: absolute;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
      z-index: 2147483647;
      padding: 14px 20px;
      background: rgba(20,20,20,0.82);
      color: white;
      font: 500 14px system-ui, -apple-system, sans-serif;
      border-radius: 10px;
      pointer-events: none;
      display: flex;
      align-items: center;
      gap: 12px;
      box-shadow: 0 6px 24px rgba(0,0,0,0.4);
    }
    .drtv-en-status .drtv-en-spinner {
      display: none;
      width: 20px;
      height: 20px;
      border-radius: 50%;
      border: 2px solid rgba(255,255,255,0.25);
      border-top-color: #fff;
      animation: drtv-en-spin 0.8s linear infinite;
    }
    .drtv-en-status.drtv-en-busy .drtv-en-spinner {
      display: inline-block;
    }
    @keyframes drtv-en-spin {
      to { transform: rotate(360deg); }
    }
  `;
  document.head.appendChild(style);
}
