import { describe, expect, test } from "bun:test";
import { parseMessage } from "../src/mime/parse.ts";

const raw = `From: =?UTF-8?B?5byg5LiJ?= <zhangsan@example.com>
To: me@example.com
Cc: cc@example.com
Subject: =?UTF-8?B?5L2g5aW977yM5LiW55WM?=
Date: Wed, 01 Jan 2026 10:00:00 +0800
Message-ID: <hello@example.com>
In-Reply-To: <parent@example.com>
References: <root@example.com> <parent@example.com>
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="boundary-1"

--boundary-1
Content-Type: text/plain; charset=utf-8
Content-Transfer-Encoding: 8bit

你好，世界。
这是一封测试邮件。
--boundary-1
Content-Type: application/pdf; name="report.pdf"
Content-Disposition: attachment; filename="report.pdf"
Content-Transfer-Encoding: base64

JVBERi0xLjQKJSVFT0YK
--boundary-1--
`;

describe("mime parser", () => {
  test("parses headers, text and attachments", async () => {
    const parsed = await parseMessage(raw);
    expect(parsed.subject).toBe("你好，世界");
    expect(parsed.from[0]?.address).toBe("zhangsan@example.com");
    expect(parsed.to[0]?.address).toBe("me@example.com");
    expect(parsed.cc[0]?.address).toBe("cc@example.com");
    expect(parsed.messageId).toBe("<hello@example.com>");
    expect(parsed.inReplyTo).toBe("<parent@example.com>");
    expect(parsed.references).toContain("<root@example.com>");
    expect(parsed.text).toContain("你好，世界");
    expect(parsed.snippet.length).toBeGreaterThan(0);
    expect(parsed.attachments.length).toBe(1);
    expect(parsed.attachments[0].filename).toBe("report.pdf");
    expect(parsed.attachments[0].mimeType).toBe("application/pdf");
    expect(parsed.attachments[0].size).toBeGreaterThan(0);
  });
});