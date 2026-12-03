import { describe, expect, test } from "bun:test";
import { senderNameFor } from "../shared/account.ts";

describe("account sender name", () => {
  test("uses the sender name when one is set", () => {
    expect(
      senderNameFor({
        displayName: "工作邮箱",
        senderName: "张三",
        email: "zhangsan@example.com",
      }),
    ).toBe("张三");
  });

  test("falls back to the display name when the sender name is unset", () => {
    expect(
      senderNameFor({
        displayName: "工作邮箱",
        senderName: "",
        email: "zhangsan@example.com",
      }),
    ).toBe("工作邮箱");

    expect(
      senderNameFor({
        displayName: "工作邮箱",
        senderName: "   ",
        email: "zhangsan@example.com",
      }),
    ).toBe("工作邮箱");
  });

  test("falls back to the email local part when both names are empty", () => {
    expect(
      senderNameFor({
        displayName: "",
        senderName: "",
        email: "zhangsan@example.com",
      }),
    ).toBe("zhangsan");
  });

  test("returns an empty string without an account", () => {
    expect(senderNameFor(null)).toBe("");
    expect(senderNameFor(undefined)).toBe("");
  });
});