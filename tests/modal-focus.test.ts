import { describe, expect, test } from "bun:test";
import { parseHTML } from "linkedom";
import {
  focusableWithin,
  holdBackground,
  nextTabStop,
  trapModalFocus,
} from "../web/src/lib/modal-focus.ts";

/**
 * linkedom has no focus or keyboard model, so each document gets a small
 * stand-in: `activeElement` is a plain variable and `focus()` writes to it.
 */
interface Mounted {
  document: Document;
  window: typeof globalThis & {
    HTMLElement: { prototype: { focus(): void } };
    Node: unknown;
    Element: unknown;
  };
  /** The keydown handlers the trap registered on the document, in order. */
  handlers: Array<(event: KeyboardEvent) => void>;
  byId(id: string): HTMLElement;
}

function mount(body: string): Mounted {
  const { document, window } = parseHTML(`<html><body>${body}</body></html>`) as unknown as {
    document: Document;
    window: Mounted["window"];
  };
  let active: Element | null = null;
  Object.defineProperty(document, "activeElement", { get: () => active, configurable: true });
  window.HTMLElement.prototype.focus = function (this: Element) {
    active = this;
  };

  const handlers: Mounted["handlers"] = [];
  const add = document.addEventListener.bind(document);
  const remove = document.removeEventListener.bind(document);
  document.addEventListener = ((
    type: string,
    handler: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ) => {
    if (type === "keydown" && typeof handler === "function") handlers.push(handler as never);
    else add(type, handler, options);
  }) as Document["addEventListener"];
  document.removeEventListener = ((
    type: string,
    handler: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ) => {
    if (type === "keydown" && typeof handler === "function") {
      const index = handlers.indexOf(handler as never);
      if (index !== -1) handlers.splice(index, 1);
    } else remove(type, handler, options);
  }) as Document["removeEventListener"];

  return {
    document,
    window,
    handlers,
    byId: (id) => document.getElementById(id) as unknown as HTMLElement,
  };
}

function tab(target: Element, shiftKey = false): KeyboardEvent {
  const event = {
    key: "Tab",
    shiftKey,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    target,
    defaultPrevented: false,
    preventDefault() {
      event.defaultPrevented = true;
    },
  };
  return event as unknown as KeyboardEvent;
}

const APP = `
  <div class="app">
    <button id="opener">打开</button>
    <div id="drag" class="titlebar-drag" data-modal-passthrough=""></div>
    <div id="overlay" class="modal-overlay">
      <div id="dialog" role="dialog" aria-modal="true">
        <button id="close">关闭</button>
        <input id="name">
        <button id="confirm">确定</button>
      </div>
    </div>
  </div>`;

describe("tab stops inside a dialog", () => {
  test("disabled, hidden, inert and unchecked-radio controls are not stops", () => {
    const page = mount(`
      <div id="overlay">
        <button id="first">a</button>
        <button id="disabled" disabled>b</button>
        <input id="text">
        <input id="hidden" type="hidden">
        <input id="radio-off" type="radio" name="r">
        <input id="radio-on" type="radio" name="r" checked>
        <div id="skip" tabindex="-1"></div>
        <div id="tabbable" tabindex="0"></div>
        <a id="link" href="#x">l</a>
        <div hidden><button id="in-hidden">h</button></div>
        <div inert><button id="in-inert">i</button></div>
      </div>`);
    // linkedom does not reflect the `checked` attribute onto the property.
    (page.byId("radio-on") as HTMLInputElement).checked = true;
    expect(focusableWithin(page.byId("overlay")).map((element) => element.id)).toEqual([
      "first",
      "text",
      "radio-on",
      "tabbable",
      "link",
    ]);
  });

  test("Tab wraps at both ends and is left alone in between", () => {
    const page = mount(APP);
    const overlay = page.byId("overlay");
    expect(nextTabStop(overlay, page.byId("confirm"), false)?.id).toBe("close");
    expect(nextTabStop(overlay, page.byId("close"), true)?.id).toBe("confirm");
    expect(nextTabStop(overlay, page.byId("name"), false)).toBeNull();
    expect(nextTabStop(overlay, page.byId("name"), true)).toBeNull();
  });

  test("from something that is not a stop, the nearest one in document order is taken", () => {
    const page = mount(APP);
    const overlay = page.byId("overlay");
    // The dialog itself: everything follows it, so Shift+Tab wraps to the end.
    expect(nextTabStop(overlay, page.byId("dialog"), false)?.id).toBe("close");
    expect(nextTabStop(overlay, page.byId("dialog"), true)?.id).toBe("confirm");
    // A `tabindex="-1"` element in the middle.
    const between = page.document.createElement("div");
    between.id = "between";
    between.tabIndex = -1;
    page.byId("dialog").insertBefore(between, page.byId("name"));
    expect(nextTabStop(overlay, between, false)?.id).toBe("name");
    expect(nextTabStop(overlay, between, true)?.id).toBe("close");
  });

  test("a dialog without controls has nowhere to send Tab", () => {
    const page = mount(`<div id="overlay"><p>只有文字</p></div>`);
    expect(nextTabStop(page.byId("overlay"), page.byId("overlay"), false)).toBeNull();
  });
});

describe("the background of a dialog", () => {
  test("siblings go inert, the overlay and passthrough siblings do not", () => {
    const page = mount(APP);
    const release = holdBackground(page.byId("overlay"));
    expect(page.byId("opener").hasAttribute("inert")).toBe(true);
    expect(page.byId("drag").hasAttribute("inert")).toBe(false);
    expect(page.byId("overlay").hasAttribute("inert")).toBe(false);
    release();
    expect(page.byId("opener").hasAttribute("inert")).toBe(false);
  });

  test("a sibling mounted while the dialog is open is held too", async () => {
    const page = mount(APP);
    const release = holdBackground(page.byId("overlay"));
    const late = page.document.createElement("main");
    late.id = "late";
    page.byId("overlay").parentElement!.appendChild(late);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(late.hasAttribute("inert")).toBe(true);
    release();
    expect(late.hasAttribute("inert")).toBe(false);
  });

  test("stacked dialogs hand the one below back untouched", async () => {
    const page = mount(`
      <div class="app">
        <button id="opener">打开</button>
        <div id="first" class="modal-overlay"><div role="dialog"><button>一</button></div></div>
      </div>`);
    const releaseFirst = holdBackground(page.byId("first"));

    // A second dialog opens on top: it is not background, so the first dialog
    // does not hold it.
    const second = page.document.createElement("div");
    second.id = "second";
    second.className = "modal-overlay";
    second.innerHTML = `<div role="dialog"><button>二</button></div>`;
    page.byId("first").parentElement!.appendChild(second);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(second.hasAttribute("inert")).toBe(false);

    const releaseSecond = holdBackground(second);
    expect(page.byId("first").hasAttribute("inert")).toBe(true);
    expect(second.hasAttribute("inert")).toBe(false);

    releaseSecond();
    expect(page.byId("first").hasAttribute("inert")).toBe(false);
    // The first dialog still owns the background.
    expect(page.byId("opener").hasAttribute("inert")).toBe(true);

    releaseFirst();
    expect(page.byId("opener").hasAttribute("inert")).toBe(false);
  });
});

describe("trapping focus in a dialog", () => {
  test("focus goes to the dialog when the opener is left outside", () => {
    const page = mount(APP);
    page.byId("opener").focus();
    const release = trapModalFocus(page.byId("overlay"));
    // The opener went inert with the background, so the dialog takes focus.
    expect(page.document.activeElement?.id).toBe("dialog");
    expect(page.byId("dialog").getAttribute("tabindex")).toBe("-1");
    release();
  });

  test("focus that is already inside the dialog is left where it is", () => {
    const page = mount(APP);
    page.byId("name").focus();
    const release = trapModalFocus(page.byId("overlay"));
    expect(page.document.activeElement?.id).toBe("name");
    release();
  });

  test("Tab stays inside; a keydown from outside the overlay is ignored", () => {
    const page = mount(APP);
    page.byId("opener").focus();
    const release = trapModalFocus(page.byId("overlay"));
    expect(page.handlers).toHaveLength(1);
    const onKeyDown = page.handlers[0]!;

    const wrap = tab(page.byId("confirm"));
    onKeyDown(wrap);
    expect(wrap.defaultPrevented).toBe(true);
    expect(page.document.activeElement?.id).toBe("close");

    const back = tab(page.byId("close"), true);
    onKeyDown(back);
    expect(back.defaultPrevented).toBe(true);
    expect(page.document.activeElement?.id).toBe("confirm");

    const middle = tab(page.byId("name"));
    onKeyDown(middle);
    expect(middle.defaultPrevented).toBe(false);

    const outside = tab(page.byId("opener"));
    onKeyDown(outside);
    expect(outside.defaultPrevented).toBe(false);

    release();
  });

  test("closing hands focus back to the opener", () => {
    const page = mount(APP);
    page.byId("opener").focus();
    const release = trapModalFocus(page.byId("overlay"));
    release();
    expect(page.document.activeElement?.id).toBe("opener");
    expect(page.byId("opener").hasAttribute("inert")).toBe(false);
    expect(page.handlers).toHaveLength(0);
  });

  test("a dialog whose own autoFocus already took focus returns to the opener it is given", () => {
    const page = mount(APP);
    // What React does on mount: focus the field before any effect runs.
    page.byId("name").focus();
    const release = trapModalFocus(page.byId("overlay"), page.byId("opener"));
    expect(page.document.activeElement?.id).toBe("name");
    release();
    expect(page.document.activeElement?.id).toBe("opener");
  });

  test("focus is not handed to an opener that is gone or still held", () => {
    const gone = mount(APP);
    gone.byId("opener").focus();
    const releaseGone = trapModalFocus(gone.byId("overlay"));
    gone.byId("opener").remove();
    releaseGone();
    expect(gone.document.activeElement?.id).toBe("dialog");

    const held = mount(APP);
    held.byId("opener").focus();
    const releaseHeld = trapModalFocus(held.byId("overlay"));
    // A second dialog opens on top and keeps the background inert.
    const second = held.document.createElement("div");
    second.id = "second";
    held.byId("overlay").parentElement!.appendChild(second);
    const releaseSecond = holdBackground(second);
    releaseHeld();
    expect(held.document.activeElement?.id).toBe("dialog");
    releaseSecond();
  });
});

describe("the React hook", () => {
  test("a dialog that autofocuses its own field still returns focus to the opener", async () => {
    const page = mount(`<div class="app"><div id="root"></div></div>`);
    // react-dom reads these when it is first imported, so they go up first.
    const globals = globalThis as unknown as Record<string, unknown>;
    const saved = {
      document: globals.document,
      window: globals.window,
      Node: globals.Node,
      Element: globals.Element,
      HTMLElement: globals.HTMLElement,
      IS_REACT_ACT_ENVIRONMENT: globals.IS_REACT_ACT_ENVIRONMENT,
    };
    Object.assign(globals, {
      document: page.document,
      window: page.window,
      Node: page.window.Node,
      Element: page.window.Element,
      HTMLElement: page.window.HTMLElement,
      IS_REACT_ACT_ENVIRONMENT: true,
    });

    try {
      const React = await import("react");
      const { createRoot } = await import("react-dom/client");
      const { useModalFocus } = await import("../web/src/lib/modal-focus.ts");

      function Harness({ open }: { open: boolean }) {
        const overlay = React.useRef<HTMLDivElement>(null);
        useModalFocus(overlay, open);
        return React.createElement(
          React.Fragment,
          null,
          React.createElement("button", { id: "opener" }, "打开"),
          open
            ? React.createElement(
                "div",
                { className: "modal-overlay", ref: overlay },
                React.createElement(
                  "div",
                  { role: "dialog" },
                  React.createElement("input", { id: "field", autoFocus: true }),
                  React.createElement("button", { id: "last" }, "确定"),
                ),
              )
            : null,
        );
      }

      const root = createRoot(page.document.getElementById("root") as unknown as Element);
      const render = (open: boolean) =>
        React.act(() => {
          root.render(React.createElement(Harness, { open }));
        });

      await render(false);
      page.byId("opener").focus();
      await render(true);
      expect(page.document.activeElement?.id).toBe("field");
      expect(page.byId("opener").hasAttribute("inert")).toBe(true);

      await render(false);
      expect(page.document.activeElement?.id).toBe("opener");
      expect(page.byId("opener").hasAttribute("inert")).toBe(false);

      await React.act(() => {
        root.unmount();
      });
      // Let anything React still scheduled run while the page is in place.
      await new Promise((resolve) => setTimeout(resolve, 0));
    } finally {
      Object.assign(globals, saved);
    }
  });
});
