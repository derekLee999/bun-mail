// Matching of filing rules against a mail. The same code runs in the sidecar,
// where a rule files the mail it matched, and in the tests.

import type { MailboxRole, Rule, RuleCondition, RuleField } from "./types.ts";

/** The folders that stay where they are: inbox, sent mail and drafts. */
export const FIXED_FOLDER_ROLES: readonly MailboxRole[] = ["inbox", "sent", "drafts"];

/** Every field a rule can look at, in the order the settings page lists them. */
export const RULE_FIELDS: readonly RuleField[] = [
  "from",
  "fromDomain",
  "subject",
  "body",
  "to",
  "cc",
  "hasAttachment",
  "olderThanDays",
];

/** The mail a rule is matched against. */
export interface RuleCandidate {
  subject: string;
  /** Address of the sender. */
  from: string;
  /** Display name of the sender, if the mail carries one. */
  fromName?: string;
  to: string[];
  cc: string[];
  hasAttachment: boolean;
  /** When the mail arrived, as an ISO timestamp. */
  receivedAt: string;
  /** The body text, when it is at hand. */
  body?: string | null;
}

/** The address part of an address that may carry a display name. */
function addressOf(value: string): string {
  const match = /<([^>]+)>/.exec(value);
  return (match ? match[1] : value).trim().toLowerCase();
}

/** The domain of an address, without a leading "@". */
export function domainOf(address: string): string {
  const cleaned = addressOf(address).replace(/^mailto:/, "");
  const at = cleaned.lastIndexOf("@");
  return at < 0 ? "" : cleaned.slice(at + 1);
}

function contains(haystack: string, needle: string): boolean {
  return haystack.toLowerCase().includes(needle.toLowerCase());
}

/** How many days ago the mail arrived; a mail from today is zero days old. */
export function ageInDays(receivedAt: string, now: number = Date.now()): number {
  const time = Date.parse(receivedAt);
  if (!Number.isFinite(time)) return 0;
  return Math.max(0, Math.floor((now - time) / 86_400_000));
}

/**
 * Whether one condition holds. A condition without a value is one the user
 * has not filled in yet; it constrains nothing.
 */
export function matchesCondition(
  condition: RuleCondition,
  candidate: RuleCandidate,
  now: number = Date.now(),
): boolean {
  const value = condition.value.trim();
  if (!value) return true;
  switch (condition.field) {
    case "from": {
      const needle = value.toLowerCase();
      return (
        addressOf(candidate.from).includes(needle) ||
        (candidate.fromName ?? "").toLowerCase().includes(needle)
      );
    }
    case "fromDomain": {
      const domain = domainOf(candidate.from);
      if (!domain) return false;
      const wanted = value.toLowerCase().replace(/^@/, "");
      return domain === wanted || domain.endsWith(`.${wanted}`);
    }
    case "subject":
      return contains(candidate.subject, value);
    case "body":
      return contains(candidate.body ?? "", value);
    case "to":
      return candidate.to.some((address) => contains(address, value));
    case "cc":
      return candidate.cc.some((address) => contains(address, value));
    case "hasAttachment": {
      const wanted = value.toLowerCase();
      const wantsAttachment = wanted !== "no";
      return candidate.hasAttachment === wantsAttachment;
    }
    case "olderThanDays": {
      const days = Number(value);
      if (!Number.isFinite(days)) return true;
      return ageInDays(candidate.receivedAt, now) >= days;
    }
    default:
      return true;
  }
}

/**
 * Whether a mail matches a rule. Every condition of the rule has to match;
 * a rule without any condition matches nothing, so it never files mail by
 * accident.
 */
export function matchesRule(
  rule: Rule,
  candidate: RuleCandidate,
  now: number = Date.now(),
): boolean {
  const conditions = rule.conditions.filter((condition) => condition.value.trim());
  if (conditions.length === 0) return false;
  return conditions.every((condition) => matchesCondition(condition, candidate, now));
}

/**
 * The conditions that can be answered without the body of the mail. A rule
 * whose only condition looks at the body passes this test on its own: only
 * then is the body worth downloading.
 */
export function matchesHeadRule(
  rule: Rule,
  candidate: RuleCandidate,
  now: number = Date.now(),
): boolean {
  const conditions = rule.conditions.filter(
    (condition) => condition.field !== "body" && condition.value.trim(),
  );
  if (conditions.length === 0) return true;
  return conditions.every((condition) => matchesCondition(condition, candidate, now));
}

/** Whether a rule is ready to run: it needs a target and a condition. */
export function isRuleComplete(rule: Pick<Rule, "targetPath" | "conditions">): boolean {
  return (
    rule.targetPath.trim().length > 0 &&
    rule.conditions.some((condition) => condition.value.trim().length > 0)
  );
}
