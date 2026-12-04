import { describe, expect, test } from "bun:test";
import type { BmailAccount } from "../shared/bmail.ts";
import {
  BmailError,
  bmailFileName,
  decryptBmail,
  encryptBmail,
  normalizeBmailAccount,
} from "../src/accounts/bmail.ts";

const password = "correct horse battery staple";

const gmail: BmailAccount = {
  email: "alice@gmail.com",
  displayName: "Alice",
  senderName: "Alice Chen",
  provider: "gmail",
  password: "abcd efgh ijkl mnop",
  color: "#30a46c",
};

const custom: BmailAccount = {
  email: "bob@example.com",
  displayName: "Bob",
  senderName: "",
  provider: "imap",
  servers: {
    imapHost: "imap.example.com",
    imapPort: 993,
    imapSecure: true,
    imapStartTLS: false,
    imapUser: "bob@example.com",
    smtpHost: "smtp.example.com",
    smtpPort: 465,
    smtpSecure: true,
    smtpStartTLS: false,
    smtpUser: "bob@example.com",
  },
  password: "smtp secret",
};

const outlook: BmailAccount = {
  email: "carol@outlook.com",
  displayName: "Carol",
  senderName: "Carol Wu",
  provider: "outlook",
  oauth: {
    accessToken: "access-token",
    refreshToken: "refresh-token",
    expiresAt: Date.now() + 3_600_000,
    scope: "offline_access",
    tokenType: "Bearer",
  },
};

describe("bmail backup format", () => {
  test("round-trips accounts and credentials without leaking them in the envelope", () => {
    const content = encryptBmail([gmail, custom, outlook], password);
    expect(content).not.toContain("alice@gmail.com");
    expect(content).not.toContain(gmail.password!);
    expect(content).not.toContain(outlook.oauth!.refreshToken);

    const envelope = JSON.parse(content) as Record<string, unknown>;
    expect(envelope.format).toBe("bmail");
    expect(envelope.version).toBe(1);

    const decrypted = decryptBmail(content, password);
    expect(decrypted.accounts).toHaveLength(3);
    expect(decrypted.createdAt).toBeString();

    const restored = decrypted.accounts.map((account) => normalizeBmailAccount(account));
    expect(restored[0]).toMatchObject({
      email: "alice@gmail.com",
      displayName: "Alice",
      senderName: "Alice Chen",
      provider: "gmail",
      password: "abcd efgh ijkl mnop",
    });
    expect(restored[1].servers).toMatchObject({
      imapHost: "imap.example.com",
      imapPort: 993,
      imapSecure: true,
      smtpHost: "smtp.example.com",
      smtpPort: 465,
    });
    expect(restored[2].oauth).toMatchObject({
      accessToken: "access-token",
      refreshToken: "refresh-token",
    });
  });

  test("rejects a wrong password", () => {
    const content = encryptBmail([gmail], password);
    expect(() => decryptBmail(content, "wrong password")).toThrow(BmailError);
    expect(() => decryptBmail(content, "wrong password")).toThrow(
      "密码错误或备份文件已损坏",
    );
  });

  test("rejects tampered ciphertext and tags", () => {
    const content = encryptBmail([gmail], password);
    const envelope = JSON.parse(content) as {
      data: string;
      cipher: { tag: string };
    };
    const data = Buffer.from(envelope.data, "base64");
    data[data.length - 1] ^= 0x01;
    envelope.data = data.toString("base64");
    expect(() => decryptBmail(JSON.stringify(envelope), password)).toThrow(BmailError);

    const other = JSON.parse(encryptBmail([gmail], password)) as {
      cipher: { tag: string };
    };
    const tag = Buffer.from(other.cipher.tag, "base64");
    tag[0] ^= 0x80;
    other.cipher.tag = tag.toString("base64");
    expect(() => decryptBmail(JSON.stringify(other), password)).toThrow(BmailError);
  });

  test("rejects files that are not bmail containers", () => {
    expect(() => decryptBmail("{}", password)).toThrow("不是有效的 .bmail 备份文件");
    expect(() => decryptBmail("not json", password)).toThrow(
      "不是有效的 .bmail 备份文件",
    );
    expect(() => decryptBmail("", password)).toThrow("备份文件内容为空");
    expect(() =>
      decryptBmail(
        JSON.stringify({
          format: "bmail",
          version: 99,
          kdf: {},
          cipher: {},
          data: "AA==",
        }),
        password,
      ),
    ).toThrow("版本不受支持");
  });

  test("enforces the backup password policy", () => {
    expect(() => encryptBmail([gmail], "short")).toThrow("至少需要 8 个字符");
    expect(() => encryptBmail([], password)).toThrow("没有可导出的账号");
  });

  test("builds a friendly .bmail file name", () => {
    const name = bmailFileName(new Date(2026, 11, 3, 21, 19, 0));
    expect(name).toBe("Bun Mail 账号备份 2026-12-03 21-19.bmail");
    expect(name.endsWith(".bmail")).toBe(true);
  });
});

describe("bmail account normalization", () => {
  test("trims names and lowercases the address", () => {
    const account = normalizeBmailAccount({
      email: "  DAVE@Example.COM ",
      displayName: "  Dave  ",
      senderName: " Dave Lee ",
      provider: "icloud",
      password: "app password",
    });
    expect(account.email).toBe("dave@example.com");
    expect(account.displayName).toBe("Dave");
    expect(account.senderName).toBe("Dave Lee");
    expect(account.servers).toBeUndefined();
  });

  test("rejects invalid addresses and providers with the account position", () => {
    expect(() =>
      normalizeBmailAccount({ email: "nope", provider: "gmail" }, 2),
    ).toThrow("第 3 个账号：邮箱地址无效");
    expect(() =>
      normalizeBmailAccount({ email: "x@y.com", provider: "unknown" }, 0),
    ).toThrow("第 1 个账号：不支持的邮箱服务商");
  });

  test("requires complete custom server settings", () => {
    expect(() =>
      normalizeBmailAccount({
        email: "bob@example.com",
        provider: "imap",
        password: "secret",
      }),
    ).toThrow("自定义邮箱缺少服务器设置");
    expect(() =>
      normalizeBmailAccount({
        email: "bob@example.com",
        provider: "imap",
        servers: {
          imapHost: "",
          imapPort: 993,
          imapSecure: true,
          imapStartTLS: false,
          smtpHost: "smtp.example.com",
          smtpPort: 465,
          smtpSecure: true,
          smtpStartTLS: false,
        },
      }),
    ).toThrow("服务器设置无效");
  });

  test("validates Microsoft tokens", () => {
    expect(() =>
      normalizeBmailAccount({
        email: "carol@outlook.com",
        provider: "outlook",
        oauth: { accessToken: "a", refreshToken: "", expiresAt: 1 },
      }),
    ).toThrow("Microsoft 登录信息不完整");
  });

  test("drops credentials that do not belong to the provider", () => {
    const account = normalizeBmailAccount({
      email: "alice@gmail.com",
      provider: "gmail",
      oauth: { accessToken: "a", refreshToken: "r", expiresAt: 1 },
    });
    expect(account.oauth).toBeUndefined();
    expect(account.password).toBeUndefined();
  });
});
