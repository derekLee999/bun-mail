import { describe, expect, test } from "bun:test";
import { createServer, type Socket } from "node:net";
import {
  buildMessage,
  encodeHeaderValue,
  htmlToText,
  parseRecipientList,
} from "../src/smtp/mime.ts";
import { sendSmtp, SmtpError } from "../src/smtp/client.ts";
import { parseMessage } from "../src/mime/parse.ts";

const PNG_1PX =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

describe("outgoing addresses", () => {
  test("parses, dedupes and rejects comma separated recipients", () => {
    const result = parseRecipientList("A@example.com, b@example.com; a@example.com\nnot-an-email");
    expect(result.valid).toEqual(["a@example.com", "b@example.com"]);
    expect(result.invalid).toEqual(["not-an-email"]);
  });

  test("extracts the address from a display-name form", () => {
    const result = parseRecipientList("张三 <zhangsan@example.com>");
    expect(result.valid).toEqual(["zhangsan@example.com"]);
    expect(result.invalid).toEqual([]);
  });
});

describe("outgoing mime", () => {
  test("builds a parseable utf-8 message with reply headers", async () => {
    const built = buildMessage({
      from: { name: "张三", address: "zhangsan@gmail.com" },
      to: ["alice@example.com"],
      cc: ["bob@example.com"],
      bcc: ["secret@example.com"],
      subject: "你好，世界 —— 这是一封很长的中文测试主题，用来检查编码字的分段是否正确。",
      html: "<p>你好，<strong>世界</strong>！</p>",
      text: "你好，世界！",
      inReplyTo: "<parent@example.com>",
      references: ["<root@example.com>", "<parent@example.com>"],
      date: new Date("2026-12-02T08:00:00Z"),
    });

    expect(built.raw).toContain("Subject: =?UTF-8?B?");
    expect(built.raw).toContain("From: =?UTF-8?B?");
    // Bcc belongs in the SMTP envelope, never in the message headers.
    expect(built.raw.toLowerCase()).not.toContain("\r\nbcc:");
    expect(built.envelope).toEqual([
      "alice@example.com",
      "bob@example.com",
      "secret@example.com",
    ]);

    const parsed = await parseMessage(built.raw);
    expect(parsed.subject).toBe(
      "你好，世界 —— 这是一封很长的中文测试主题，用来检查编码字的分段是否正确。",
    );
    expect(parsed.from[0]).toEqual({ name: "张三", address: "zhangsan@gmail.com" });
    expect(parsed.to[0]?.address).toBe("alice@example.com");
    expect(parsed.cc[0]?.address).toBe("bob@example.com");
    expect(parsed.inReplyTo).toBe("<parent@example.com>");
    expect(parsed.references).toEqual(["<root@example.com>", "<parent@example.com>"]);
    expect(parsed.html).toContain("<strong>世界</strong>");
    expect(parsed.text).toContain("你好，世界！");
  });

  test("nests related images and attachments in the right multipart tree", async () => {
    const built = buildMessage({
      from: { name: "Bun Mail", address: "me@example.com" },
      to: ["you@example.com"],
      subject: "inline image",
      html: `<p>看这张图</p><img src="data:image/png;base64,${PNG_1PX}" alt="one">`,
      attachments: [
        {
          filename: "报告.pdf",
          mimeType: "application/pdf",
          size: 4,
          dataBase64: Buffer.from("%PDF").toString("base64"),
        },
      ],
      date: new Date("2026-12-02T08:00:00Z"),
    });

    expect(built.raw).toContain("multipart/mixed");
    expect(built.raw).toContain("multipart/related");
    expect(built.raw).toContain("multipart/alternative");
    expect(built.raw).not.toContain("data:image/png;base64");
    expect(built.raw).toContain("filename*=UTF-8''");

    const parsed = await parseMessage(built.raw);
    expect(parsed.html).toContain("cid:");
    expect(parsed.attachments).toHaveLength(2);
    const inline = parsed.attachments.find((attachment) => attachment.isInline);
    const file = parsed.attachments.find((attachment) => !attachment.isInline);
    expect(inline?.mimeType).toBe("image/png");
    expect(inline?.content.byteLength).toBeGreaterThan(0);
    expect(file?.filename).toBe("报告.pdf");
    expect(Buffer.from(file!.content).toString("utf8")).toBe("%PDF");
  });

  test("falls back to text when no html is provided", async () => {
    const built = buildMessage({
      from: { address: "me@example.com" },
      to: ["you@example.com"],
      subject: "plain",
      text: "第一行\n第二行",
      date: new Date("2026-12-02T08:00:00Z"),
    });
    const parsed = await parseMessage(built.raw);
    expect(parsed.html).toBeNull();
    expect(parsed.text?.trim()).toBe("第一行\n第二行");
  });

  test("encodes header values without breaking surrogate pairs", () => {
    const subject = "😀".repeat(60) + " 中文主题";
    const encoded = encodeHeaderValue(subject);
    const words = encoded.split("\r\n ").map((word) => word.trim());
    const decoded = words
      .map((word) => {
        const match = word.match(/^=\?UTF-8\?B\?(.*)\?=$/);
        return match ? Buffer.from(match[1], "base64").toString("utf8") : word;
      })
      .join("");
    expect(decoded).toBe(subject);
  });

  test("converts html to readable plain text", () => {
    const text = htmlToText(
      "<p>你好<br>世界</p><ul><li>第一项</li><li>第二项</li></ul><blockquote>引用</blockquote>",
    );
    expect(text).toContain("你好\n世界");
    expect(text).toContain("• 第一项");
    expect(text).toContain("引用");
  });
});

interface FakeSmtp {
  port: number;
  close: () => Promise<void>;
  commands: string[];
  data: string;
}

function startFakeSmtp(options?: {
  authCode?: number;
  rcptCode?: number;
}): FakeSmtp {
  const commands: string[] = [];
  let data = "";
  let server: ReturnType<typeof createServer>;
  const sockets = new Set<Socket>();

  const ready = new Promise<void>((resolve) => {
    server = createServer((socket) => {
      sockets.add(socket);
      socket.setEncoding("utf8");
      let buffer = "";
      let mode: "command" | "data" = "command";
      let authStep = 0;
      socket.write("220 fake.smtp ESMTP\r\n");

      const flush = () => {
        while (true) {
          if (mode === "data") {
            const end = buffer.indexOf("\r\n.\r\n");
            if (end < 0) return;
            data = buffer.slice(0, end);
            buffer = buffer.slice(end + 5);
            mode = "command";
            socket.write("250 2.0.0 queued\r\n");
            continue;
          }
          const newline = buffer.indexOf("\r\n");
          if (newline < 0) return;
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 2);
          commands.push(line);
          if (/^EHLO /i.test(line)) {
            socket.write("250-fake.smtp\r\n250-AUTH LOGIN PLAIN\r\n250 SIZE 104857600\r\n");
          } else if (/^AUTH LOGIN/i.test(line)) {
            authStep = 1;
            socket.write("334 VXNlcm5hbWU6\r\n");
          } else if (authStep === 1) {
            authStep = 2;
            socket.write("334 UGFzc3dvcmQ6\r\n");
          } else if (authStep === 2) {
            authStep = 0;
            if (options?.authCode && options.authCode !== 235) {
              socket.write(`${options.authCode} 5.7.8 authentication failed\r\n`);
            } else {
              socket.write("235 2.7.0 accepted\r\n");
            }
          } else if (/^MAIL FROM:/i.test(line)) {
            socket.write("250 sender ok\r\n");
          } else if (/^RCPT TO:/i.test(line)) {
            const code = options?.rcptCode ?? 250;
            socket.write(`${code} ${code === 250 ? "recipient ok" : "mailbox unavailable"}\r\n`);
          } else if (/^DATA/i.test(line)) {
            mode = "data";
            socket.write("354 end with <CRLF>.<CRLF>\r\n");
          } else if (/^QUIT/i.test(line)) {
            socket.write("221 bye\r\n");
          } else if (/^RSET/i.test(line)) {
            socket.write("250 reset\r\n");
          } else {
            socket.write("250 ok\r\n");
          }
        }
      };

      socket.on("data", (chunk) => {
        buffer += chunk;
        flush();
      });
      socket.on("close", () => sockets.delete(socket));
      socket.on("error", () => sockets.delete(socket));
    });
    server.listen(0, "127.0.0.1", () => resolve());
  });

  return {
    get port() {
      const address = server.address();
      return typeof address === "object" && address ? address.port : 0;
    },
    get commands() {
      return commands;
    },
    get data() {
      return data;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  } as FakeSmtp & { port: number; commands: string[]; data: string };
}

describe("smtp client", () => {
  test("authenticates, sends, and dot-stuffs the message", async () => {
    const fake = startFakeSmtp();
    // Wait for listen: startFakeSmtp creates the server lazily, so the port
    // is only valid after the first microtask of the helper.
    await new Promise((resolve) => setTimeout(resolve, 10));
    try {
      const result = await sendSmtp({
        host: "127.0.0.1",
        port: fake.port,
        secure: false,
        auth: { user: "me@example.com", pass: "app-password" },
        envelopeFrom: "me@example.com",
        recipients: ["you@example.com"],
        message: "Subject: test\r\n\r\n.leading dot\r\n..two dots\r\nbody",
        timeoutMs: 3000,
      });
      expect(result.accepted).toEqual(["you@example.com"]);
      expect(fake.commands[0]).toMatch(/^EHLO /);
      expect(fake.commands).toContain("MAIL FROM:<me@example.com>");
      expect(fake.commands).toContain("RCPT TO:<you@example.com>");
      expect(fake.data).toContain("..leading dot");
      expect(fake.data).toContain("...two dots");
      expect(fake.data).toContain("body");
    } finally {
      await fake.close();
    }
  });

  test("sends a built html message with an attachment over smtp", async () => {
    const built = buildMessage({
      from: { name: "Bun Mail", address: "me@example.com" },
      to: ["you@example.com"],
      subject: "发送链路测试",
      html: "<p>你好，<strong>世界</strong></p>",
      text: "你好，世界",
      attachments: [
        {
          filename: "report.txt",
          mimeType: "text/plain",
          size: 5,
          dataBase64: Buffer.from("hello").toString("base64"),
        },
      ],
      date: new Date("2026-12-02T08:00:00Z"),
    });
    const fake = startFakeSmtp();
    await new Promise((resolve) => setTimeout(resolve, 10));
    try {
      const result = await sendSmtp({
        host: "127.0.0.1",
        port: fake.port,
        secure: false,
        auth: { user: "me@example.com", pass: "pw" },
        envelopeFrom: "me@example.com",
        recipients: built.envelope,
        message: built.raw,
        timeoutMs: 3000,
      });
      expect(result.accepted).toEqual(["you@example.com"]);
      const parsed = await parseMessage(fake.data);
      expect(parsed.subject).toBe("发送链路测试");
      expect(parsed.html).toContain("<strong>世界</strong>");
      expect(parsed.attachments[0]?.filename).toBe("report.txt");
      expect(Buffer.from(parsed.attachments[0]!.content).toString("utf8")).toBe("hello");
    } finally {
      await fake.close();
    }
  });

  test("maps an authentication rejection to a useful error", async () => {
    const fake = startFakeSmtp({ authCode: 535 });
    await new Promise((resolve) => setTimeout(resolve, 10));
    try {
      await expect(
        sendSmtp({
          host: "127.0.0.1",
          port: fake.port,
          secure: false,
          auth: { user: "me@example.com", pass: "wrong" },
          envelopeFrom: "me@example.com",
          recipients: ["you@example.com"],
          message: "Subject: test\r\n\r\nbody",
          timeoutMs: 3000,
        }),
      ).rejects.toThrow("smtp.auth_failed");
    } finally {
      await fake.close();
    }
  });

  test("reports rejected recipients without sending DATA", async () => {
    const fake = startFakeSmtp({ rcptCode: 550 });
    await new Promise((resolve) => setTimeout(resolve, 10));
    try {
      let caught: unknown;
      try {
        await sendSmtp({
          host: "127.0.0.1",
          port: fake.port,
          secure: false,
          auth: { user: "me@example.com", pass: "pw" },
          envelopeFrom: "me@example.com",
          recipients: ["missing@example.com"],
          message: "Subject: test\r\n\r\nbody",
          timeoutMs: 3000,
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(SmtpError);
      expect((caught as SmtpError).code).toBe("smtp.recipients_rejected");
      expect(String((caught as SmtpError).params?.addresses)).toContain("missing@example.com");
      expect(fake.commands.some((command) => /^DATA/i.test(command))).toBe(false);
    } finally {
      await fake.close();
    }
  });
});

describe("smtp oauth", () => {
  test("encodes the XOAUTH2 bearer token", async () => {
    const { xoauth2Token } = await import("../src/smtp/client.ts");
    const token = xoauth2Token("a@outlook.com", "access-token");
    expect(Buffer.from(token, "base64").toString("utf8")).toBe(
      "user=a@outlook.com\u0001auth=Bearer access-token\u0001\u0001",
    );
  });
});
