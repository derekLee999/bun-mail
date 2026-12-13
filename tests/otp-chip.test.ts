import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OtpBar, OtpChip } from "../web/src/components/OtpChip.tsx";

const bar = (code: string, fresh: boolean) =>
  renderToStaticMarkup(createElement(OtpBar, { code, fresh, onDismiss: () => {} }));

describe("the reader's code bar", () => {
  test("shows the code, a copy button and a way to say it is wrong", () => {
    const html = bar("35VWX", true);
    expect(html).toContain("35VWX");
    expect(html).toContain('class="otp-bar-code"');
    expect(html).toContain('class="otp-bar-copy"');
    expect(html).toContain('class="otp-bar-dismiss"');
  });

  test("an expired code stays visible but says so", () => {
    const html = bar("35VWX", false);
    expect(html).toContain("35VWX");
    expect(html).toContain("otp-bar stale");
    // The note is translated, so the assertion uses the dictionary's own text.
    expect(html).toContain("已超过");
  });

  test("a fresh code carries no warning", () => {
    const html = bar("35VWX", true);
    expect(html).not.toContain("已超过");
    expect(html).not.toContain("otp-bar stale");
  });
});

describe("the list row chip", () => {
  test("is a plain element so it can live inside the row button", () => {
    const html = renderToStaticMarkup(createElement(OtpChip, { code: "482913" }));
    expect(html).toContain("482913");
    expect(html).toContain('class="otp-chip "');
    expect(html).not.toContain("<button");
  });
});
