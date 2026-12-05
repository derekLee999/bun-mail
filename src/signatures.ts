// Signature storage: one global list of signatures plus a per-account choice
// for new mail and for replies/forwards. The list lives in its own table; the
// per-account choice is a row that is cleared automatically when either the
// account or the referenced signature is deleted.

import type {
  Signature,
  SignatureDefault,
  SignatureKind,
  SignatureState,
} from "../shared/types.ts";
import { getDb } from "./db/index.ts";
import { kvGet, kvSet } from "./db/repo.ts";

export const MAX_SIGNATURES = 50;
export const MAX_SIGNATURE_NAME_LENGTH = 100;
export const MAX_SIGNATURE_HTML_LENGTH = 20_000;

const BELOW_QUOTE_KEY = "signature.belowQuote";

/** Invalid input or a missing row; the API turns it into a 400. */
export class SignatureError extends Error {}

interface SignatureRow {
  id: string;
  name: string;
  html: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

function toSignature(row: SignatureRow): Signature {
  return { id: row.id, name: row.name, html: row.html };
}

function normalizeName(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) throw new SignatureError("请填写签名名称");
  if (name.length > MAX_SIGNATURE_NAME_LENGTH) {
    throw new SignatureError(`签名名称不能超过 ${MAX_SIGNATURE_NAME_LENGTH} 个字符`);
  }
  return name;
}

function normalizeHtml(value: unknown): string {
  const html = typeof value === "string" ? value.trim() : "";
  if (html.length > MAX_SIGNATURE_HTML_LENGTH) {
    throw new SignatureError(`签名内容不能超过 ${MAX_SIGNATURE_HTML_LENGTH} 个字符`);
  }
  return html;
}

export function listSignatures(): Signature[] {
  const rows = getDb()
    .query(
      "SELECT id, name, html, sort_order, created_at, updated_at FROM signature ORDER BY sort_order, created_at",
    )
    .all() as SignatureRow[];
  return rows.map(toSignature);
}

export function getSignature(id: string): Signature | null {
  const row = getDb()
    .query(
      "SELECT id, name, html, sort_order, created_at, updated_at FROM signature WHERE id = ?",
    )
    .get(id) as SignatureRow | null;
  return row ? toSignature(row) : null;
}

export function createSignature(input: { name?: unknown; html?: unknown }): Signature {
  const name = normalizeName(input.name);
  const html = normalizeHtml(input.html);
  const db = getDb();
  const count = db.query("SELECT COUNT(*) AS value FROM signature").get() as {
    value: number;
  };
  if (count.value >= MAX_SIGNATURES) {
    throw new SignatureError(`最多只能保存 ${MAX_SIGNATURES} 个签名`);
  }
  const order = db.query("SELECT COALESCE(MAX(sort_order), -1) AS value FROM signature").get() as {
    value: number;
  };
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.query(
    "INSERT INTO signature (id, name, html, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(id, name, html, order.value + 1, now, now);
  return { id, name, html };
}

export function updateSignature(
  id: string,
  input: { name?: unknown; html?: unknown },
): Signature {
  const existing = getSignature(id);
  if (!existing) throw new SignatureError("签名不存在");
  const name = input.name === undefined ? existing.name : normalizeName(input.name);
  const html = input.html === undefined ? existing.html : normalizeHtml(input.html);
  getDb()
    .query("UPDATE signature SET name = ?, html = ?, updated_at = ? WHERE id = ?")
    .run(name, html, new Date().toISOString(), id);
  return { id, name, html };
}

export function deleteSignature(id: string): void {
  const result = getDb().query("DELETE FROM signature WHERE id = ?").run(id);
  if (result.changes === 0) throw new SignatureError("签名不存在");
}

export function listSignatureDefaults(): Record<string, SignatureDefault> {
  const rows = getDb()
    .query("SELECT account_id, new_signature_id, reply_signature_id FROM account_signature")
    .all() as Array<{
    account_id: string;
    new_signature_id: string | null;
    reply_signature_id: string | null;
  }>;
  const defaults: Record<string, SignatureDefault> = {};
  for (const row of rows) {
    defaults[row.account_id] = {
      new: row.new_signature_id,
      reply: row.reply_signature_id,
    };
  }
  return defaults;
}

export function setSignatureDefault(
  accountId: string,
  kind: SignatureKind,
  signatureId: string | null,
): void {
  const id = typeof accountId === "string" ? accountId.trim() : "";
  if (!id) throw new SignatureError("账号不存在");
  if (signatureId !== null && !getSignature(signatureId)) {
    throw new SignatureError("签名不存在");
  }
  const column = kind === "new" ? "new_signature_id" : "reply_signature_id";
  try {
    getDb()
      .query(
        `INSERT INTO account_signature (account_id, ${column}) VALUES (?, ?)
         ON CONFLICT(account_id) DO UPDATE SET ${column} = excluded.${column}`,
      )
      .run(id, signatureId);
  } catch (error) {
    // The only expected failure is the account foreign key.
    if (error instanceof Error && /FOREIGN KEY/i.test(error.message)) {
      throw new SignatureError("账号不存在");
    }
    throw error;
  }
}

export function getSignatureBelowQuote(): boolean {
  return kvGet(BELOW_QUOTE_KEY) === "1";
}

export function setSignatureBelowQuote(value: boolean): void {
  kvSet(BELOW_QUOTE_KEY, value ? "1" : "0");
}

export function signatureState(): SignatureState {
  return {
    signatures: listSignatures(),
    defaults: listSignatureDefaults(),
    belowQuote: getSignatureBelowQuote(),
  };
}
