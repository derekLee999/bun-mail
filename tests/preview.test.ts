import { describe, expect, test } from "bun:test";
import { extractPreview } from "../src/mime/preview.ts";

const bytes = (value: string) => Buffer.from(value, "utf8");

describe("preview extraction", () => {
  test("reads a plain text part", () => {
    const preview = extractPreview(
      bytes("Content-Type: text/plain; charset=utf-8\r\n\r\n你好，这是一封测试邮件。"),
    );
    expect(preview).toBe("你好，这是一封测试邮件。");
  });

  test("strips html", () => {
    const preview = extractPreview(
      bytes(
        'Content-Type: text/html; charset=utf-8\r\n\r\n<p>Hello <strong>world</strong></p><p>Second line</p>',
      ),
    );
    expect(preview).toBe("Hello world Second line");
  });

  test("decodes quoted-printable chinese", () => {
    const preview = extractPreview(
      bytes(
        "Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n=E4=BD=A0=E5=A5=BD=EF=BC=8C=E4=B8=96=E7=95=8C",
      ),
    );
    expect(preview).toBe("你好，世界");
  });

  test("skips a leading mime boundary and nested headers", () => {
    const preview = extractPreview(
      bytes(
        '--boundary-1\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nFirst paragraph of the newsletter.\r\n--boundary-1--',
      ),
    );
    expect(preview).toBe("First paragraph of the newsletter.");
  });

  test("skips undecodable base64", () => {
    const preview = extractPreview(
      bytes(
        "Content-Type: application/octet-stream\r\nContent-Transfer-Encoding: base64\r\n\r\nAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      ),
    );
    expect(preview).toBe("");
  });
});
