// Account backup orchestration: reads credentials from the macOS Keychain on
// export, and re-creates accounts (validating each connection first) on
// import. The encrypted document itself lives in ./bmail.ts so it stays
// independently testable.

import type {
  AccountExportResult,
  AccountImportItem,
  AccountImportResult,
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
import { testImapConnection, type AccountManager } from "../imap/manager.ts";
import { avatarColor, errorMessage, log } from "../util.ts";
import {
  BmailError,
  bmailFileName,
  decryptBmail,
  encryptBmail,
  normalizeBmailAccount,
} from "./bmail.ts";

/**
 * Gather every account row plus its keychain credentials into one encrypted
 * `.bmail` document. Missing keychain entries do not abort the export: the
 * account metadata is still included and the response lists what will need a
 * fresh sign-in after import.
 */
export async function exportAccountBackup(
  rows: AccountRow[],
  password: string,
): Promise<AccountExportResult> {
  if (!rows.length) throw new BmailError("还没有添加账号", "payload");

  const warnings: string[] = [];
  const accounts: BmailAccount[] = [];

  for (const row of rows) {
    const provider = row.provider as ProviderId;
    const servers = isCustomProvider(provider) ? parseServerSettings(row.servers_json) : null;
    if (isCustomProvider(provider) && !servers) {
      throw new BmailError(`${row.email} 的自定义服务器设置不完整，无法导出`, "payload");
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
        warnings.push(`${row.email}：备份中没有 Microsoft 登录信息，导入后需要重新登录`);
      }
    } else {
      const saved = await getPassword(row.email)
        .then((value) => value)
        .catch(() => "");
      if (saved) {
        accounts.push({ ...account, password: saved });
      } else {
        accounts.push(account);
        warnings.push(`${row.email}：钥匙串中没有密码，导入后需要重新填写`);
      }
    }
  }

  const now = new Date();
  const content = encryptBmail(accounts, password, now);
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
          reason: "邮箱已经添加过，已跳过",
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
            reason: "邮箱已经添加过，已跳过",
          });
          continue;
        }
        throw error;
      }
      existingEmails.add(email);

      let warning: string | undefined;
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
            warning = "备份中没有 Microsoft 登录信息，导入后需要在账号菜单重新登录";
          }
        } else {
          if (!account.password) {
            throw new BmailError("备份中没有这个账号的密码", "payload");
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
        reason: message,
      });
    }
  }

  return {
    added,
    skipped,
    failed,
    results,
    exportedAt: payload.createdAt,
  };
}
