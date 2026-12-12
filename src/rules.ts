// Filing rules: they file the mail of an account on its own, by sender,
// domain, subject, body, recipient, attachment or age. The rules live in the
// local database next to the account; the mail they file is moved or copied
// on the server, so a rule always names a real folder of its account.

import type { ErrorParams } from "../shared/errors.ts";
import { RULE_FIELDS } from "../shared/rules.ts";
import type { Rule, RuleCondition, RuleField } from "../shared/types.ts";
import { getDb } from "./db/index.ts";
import { kvGet, kvSet, listMailboxRows } from "./db/repo.ts";
import { AppError } from "./errors.ts";

export const MAX_RULES = 50;
export const MAX_RULE_NAME_LENGTH = 100;
export const MAX_RULE_CONDITIONS = 10;
export const MAX_RULE_VALUE_LENGTH = 200;

/**
 * Invalid input or a missing row. The status is the one the routes answer
 * with: 400 for the create / update routes, 404 for the delete route.
 */
const RULE_CURSOR_KEY = "rule.cursor";

export class RuleError extends AppError {
  constructor(code: string, params?: ErrorParams, status = 400) {
    super(code, params, status);
    this.name = "RuleError";
  }
}

interface RuleRow {
  id: string;
  account_id: string;
  name: string;
  enabled: number;
  target_path: string;
  keep_in_inbox: number;
  conditions_json: string;
  sort_order: number;
  created_at: string;
}

function parseConditions(raw: string): RuleCondition[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is RuleCondition =>
          Boolean(item) &&
          typeof item === "object" &&
          RULE_FIELDS.includes((item as RuleCondition).field) &&
          typeof (item as RuleCondition).value === "string",
      )
      .map((item) => ({ field: item.field, value: item.value }));
  } catch {
    return [];
  }
}

function toRule(row: RuleRow): Rule {
  return {
    id: row.id,
    accountId: row.account_id,
    name: row.name,
    enabled: Boolean(row.enabled),
    targetPath: row.target_path,
    keepInInbox: Boolean(row.keep_in_inbox),
    conditions: parseConditions(row.conditions_json),
    sortOrder: row.sort_order,
    createdAt: row.created_at,
  };
}

export function listRules(accountId: string): Rule[] {
  const rows = getDb()
    .query(
      "SELECT id, account_id, name, enabled, target_path, keep_in_inbox, conditions_json, sort_order, created_at FROM rule WHERE account_id = ? ORDER BY sort_order, created_at",
    )
    .all(accountId) as RuleRow[];
  return rows.map(toRule);
}

export function getRule(id: string): Rule | null {
  const row = getDb()
    .query(
      "SELECT id, account_id, name, enabled, target_path, keep_in_inbox, conditions_json, sort_order, created_at FROM rule WHERE id = ?",
    )
    .get(id) as RuleRow | null;
  return row ? toRule(row) : null;
}

function normalizeName(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (name.length > MAX_RULE_NAME_LENGTH) {
    throw new RuleError("rule.name_too_long", { max: MAX_RULE_NAME_LENGTH });
  }
  return name;
}

/**
 * The folder the mail goes to. It has to be a folder of the account on the
 * server: a rule that names a folder that is not there would file mail
 * nowhere.
 */
function normalizeTarget(accountId: string, value: unknown): string {
  const path = typeof value === "string" ? value.trim() : "";
  if (!path) throw new RuleError("rule.target_required");
  const boxes = listMailboxRows(accountId);
  const exact =
    boxes.find((box) => box.path === path) ??
    boxes.find((box) => box.path.toLowerCase() === path.toLowerCase());
  if (!exact) throw new RuleError("rule.target_not_found", { name: path });
  return exact.path;
}

function normalizeConditions(value: unknown): RuleCondition[] {
  if (!Array.isArray(value)) throw new RuleError("rule.conditions_invalid");
  if (value.length > MAX_RULE_CONDITIONS) {
    throw new RuleError("rule.conditions_too_many", { max: MAX_RULE_CONDITIONS });
  }
  const conditions: RuleCondition[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") {
      throw new RuleError("rule.conditions_invalid");
    }
    const { field, value: text } = item as Partial<RuleCondition>;
    if (typeof field !== "string" || !RULE_FIELDS.includes(field as RuleField)) {
      throw new RuleError("rule.condition_field_invalid");
    }
    const condition = typeof text === "string" ? text.trim() : "";
    if (condition.length > MAX_RULE_VALUE_LENGTH) {
      throw new RuleError("rule.condition_value_too_long", {
        max: MAX_RULE_VALUE_LENGTH,
      });
    }
    conditions.push({ field: field as RuleField, value: condition });
  }
  if (!conditions.some((condition) => condition.value)) {
    throw new RuleError("rule.conditions_required");
  }
  return conditions;
}

export interface RuleInput {
  name?: unknown;
  enabled?: unknown;
  targetPath?: unknown;
  keepInInbox?: unknown;
  conditions?: unknown;
}

export function createRule(accountId: string, input: RuleInput): Rule {
  const account = typeof accountId === "string" ? accountId.trim() : "";
  if (!account) throw new RuleError("accounts.not_found");
  const db = getDb();
  const count = db.query("SELECT COUNT(*) AS value FROM rule").get() as {
    value: number;
  };
  if (count.value >= MAX_RULES) {
    throw new RuleError("rule.limit_reached", { max: MAX_RULES });
  }
  const name = normalizeName(input.name);
  const targetPath = normalizeTarget(account, input.targetPath);
  const conditions = normalizeConditions(input.conditions);
  const enabled = input.enabled === undefined ? true : Boolean(input.enabled);
  const keepInInbox =
    input.keepInInbox === undefined ? true : Boolean(input.keepInInbox);
  const order = db.query("SELECT COALESCE(MAX(sort_order), -1) AS value FROM rule").get() as {
    value: number;
  };
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  try {
    db.query(
      "INSERT INTO rule (id, account_id, name, enabled, target_path, keep_in_inbox, conditions_json, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      id,
      account,
      name,
      enabled ? 1 : 0,
      targetPath,
      keepInInbox ? 1 : 0,
      JSON.stringify(conditions),
      order.value + 1,
      now,
    );
  } catch (error) {
    // The only expected failure is the account foreign key.
    if (error instanceof Error && /FOREIGN KEY/i.test(error.message)) {
      throw new RuleError("accounts.not_found");
    }
    throw error;
  }
  return {
    id,
    accountId: account,
    name,
    enabled,
    targetPath,
    keepInInbox,
    conditions,
    sortOrder: order.value + 1,
    createdAt: now,
  };
}

export function updateRule(id: string, input: RuleInput): Rule {
  const existing = getRule(id);
  // PATCH has always answered 400 for a missing rule.
  if (!existing) throw new RuleError("rule.not_found");
  const name = input.name === undefined ? existing.name : normalizeName(input.name);
  const targetPath =
    input.targetPath === undefined
      ? existing.targetPath
      : normalizeTarget(existing.accountId, input.targetPath);
  const conditions =
    input.conditions === undefined
      ? existing.conditions
      : normalizeConditions(input.conditions);
  const enabled = input.enabled === undefined ? existing.enabled : Boolean(input.enabled);
  const keepInInbox =
    input.keepInInbox === undefined ? existing.keepInInbox : Boolean(input.keepInInbox);
  getDb()
    .query(
      "UPDATE rule SET name = ?, enabled = ?, target_path = ?, keep_in_inbox = ?, conditions_json = ? WHERE id = ?",
    )
    .run(
      name,
      enabled ? 1 : 0,
      targetPath,
      keepInInbox ? 1 : 0,
      JSON.stringify(conditions),
      id,
    );
  return { ...existing, name, enabled, targetPath, keepInInbox, conditions };
}

export function deleteRule(id: string): void {
  const result = getDb().query("DELETE FROM rule WHERE id = ?").run(id);
  if (result.changes === 0) throw new RuleError("rule.not_found", undefined, 404);
}

/**
 * The id of the last inbox message the rules of an account looked at. Mail
 * below it has been seen; mail above it is new. The cursor keeps the rules
 * from looking at the same mail again after a sync that fetched more mail
 * than one batch holds.
 */
export function ruleCursor(accountId: string): number {
  const value = Number(kvGet(`${RULE_CURSOR_KEY}.${accountId}`));
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function setRuleCursor(accountId: string, id: number): void {
  if (!Number.isFinite(id) || id < 0) return;
  kvSet(`${RULE_CURSOR_KEY}.${accountId}`, String(Math.round(id)));
}

/**
 * Follows a folder that was moved on the server: the rules that file into it
 * keep filing into it, and the rules that file into a folder below it follow
 * that folder too.
 */
export function retargetRules(
  accountId: string,
  fromPrefix: string,
  toPrefix: string,
  delimiter: string,
): void {
  const db = getDb();
  const rows = db
    .query("SELECT id, target_path FROM rule WHERE account_id = ?")
    .all(accountId) as Array<{ id: string; target_path: string }>;
  const update = db.query("UPDATE rule SET target_path = ? WHERE id = ?");
  for (const row of rows) {
    const path = row.target_path;
    if (path !== fromPrefix && !path.startsWith(fromPrefix + delimiter)) continue;
    update.run(toPrefix + path.slice(fromPrefix.length), row.id);
  }
}
