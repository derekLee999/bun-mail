import { describe, expect, test } from "bun:test";
import { imapOptions } from "../src/imap/manager.ts";

describe("imap idle options", () => {
  test("arms auto-idle with a short delay and a restart interval", () => {
    const options = imapOptions("a@example.com", "secret", "gmail");
    expect(options.disableAutoIdle).toBe(false);
    expect(options.autoIdleDelay).toBe(1_000);
    expect(options.maxIdleTime).toBe(25 * 60_000);
    expect(options.missingIdleCommand).toBe("NOOP");
  });

  test("connection override replaces host and security settings", () => {
    const options = imapOptions("a@example.com", "secret", "gmail", {
      host: "127.0.0.1",
      port: 3143,
      secure: false,
      tls: undefined,
    });
    expect(options.host).toBe("127.0.0.1");
    expect(options.port).toBe(3143);
    expect(options.secure).toBe(false);
  });
});
