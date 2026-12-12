import { describe, expect, test } from "bun:test";
import type { Rule } from "../shared/types.ts";
import {
  ageInDays,
  domainOf,
  isRuleComplete,
  matchesCondition,
  matchesHeadRule,
  matchesRule,
  type RuleCandidate,
} from "../shared/rules.ts";

const NOW = Date.parse("2026-03-10T12:00:00Z");

const candidate: RuleCandidate = {
  subject: "2024 年度报价单",
  from: "sales@example.com",
  fromName: "示例销售",
  to: ["me@example.com", "team@example.com"],
  cc: ["boss@example.com"],
  hasAttachment: true,
  receivedAt: "2026-03-08T12:00:00Z",
  body: "附件里是本年度的报价单，请查收。",
};

function rule(overrides: Partial<Rule> = {}): Rule {
  return {
    id: "r-1",
    accountId: "acc-1",
    name: "报价单",
    enabled: true,
    targetPath: "报价",
    keepInInbox: true,
    conditions: [],
    sortOrder: 0,
    createdAt: "2026-03-01T00:00:00Z",
    ...overrides,
  };
}

describe("rule conditions", () => {
  test("the sender is matched by address and by name", () => {
    expect(
      matchesCondition({ field: "from", value: "sales@" }, candidate, NOW),
    ).toBe(true);
    expect(
      matchesCondition({ field: "from", value: "示例销售" }, candidate, NOW),
    ).toBe(true);
    expect(
      matchesCondition({ field: "from", value: "someone@else.com" }, candidate, NOW),
    ).toBe(false);
  });

  test("the sender domain is matched exactly or as a subdomain", () => {
    expect(
      matchesCondition({ field: "fromDomain", value: "example.com" }, candidate, NOW),
    ).toBe(true);
    expect(
      matchesCondition({ field: "fromDomain", value: "@example.com" }, candidate, NOW),
    ).toBe(true);
    // Mail from a subdomain of the domain the rule names.
    expect(
      matchesCondition(
        { field: "fromDomain", value: "example.com" },
        { ...candidate, from: "sales@mail.example.com" },
        NOW,
      ),
    ).toBe(true);
    expect(
      matchesCondition({ field: "fromDomain", value: "notexample.com" }, candidate, NOW),
    ).toBe(false);
  });

  test("the subject and the body are matched by keyword", () => {
    expect(
      matchesCondition({ field: "subject", value: "报价" }, candidate, NOW),
    ).toBe(true);
    expect(
      matchesCondition({ field: "subject", value: "发票" }, candidate, NOW),
    ).toBe(false);
    expect(
      matchesCondition({ field: "body", value: "请查收" }, candidate, NOW),
    ).toBe(true);
    expect(
      matchesCondition({ field: "body", value: "付款" }, candidate, NOW),
    ).toBe(false);
  });

  test("the recipients and the copied ones are matched by address", () => {
    expect(matchesCondition({ field: "to", value: "team@" }, candidate, NOW)).toBe(true);
    expect(matchesCondition({ field: "cc", value: "boss@" }, candidate, NOW)).toBe(true);
    expect(matchesCondition({ field: "cc", value: "team@" }, candidate, NOW)).toBe(false);
  });

  test("the attachment condition answers yes or no", () => {
    expect(
      matchesCondition({ field: "hasAttachment", value: "yes" }, candidate, NOW),
    ).toBe(true);
    expect(
      matchesCondition({ field: "hasAttachment", value: "no" }, candidate, NOW),
    ).toBe(false);
    expect(
      matchesCondition({ field: "hasAttachment", value: "yes" }, { ...candidate, hasAttachment: false }, NOW),
    ).toBe(false);
  });

  test("the age condition counts the days since the mail arrived", () => {
    expect(
      matchesCondition({ field: "olderThanDays", value: "1" }, candidate, NOW),
    ).toBe(true);
    expect(
      matchesCondition({ field: "olderThanDays", value: "3" }, candidate, NOW),
    ).toBe(false);
    expect(
      matchesCondition({ field: "olderThanDays", value: "2" }, candidate, NOW),
    ).toBe(true);
  });

  test("a condition without a value constrains nothing", () => {
    expect(matchesCondition({ field: "subject", value: "  " }, candidate, NOW)).toBe(true);
  });
});

describe("rules", () => {
  test("every condition of a rule has to match", () => {
    const rules = rule({
      conditions: [
        { field: "fromDomain", value: "example.com" },
        { field: "subject", value: "报价" },
      ],
    });
    expect(matchesRule(rules, candidate, NOW)).toBe(true);
    expect(
      matchesRule(
        rule({
          conditions: [
            { field: "fromDomain", value: "example.com" },
            { field: "subject", value: "发票" },
          ],
        }),
        candidate,
        NOW,
      ),
    ).toBe(false);
  });

  test("a rule without a condition matches nothing", () => {
    expect(matchesRule(rule(), candidate, NOW)).toBe(false);
    expect(
      matchesRule(rule({ conditions: [{ field: "from", value: "" }] }), candidate, NOW),
    ).toBe(false);
  });

  test("the head of a rule leaves the body out", () => {
    const withBody = rule({
      conditions: [
        { field: "fromDomain", value: "example.com" },
        { field: "body", value: "查收" },
      ],
    });
    expect(matchesHeadRule(withBody, candidate, NOW)).toBe(true);
    expect(matchesRule(withBody, candidate, NOW)).toBe(true);
    const wrongBody = rule({
      conditions: [
        { field: "fromDomain", value: "example.com" },
        { field: "body", value: "付款" },
      ],
    });
    expect(matchesHeadRule(wrongBody, candidate, NOW)).toBe(true);
    expect(matchesRule(wrongBody, candidate, NOW)).toBe(false);
  });

  test("a rule that only looks at the body passes the head on its own", () => {
    const onlyBody = rule({ conditions: [{ field: "body", value: "查收" }] });
    expect(matchesHeadRule(onlyBody, candidate, NOW)).toBe(true);
    expect(matchesRule(onlyBody, candidate, NOW)).toBe(true);
  });

  test("a rule needs a target and a condition", () => {
    expect(
      isRuleComplete({ targetPath: "报价", conditions: [{ field: "from", value: "a" }] }),
    ).toBe(true);
    expect(isRuleComplete({ targetPath: "", conditions: [{ field: "from", value: "a" }] })).toBe(false);
    expect(isRuleComplete({ targetPath: "报价", conditions: [{ field: "from", value: "" }] })).toBe(false);
  });
});

describe("addresses and dates", () => {
  test("the domain is read from an address with or without a name", () => {
    expect(domainOf("sales@example.com")).toBe("example.com");
    expect(domainOf("示例销售 <sales@example.com>")).toBe("example.com");
    expect(domainOf("sales@example.com")).toBe("example.com");
    expect(domainOf("not-an-address")).toBe("");
  });

  test("the age of a mail counts whole days", () => {
    expect(ageInDays("2026-03-10T11:00:00Z", NOW)).toBe(0);
    expect(ageInDays("2026-03-09T12:00:00Z", NOW)).toBe(1);
    expect(ageInDays("2026-03-07T12:00:00Z", NOW)).toBe(3);
    expect(ageInDays("not a date", NOW)).toBe(0);
  });
});
