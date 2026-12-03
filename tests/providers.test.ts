import { describe, expect, test } from "bun:test";
import {
  PROVIDERS,
  PROVIDER_ORDER,
  detectProvider,
  normalizeCustomServers,
  parseServerSettings,
  providerPreset,
  resolveServers,
  ServerSettingsError,
} from "../shared/providers.ts";

describe("provider presets", () => {
  test("detects the built-in providers and falls back to custom IMAP", () => {
    expect(detectProvider("a@gmail.com")).toBe("gmail");
    expect(detectProvider("a@googlemail.com")).toBe("gmail");
    expect(detectProvider("a@outlook.com")).toBe("outlook");
    expect(detectProvider("a@hotmail.com")).toBe("outlook");
    expect(detectProvider("a@live.com")).toBe("outlook");
    expect(detectProvider("a@icloud.com")).toBe("icloud");
    expect(detectProvider("a@me.com")).toBe("icloud");
    expect(detectProvider("a@qq.com")).toBe("qq");
    expect(detectProvider("a@foxmail.com")).toBe("qq");
    expect(detectProvider("a@163.com")).toBe("163");
    expect(detectProvider("a@126.com")).toBe("163");
    expect(detectProvider("a@fastmail.com")).toBe("imap");
    expect(detectProvider("not-an-address")).toBeNull();
  });

  test("preset providers use encrypted IMAP on port 993", () => {
    for (const id of PROVIDER_ORDER) {
      const preset = PROVIDERS[id];
      if (preset.auth === "custom") continue;
      expect(preset.port).toBe(993);
      expect(preset.secure).toBe(true);
      expect(preset.host.length).toBeGreaterThan(0);
    }
    expect(providerPreset("gmail").host).toBe("imap.gmail.com");
    expect(providerPreset("outlook").host).toBe("outlook.office365.com");
    expect(providerPreset("icloud").host).toBe("imap.mail.me.com");
    expect(providerPreset("qq").host).toBe("imap.qq.com");
    expect(providerPreset("163").host).toBe("imap.163.com");
  });

  test("legacy providers keep implicit TLS SMTP on 465", () => {
    for (const id of ["gmail", "qq", "163"] as const) {
      const preset = PROVIDERS[id];
      expect(preset.smtpPort).toBe(465);
      expect(preset.smtpSecure).toBe(true);
      expect(preset.smtpStartTLS).toBeFalsy();
      expect(preset.smtpHost.startsWith("smtp.")).toBe(true);
    }
  });

  test("Outlook and iCloud upgrade SMTP with STARTTLS on 587", () => {
    for (const id of ["outlook", "icloud"] as const) {
      const preset = PROVIDERS[id];
      expect(preset.smtpPort).toBe(587);
      expect(preset.smtpSecure).toBe(false);
      expect(preset.smtpStartTLS).toBe(true);
    }
    expect(providerPreset("outlook").smtpHost).toBe("smtp.office365.com");
    expect(providerPreset("icloud").smtpHost).toBe("smtp.mail.me.com");
  });

  test("ships auth guidance with official https links", () => {
    for (const id of PROVIDER_ORDER) {
      const preset = PROVIDERS[id];
      expect(preset.authHint.length).toBeGreaterThan(0);
      expect(preset.help.length).toBeGreaterThan(0);
      if (preset.auth === "custom") {
        expect(preset.steps).toHaveLength(0);
        continue;
      }
      expect(preset.steps).toHaveLength(2);
      for (const step of preset.steps) {
        expect(step.text.length).toBeGreaterThan(0);
        expect(step.action.length).toBeGreaterThan(0);
        expect(step.url.startsWith("https://")).toBe(true);
      }
    }
  });

  test("custom provider has no fixed endpoints", () => {
    const custom = providerPreset("imap");
    expect(custom.auth).toBe("custom");
    expect(custom.host).toBe("");
    expect(custom.smtpHost).toBe("");
  });
});

describe("server settings", () => {
  test("resolves presets to the provider endpoints and email user", () => {
    const servers = resolveServers("icloud", "a@icloud.com");
    expect(servers.imapHost).toBe("imap.mail.me.com");
    expect(servers.imapSecure).toBe(true);
    expect(servers.smtpPort).toBe(587);
    expect(servers.smtpStartTLS).toBe(true);
    expect(servers.imapUser).toBe("a@icloud.com");
    expect(servers.smtpUser).toBe("a@icloud.com");
  });

  test("normalizes custom server security modes and ports", () => {
    const servers = normalizeCustomServers(
      {
        imapHost: "imap.example.com",
        imapPort: 143,
        imapSecurity: "starttls",
        smtpHost: "smtp.example.com",
        smtpPort: 465,
        smtpSecurity: "tls",
        username: "login@example.com",
      },
      "a@example.com",
    );
    expect(servers.imapSecure).toBe(false);
    expect(servers.imapStartTLS).toBe(true);
    expect(servers.smtpSecure).toBe(true);
    expect(servers.smtpStartTLS).toBe(false);
    expect(servers.imapUser).toBe("login@example.com");
    expect(servers.smtpUser).toBe("login@example.com");
  });

  test("defaults the custom username to the account email", () => {
    const servers = normalizeCustomServers(
      {
        imapHost: "imap.example.com",
        imapPort: "993",
        imapSecurity: "tls",
        smtpHost: "smtp.example.com",
        smtpPort: "587",
        smtpSecurity: "starttls",
      },
      "a@example.com",
    );
    expect(servers.imapUser).toBe("a@example.com");
    expect(servers.smtpUser).toBe("a@example.com");
  });

  test("rejects malformed hosts and ports", () => {
    expect(() =>
      normalizeCustomServers(
        {
          imapHost: "https://imap.example.com",
          imapPort: 993,
          imapSecurity: "tls",
          smtpHost: "smtp.example.com",
          smtpPort: 587,
          smtpSecurity: "starttls",
        },
        "a@example.com",
      ),
    ).toThrow(ServerSettingsError);
    expect(() =>
      normalizeCustomServers(
        {
          imapHost: "imap.example.com",
          imapPort: 70000,
          imapSecurity: "tls",
          smtpHost: "smtp.example.com",
          smtpPort: 587,
          smtpSecurity: "starttls",
        },
        "a@example.com",
      ),
    ).toThrow(ServerSettingsError);
    expect(() =>
      normalizeCustomServers(
        {
          imapHost: "",
          imapPort: 993,
          imapSecurity: "tls",
          smtpHost: "smtp.example.com",
          smtpPort: 587,
          smtpSecurity: "starttls",
        },
        "a@example.com",
      ),
    ).toThrow(ServerSettingsError);
  });

  test("persisted custom servers round-trip through servers_json", () => {
    const servers = normalizeCustomServers(
      {
        imapHost: "imap.example.com",
        imapPort: 993,
        imapSecurity: "tls",
        smtpHost: "smtp.example.com",
        smtpPort: 587,
        smtpSecurity: "starttls",
      },
      "a@example.com",
    );
    expect(parseServerSettings(JSON.stringify(servers))).toEqual(servers);
    expect(parseServerSettings("not json")).toBeNull();
    expect(parseServerSettings("{}")).toBeNull();
  });
});