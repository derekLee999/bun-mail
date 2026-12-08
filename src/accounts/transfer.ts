// Account backup orchestration: reads credentials from the macOS Keychain on
// export, and re-creates accounts (validating each connection first) on
// import. The encrypted document itself lives in ./bmail.ts so it stays
// independently testable.

import type { Notice } from "../../shared/errors.ts";
import type {
  AccountExportResult,
  AccountImportItem,
  AccountImportResult,
  AccountImportTranslateResult,
  BmailAccount,
} from "../../shared/bmail.ts";
import type { ProviderId } from "../../shared/types.ts";
import { isCustomProvider, isOAuthProvider, parseServerSettings } from "../../shared/providers.ts";
import { getMicrosoftAccessToken } from "../auth/microsoft.ts";
import {
  deleteOAuthTokens,
  deletePassword,
  getOAuthTokens,
  getPassword,
  saveOAuthTokens,
  savePassword,
} from "../auth/keychain.ts";
import {
  deleteAccountRow,
  insertAccount,
  listAccountRows,
  type AccountRow,
} from "../db/repo.ts";
import { toNotice } from "../errors.ts";
import { testImapConnection, type AccountManager } from "../imap/manager.ts";
import { exportAiBackup, importAiBackup } from "../translate/ai.ts";
import { avatarColor, errorMessage, log } from "../util.ts";
import {
  BmailError,
  bmailFileName,
  decryptBmail,
  encryptBmail,
  normalizeBmailAccount,
} from "./bmail.ts";

/**
 * Gather every account row plus its keychain credentials, and the AI
 * translation providers with their keys, into one encrypted `.bmail`
 * document. Missing keychain entries do not abort the export: the account
 * metadata is still included and the response lists what will need a fresh
 * sign-in after import.
 */
export async function exportAccountBackup(
  rows: AccountRow[],
  password: string,
): Promise<AccountExportResult> {
  if (!rows.length) throw new BmailError("accounts.none_added", undefined, "payload");

  const warnings: Notice[] = [];
  const accounts: BmailAccount[] = [];

  for (const row of rows) {
    const provider = row.provider as ProviderId;
    const servers = isCustomProvider(provider) ? parseServerSettings(row.servers_json) : null;
    if (isCustomProvider(provider) && !servers) {
      throw new BmailError(
        "bmail.account_servers_incomplete",
        { email: row.email },
        "payload",
      );
    }
    const account: BmailAccount = {
      email: row.email,
      displayName: row.display_name,
      senderName: row.sender_name,
      provider,
      ...(servers ? { servers } : {}),
      ...(row.avatar ? { avatar: row.avatar } : {}),
      ...(row.color ? { color: row.color } : {}),
    };

    if (isOAuthProvider(provider)) {
      const tokens = await getOAuthTokens(row.email).catch(() => null);
      if (tokens) {
        accounts.push({ ...account, oauth: tokens });
      } else {
        accounts.push(account);
        warnings.push({ code: "bmail.export_oauth_missing", params: { email: row.email } });
      }
    } else {
      const saved = await getPassword(row.email)
        .then((value) => value)
        .catch(() => "");
      if (saved) {
        accounts.push({ ...account, password: saved });
      } else {
        accounts.push(account);
        warnings.push({ code: "bmail.export_password_missing", params: { email: row.email } });
      }
    }
  }

  // The AI translation settings are a bonus beside the accounts: a failure
  // reading them costs a warning, never the account backup itself.
  const ai = await exportAiBackup().catch((error: unknown) => {
    log("accounts", `export translate failed: ${errorMessage(error)}`);
    warnings.push({ code: "bmail.export_translate_failed" });
    return null;
  });
  if (ai) warnings.push(...ai.warnings);

  const now = new Date();
  const content = encryptBmail(accounts, password, now, ai?.translate);
  return {
    fileName: bmailFileName(now),
    content,
    accountCount: accounts.length,
    warnings,
  };
}

/**
 * Decrypt a backup and import its accounts. Accounts are inserted before their
 * credentials are validated so a unique-email race can never overwrite an
 * existing account's keychain entry; failed entries are rolled back.
 */
export async function importAccountBackup(
  content: string,
  password: string,
  manager: AccountManager,
): Promise<AccountImportResult> {
  const payload = decryptBmail(content, password);
  const existingEmails = new Set(listAccountRows().map((row) => row.email.toLowerCase()));
  const results: AccountImportItem[] = [];
  let added = 0;
  let skipped = 0;
  let failed = 0;

  for (const raw of payload.accounts) {
    let email = "";
    let displayName: string | undefined;

    try {
      const account = normalizeBmailAccount(raw, results.length);
      email = account.email;
      displayName = account.displayName;

      if (existingEmails.has(email)) {
        skipped += 1;
        results.push({
          email,
          displayName,
          status: "skipped",
          reason: { code: "bmail.import_skipped_existing" },
        });
        continue;
      }

      const row: AccountRow = {
        id: crypto.randomUUID(),
        email,
        display_name: account.displayName,
        sender_name: account.senderName,
        provider: account.provider,
        servers_json: account.servers ? JSON.stringify(account.servers) : "{}",
        color: account.color || avatarColor(email),
        avatar: account.avatar ?? "",
        sort_order: listAccountRows().length,
        disabled: 0,
        created_at: new Date().toISOString(),
      };

      try {
        insertAccount({
          id: row.id,
          email: row.email,
          display_name: row.display_name,
          sender_name: row.sender_name,
          provider: row.provider,
          servers_json: row.servers_json,
          color: row.color,
          avatar: row.avatar,
          sort_order: row.sort_order,
          created_at: row.created_at,
        });
      } catch (error) {
        // A parallel import may have inserted the same address between our
        // initial check and this insert. Treat that as the expected skip.
        if (listAccountRows().some((item) => item.email.toLowerCase() === email)) {
          existingEmails.add(email);
          skipped += 1;
          results.push({
            email,
            displayName,
            status: "skipped",
            reason: { code: "bmail.import_skipped_existing" },
          });
          continue;
        }
        throw error;
      }
      existingEmails.add(email);

      let warning: Notice | undefined;
      try {
        if (isOAuthProvider(account.provider as ProviderId)) {
          if (account.oauth) {
            await saveOAuthTokens(email, account.oauth);
            const accessToken = await getMicrosoftAccessToken(email);
            await testImapConnection({
              email,
              provider: account.provider as ProviderId,
              accessToken,
            });
          } else {
            warning = { code: "bmail.import_oauth_missing" };
          }
        } else {
          if (!account.password) {
            throw new BmailError("bmail.import_password_missing", undefined, "payload");
          }
          await savePassword(email, account.password);
          await testImapConnection({
            email,
            provider: account.provider as ProviderId,
            password: account.password,
            servers: account.provider === "imap" ? account.servers : undefined,
          });
        }

        manager.start(row);
      } catch (error) {
        manager.stop(row.id);
        deleteAccountRow(row.id);
        existingEmails.delete(email);
        if (isOAuthProvider(account.provider as ProviderId)) {
          await deleteOAuthTokens(email).catch(() => {});
        } else {
          await deletePassword(email).catch(() => {});
        }
        throw error;
      }

      added += 1;
      results.push({
        email,
        displayName,
        status: "added",
        ...(warning ? { warning } : {}),
      });
    } catch (error) {
      failed += 1;
      const message = errorMessage(error);
      log("accounts", `import ${email || "(unknown)"} failed: ${message}`);
      results.push({
        email,
        displayName,
        status: "failed",
        reason: toNotice(error),
      });
    }
  }

  // A backup made before the AI translation section existed has none.
  const translate =
    payload.translate === undefined ? undefined : await restoreTranslate(payload.translate);

  return {
    added,
    skipped,
    failed,
    results,
    exportedAt: payload.createdAt,
    ...(translate ? { translate } : {}),
  };
}

/**
 * Write the backup's AI translation settings back. They are independent of
 * the accounts: a backup whose accounts all fail to connect still restores
 * the translation providers, because the password did open the file.
 */
async function restoreTranslate(raw: unknown): Promise<AccountImportTranslateResult> {
  try {
    const result = await importAiBackup(raw);
    return { restored: result.restored, active: result.active, warnings: result.warnings };
  } catch (error) {
    log("accounts", `import translate failed: ${errorMessage(error)}`);
    return {
      restored: [],
      active: null,
      warnings: [{ code: "bmail.import_translate_failed" }],
    };
  }
}
