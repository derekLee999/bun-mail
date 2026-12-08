import { describe, expect, test } from "bun:test";
import type { BmailAccount, BmailTranslate } from "../shared/bmail.ts";
import {
  BmailError,
  bmailFileName,
  decryptBmail,
  encryptBmail,
  normalizeBmailAccount,
} from "../src/accounts/bmail.ts";
import { t } from "../src/i18n.ts";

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

const translate: BmailTranslate = {
  active: "deepseek",
  providers: [
    {
      id: "deepseek",
      protocol: "openai-chat",
      baseUrl: "https://api.deepseek.com",
      model: "deepseek-flash",
      thinking: "off",
      verified: true,
      apiKey: "sk-deepseek",
    },
    {
      id: "custom",
      protocol: "anthropic",
      baseUrl: "https://proxy.example.com",
      model: "claude-sonnet",
      thinking: "low",
      verified: false,
    },
  ],
};

/** The `BmailError` a call throws; rethrows anything else. */
function bmailError(run: () => unknown): BmailError {
  try {
    run();
  } catch (error) {
    if (error instanceof BmailError) return error;
    throw error;
  }
  throw new Error("expected a BmailError");
}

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

  test("carries the AI translation settings and keys inside the encrypted payload", () => {
    const content = encryptBmail([gmail], password, new Date(), translate);
    expect(content).not.toContain("sk-deepseek");
    expect(content).not.toContain("api.deepseek.com");
    expect(content).not.toContain("deepseek-flash");

    const decrypted = decryptBmail(content, password);
    expect(decrypted.accounts).toHaveLength(1);
    expect(decrypted.translate).toEqual(translate);
  });

  test("leaves the section out of a backup without AI translation", () => {
    expect(decryptBmail(encryptBmail([gmail], password), password).translate).toBeUndefined();
    expect(
      decryptBmail(encryptBmail([gmail], password, new Date(), null), password).translate,
    ).toBeUndefined();
  });

  test("rejects a wrong password", () => {
    const content = encryptBmail([gmail], password);
    expect(() => decryptBmail(content, "wrong password")).toThrow(BmailError);
    expect(() => decryptBmail(content, "wrong password")).toThrow("bmail.password_wrong");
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
    expect(() => decryptBmail("{}", password)).toThrow("bmail.file_invalid");
    expect(() => decryptBmail("not json", password)).toThrow("bmail.file_invalid");
    expect(() => decryptBmail("", password)).toThrow("bmail.file_empty");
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
    ).toThrow("bmail.file_version_unsupported");
  });

  test("enforces the backup password policy", () => {
    const short = bmailError(() => encryptBmail([gmail], "short"));
    expect(short.code).toBe("bmail.password_too_short");
    expect(short.params?.min).toBe(8);
    expect(() => encryptBmail([], password)).toThrow("bmail.no_accounts");
  });

  test("builds a friendly .bmail file name", () => {
    const name = bmailFileName(new Date(2026, 11, 3, 21, 19, 0));
    expect(name).toBe(t("server.backup.fileName", { date: "2026-12-03", time: "21-19" }));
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
    const email = bmailError(() =>
      normalizeBmailAccount({ email: "nope", provider: "gmail" }, 2),
    );
    expect(email.code).toBe("bmail.account_email_invalid");
    expect(email.params?.position).toBe(3);
    const provider = bmailError(() =>
      normalizeBmailAccount({ email: "x@y.com", provider: "unknown" }, 0),
    );
    expect(provider.code).toBe("bmail.account_provider_unsupported");
    expect(provider.params?.position).toBe(1);
  });

  test("requires complete custom server settings", () => {
    expect(() =>
      normalizeBmailAccount({
        email: "bob@example.com",
        provider: "imap",
        password: "secret",
      }),
    ).toThrow("bmail.account_servers_missing");
    // The specific server problem keeps its own code and field.
    const servers = bmailError(() =>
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
    );
    expect(servers.code).toBe("server.host_missing");
    expect(servers.params?.field).toBe("@providers.fields.imapHost");
  });

  test("validates Microsoft tokens", () => {
    expect(() =>
      normalizeBmailAccount({
        email: "carol@outlook.com",
        provider: "outlook",
        oauth: { accessToken: "a", refreshToken: "", expiresAt: 1 },
      }),
    ).toThrow("bmail.account_oauth_incomplete");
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
