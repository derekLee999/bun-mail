import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, initDb } from "../src/db/index.ts";
import { kvSet, type MessageRow } from "../src/db/repo.ts";
import { t } from "../src/i18n.ts";
import {
  ALL_DAY_WINDOW,
  DEFAULT_NOTIFICATION_SETTINGS,
  soundWindowShape,
  isWithinSoundWindow,
  parseNotificationSettings,
  soundWindowMinutes,
  validateSoundWindow,
} from "../shared/notify.ts";
import {
  buildNewMailNotification,
  getNotificationSettings,
  NotificationSettingsError,
  saveNotificationSettings,
  shellBadgeLine,
  shellNotificationLine,
} from "../src/notifications.ts";

const dir = mkdtempSync(join(tmpdir(), "bunmail-notify-"));

beforeAll(() => {
  initDb(join(dir, "mail.db"));
});

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

const at = (hours: number, minutes = 0) => new Date(2026, 11, 5, hours, minutes);

function message(
  overrides: Partial<Pick<MessageRow, "from_name" | "from_address" | "subject" | "snippet">> = {},
): MessageRow {
  return {
    from_name: "张三",
    from_address: "zhangsan@example.com",
    subject: "项目进度",
    snippet: "本周的进度已经整理好了",
    ...overrides,
  } as unknown as MessageRow;
}

describe("sound window validation", () => {
  test("accepts any pair of clock times", () => {
    for (const window of [
      { start: "20:00", end: "03:00" },
      { start: "06:00", end: "18:00" },
      { start: "00:00", end: "00:00" },
      { start: "23:59", end: "00:00" },
    ]) {
      expect(validateSoundWindow(window)).toEqual({ ok: true, value: window });
    }
  });

  test("rejects a missing or malformed time", () => {
    for (const value of ["24:00", "8:00", "08:60", "", "08:00:00", 800, null, undefined]) {
      const result = validateSoundWindow({ start: value, end: "18:00" });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe("notify.sound_window_invalid");
    }
    expect(validateSoundWindow({ start: "08:00" }).ok).toBe(false);
    expect(validateSoundWindow(null).ok).toBe(false);
    expect(validateSoundWindow("08:00-18:00").ok).toBe(false);
  });
});

describe("sound window reading", () => {
  test("measures the distance forward from the start", () => {
    expect(soundWindowMinutes({ start: "06:00", end: "18:00" })).toBe(12 * 60);
    expect(soundWindowMinutes({ start: "20:00", end: "03:00" })).toBe(7 * 60);
    expect(soundWindowMinutes({ start: "00:00", end: "00:00" })).toBe(24 * 60);
  });

  test("classifies the pairing for the settings page", () => {
    expect(soundWindowShape({ start: "00:00", end: "00:00" })).toEqual({ kind: "all-day" });
    expect(soundWindowShape({ start: "22:00", end: "22:00" })).toEqual({ kind: "all-day" });
    expect(soundWindowShape({ start: "06:00", end: "18:00" })).toEqual({
      kind: "same-day",
      start: "06:00",
      end: "18:00",
    });
    expect(soundWindowShape({ start: "20:00", end: "03:00" })).toEqual({
      kind: "cross-day",
      start: "20:00",
      end: "03:00",
    });
    expect(soundWindowShape({ start: "", end: "18:00" })).toBeNull();
  });
});

describe("sound window membership", () => {
  test("equal times are the whole day", () => {
    for (const hours of [0, 3, 12, 23]) {
      expect(isWithinSoundWindow(at(hours, 15), { start: "08:00", end: "08:00" })).toBe(true);
    }
  });

  test("an end after the start includes the start and excludes the end", () => {
    const window = { start: "06:00", end: "18:00" };
    expect(isWithinSoundWindow(at(5, 59), window)).toBe(false);
    expect(isWithinSoundWindow(at(6, 0), window)).toBe(true);
    expect(isWithinSoundWindow(at(17, 59), window)).toBe(true);
    expect(isWithinSoundWindow(at(18, 0), window)).toBe(false);
  });

  test("an end before the start crosses midnight", () => {
    const window = { start: "20:00", end: "03:00" };
    expect(isWithinSoundWindow(at(19, 59), window)).toBe(false);
    expect(isWithinSoundWindow(at(20, 0), window)).toBe(true);
    expect(isWithinSoundWindow(at(23, 30), window)).toBe(true);
    expect(isWithinSoundWindow(at(0, 0), window)).toBe(true);
    expect(isWithinSoundWindow(at(2, 59), window)).toBe(true);
    expect(isWithinSoundWindow(at(3, 0), window)).toBe(false);
    expect(isWithinSoundWindow(at(12, 0), window)).toBe(false);
  });
});

describe("stored settings", () => {
  test("defaults to banners on, sound off, the whole day and no Dock badge", () => {
    expect(getNotificationSettings()).toEqual(DEFAULT_NOTIFICATION_SETTINGS);
    expect(DEFAULT_NOTIFICATION_SETTINGS.soundWindow).toEqual(ALL_DAY_WINDOW);
    expect(DEFAULT_NOTIFICATION_SETTINGS.dockBadge).toBe(false);
  });

  test("round-trips a saved choice", () => {
    const saved = saveNotificationSettings({
      notify: true,
      sound: true,
      soundWindow: { start: "20:00", end: "03:00" },
      dockBadge: true,
    });
    expect(saved.dockBadge).toBe(true);
    expect(getNotificationSettings()).toEqual(saved);
  });

  test("refuses an incomplete time and keeps the previous choice", () => {
    const before = getNotificationSettings();
    expect(() =>
      saveNotificationSettings({ notify: true, sound: true, soundWindow: { start: "20:00", end: "" } }),
    ).toThrow(NotificationSettingsError);
    expect(() => saveNotificationSettings({ notify: "yes", sound: true, soundWindow: ALL_DAY_WINDOW })).toThrow(
      NotificationSettingsError,
    );
    expect(getNotificationSettings()).toEqual(before);
  });

  test("falls back to the defaults for unreadable stored values", () => {
    kvSet("notifications", "{not json");
    expect(getNotificationSettings()).toEqual(DEFAULT_NOTIFICATION_SETTINGS);
    kvSet("notifications", JSON.stringify({ notify: true, sound: true, soundWindow: { start: "nope", end: "18:00" } }));
    expect(getNotificationSettings().soundWindow).toEqual(ALL_DAY_WINDOW);
  });

  test("reads a window saved by the first release", () => {
    kvSet(
      "notifications",
      JSON.stringify({ notify: true, sound: true, soundWindow: { mode: "custom", start: "02:00", end: "18:00", nextDay: false } }),
    );
    expect(getNotificationSettings().soundWindow).toEqual({ start: "02:00", end: "18:00" });
    kvSet("notifications", JSON.stringify({ notify: true, sound: true, soundWindow: { mode: "all" } }));
    expect(getNotificationSettings().soundWindow).toEqual(ALL_DAY_WINDOW);
  });
});

describe("new mail notification", () => {
  const on = { ...DEFAULT_NOTIFICATION_SETTINGS, sound: false };

  test("one message becomes sender and subject", () => {
    const result = buildNewMailNotification([message()], 1, { ...on }, at(9));
    expect(result).toEqual({
      title: "张三",
      body: "项目进度 — 本周的进度已经整理好了",
      sound: false,
    });
  });

  test("a mail that carries a code puts the code in the banner", () => {
    const result = buildNewMailNotification(
      [message({ subject: "登录验证码", snippet: "您的验证码 482913，5 分钟内有效", otp_code: "482913", otp_confidence: 3 } as never)],
      1,
      { ...on },
      at(9),
    );
    expect(result?.title).toBe("张三");
    expect(result?.body).toContain("482913");
    expect(result?.body).not.toContain("5 分钟内有效");
  });

  test("a weak guess stays out of the banner", () => {
    const result = buildNewMailNotification(
      [message({ subject: "账单", snippet: "本期账单已出，请查看详情", otp_code: "1284", otp_confidence: 1 } as never)],
      1,
      { ...on },
      at(9),
    );
    expect(result?.body).not.toContain("1284");
  });

  test("several messages become one summary", () => {
    const rows = [
      message({ from_name: "张三", subject: "项目进度" }),
      message({ from_name: null, from_address: "lisi@example.com", subject: "" }),
      message({ from_name: "王五", subject: "周报" }),
      message({ from_name: "赵六", subject: "不在前三封里" }),
    ];
    const result = buildNewMailNotification(rows, 4, { ...on }, at(9));
    // The banner is phrased in the sidecar's language, so the expectation is
    // built from the same keys instead of hard-coding one language.
    const line = (sender: string, subject: string) =>
      t("server.notify.summaryLine", { sender, subject });
    expect(result?.title).toBe(t("server.notify.newMailCount", { count: 4 }));
    expect(result?.body).toBe(
      [
        line("张三", "项目进度"),
        line("lisi@example.com", t("server.notify.noSubject")),
        line("王五", "周报"),
      ].join("\n"),
    );
  });

  test("the banner ignores the sound window while the sound honours it", () => {
    const settings = {
      ...DEFAULT_NOTIFICATION_SETTINGS,
      sound: true,
      soundWindow: { start: "20:00", end: "03:00" },
    };
    const outside = buildNewMailNotification([message()], 1, { ...settings }, at(12));
    expect(outside).toEqual({ title: "张三", body: "项目进度 — 本周的进度已经整理好了", sound: false });
    const inside = buildNewMailNotification([message()], 1, { ...settings }, at(21));
    expect(inside?.sound).toBe(true);
  });

  test("sound only, banner only and nothing at all", () => {
    const settings = {
      ...DEFAULT_NOTIFICATION_SETTINGS,
      notify: false,
      sound: true,
      soundWindow: { start: "06:00", end: "18:00" },
    };
    expect(buildNewMailNotification([message()], 1, { ...settings }, at(9))).toEqual({ sound: true });
    expect(buildNewMailNotification([message()], 1, { ...settings }, at(22))).toBeNull();
    expect(
      buildNewMailNotification([message()], 1, { ...DEFAULT_NOTIFICATION_SETTINGS, notify: false }, at(9)),
    ).toBeNull();
  });
});

describe("shell request lines", () => {
  test("a notification is one prefixed JSON line", () => {
    const line = shellNotificationLine({ title: "张三", body: "项目进度", sound: true });
    expect(line.endsWith("\n")).toBe(true);
    expect(line.split("\n")).toHaveLength(2);
    const [prefix] = line.trimEnd().split(" ", 1);
    expect(prefix).toBe("@@BUNMAIL-NOTIFY");
    expect(JSON.parse(line.slice(prefix.length + 1))).toEqual({ title: "张三", body: "项目进度", sound: true });
  });

  test("the Dock badge is one prefixed JSON line", () => {
    const line = shellBadgeLine(12);
    expect(line).toBe('@@BUNMAIL-BADGE {"count":12}\n');
    expect(shellBadgeLine(0)).toBe('@@BUNMAIL-BADGE {"count":0}\n');
  });
});

describe("lenient parsing", () => {
  test("keeps valid fields and replaces an invalid window", () => {
    expect(parseNotificationSettings({ notify: false, sound: true, soundWindow: { start: "20:00", end: "21:00" } })).toEqual({
      notify: false,
      sound: true,
      soundWindow: { start: "20:00", end: "21:00" },
      dockBadge: false,
    });
    expect(parseNotificationSettings({ soundWindow: { mode: "all" } }).soundWindow).toEqual(ALL_DAY_WINDOW);
    expect(parseNotificationSettings("nope")).toEqual(DEFAULT_NOTIFICATION_SETTINGS);
    expect(parseNotificationSettings({})).toEqual(DEFAULT_NOTIFICATION_SETTINGS);
  });

  test("the Dock badge only turns on for an explicit true", () => {
    expect(parseNotificationSettings({ dockBadge: true }).dockBadge).toBe(true);
    for (const value of [false, "true", 1, null, undefined]) {
      expect(parseNotificationSettings({ dockBadge: value }).dockBadge).toBe(false);
    }
  });
});
