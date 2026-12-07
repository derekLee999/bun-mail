import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Toast from "../web/src/components/Toast.tsx";

const render = (message: string | null) =>
  renderToStaticMarkup(createElement(Toast, { message, onDismiss: () => {} }));

describe("toast live region", () => {
  test("a message is announced politely", () => {
    const html = render("邮件已发送");
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('aria-atomic="true"');
    expect(html).toContain("邮件已发送");
    expect(html).not.toContain("is-empty");
  });

  test("the region stays mounted while there is no message", () => {
    const html = render(null);
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain("is-empty");
  });

  test("an open dialog leaves the region alone", () => {
    expect(render("已标记为已读")).toContain("data-modal-passthrough");
  });
});
