import { describe, expect, test } from "bun:test";
import { PROVIDERS, detectProvider, providerPreset } from "../shared/providers.ts";

describe("provider presets", () => {
  test("detects the three supported providers", () => {
    expect(detectProvider("a@gmail.com")).toBe("gmail");
    expect(detectProvider("a@googlemail.com")).toBe("gmail");
    expect(detectProvider("a@qq.com")).toBe("qq");
    expect(detectProvider("a@foxmail.com")).toBe("qq");
    expect(detectProvider("a@163.com")).toBe("163");
    expect(detectProvider("a@126.com")).toBe("163");
    expect(detectProvider("a@fastmail.com")).toBeNull();
  });

  test("uses TLS IMAP on port 993", () => {
    for (const preset of Object.values(PROVIDERS)) {
      expect(preset.port).toBe(993);
      expect(preset.secure).toBe(true);
      expect(preset.host.startsWith("imap.")).toBe(true);
    }
    expect(providerPreset("gmail").host).toBe("imap.gmail.com");
    expect(providerPreset("qq").host).toBe("imap.qq.com");
    expect(providerPreset("163").host).toBe("imap.163.com");
  });

  test("ships auth guidance with official https links", () => {
    for (const preset of Object.values(PROVIDERS)) {
      expect(preset.authHint.length).toBeGreaterThan(0);
      expect(preset.steps).toHaveLength(2);
      for (const step of preset.steps) {
        expect(step.text.length).toBeGreaterThan(0);
        expect(step.action.length).toBeGreaterThan(0);
        expect(step.url.startsWith("https://")).toBe(true);
      }
    }
  });

  test("uses implicit TLS SMTP on port 465", () => {
    for (const preset of Object.values(PROVIDERS)) {
      expect(preset.smtpPort).toBe(465);
      expect(preset.smtpSecure).toBe(true);
      expect(preset.smtpHost.startsWith("smtp.")).toBe(true);
    }
    expect(providerPreset("gmail").smtpHost).toBe("smtp.gmail.com");
    expect(providerPreset("qq").smtpHost).toBe("smtp.qq.com");
    expect(providerPreset("163").smtpHost).toBe("smtp.163.com");
  });
});