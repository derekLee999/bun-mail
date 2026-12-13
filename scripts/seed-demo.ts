/**
 * Inserts a disabled demo account with a few messages so the UI can be
 * inspected without real IMAP credentials.
 *
 * Usage: BUN_MAIL_DATA_DIR=/tmp/bunmail-demo bun run scripts/seed-demo.ts
 */
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DB_PATH, DATA_DIR } from "../src/config.ts";
import { closeDb, getDb, initDb } from "../src/db/index.ts";
import * as repo from "../src/db/repo.ts";
import { ingestMessage } from "../src/imap/sync.ts";

const accountId = "demo-account";

if (!existsSync(DATA_DIR)) {
  console.log(`data dir ${DATA_DIR} does not exist; run the API once first`);
  process.exit(1);
}

initDb(DB_PATH);
rmSync(join(DATA_DIR, "attachments", accountId), { recursive: true, force: true });

const existing = repo.getAccountRow(accountId);
if (existing) repo.deleteAccountRow(accountId);

repo.insertAccount({
  id: accountId,
  email: "demo@gmail.com",
  display_name: "Demo 邮箱",
  provider: "gmail",
  color: "#2f5fd0",
  sort_order: 0,
  created_at: new Date().toISOString(),
});
// Keep the demo account out of the IMAP runtime.
getDb().query("UPDATE account SET disabled = 1 WHERE id = ?").run(accountId);

repo.replaceMailboxes(accountId, [
  { path: "INBOX", name: "收件箱", role: "inbox", delimiter: "/", subscribed: true },
  { path: "[Gmail]/Sent Mail", name: "已发送", role: "sent", delimiter: "/", subscribed: true },
  { path: "[Gmail]/Drafts", name: "草稿", role: "drafts", delimiter: "/", subscribed: true },
  { path: "[Gmail]/Spam", name: "垃圾邮件", role: "spam", delimiter: "/", subscribed: true },
  { path: "[Gmail]/Trash", name: "已删除", role: "trash", delimiter: "/", subscribed: true },
  { path: "[Gmail]/All Mail", name: "所有邮件", role: "all", delimiter: "/", subscribed: true },
]);

const now = Date.now();

const demoMessages = [
  {
    uid: 105,
    from: { name: "Product Weekly", address: "digest@product.example" },
    subject: "Your weekly product digest",
    html: `<p>Hi Shuai,</p><p>This week we shipped <strong>faster IMAP sync</strong> and a cleaner reader. The full details are in the <a href="https://example.com/changelog">changelog</a>.</p><blockquote>Thanks for reading — see you next week.</blockquote>`,
    text: "Hi Shuai, this week we shipped faster IMAP sync and a cleaner reader. The full details are in the changelog.",
    minutesAgo: 8,
  },
  {
    uid: 101,
    from: { name: "张三", address: "zhangsan@example.com" },
    subject: "项目进度同步",
    html: `<p>你好，</p><p>本周的进度已经整理好了，附件里是详细排期。请在周四之前确认。</p><p>几个重点：</p><ul><li>登录模块完成 80%</li><li>收信同步已联调</li><li>剩余 UI 细节</li></ul><p>谢谢<br/>张三</p>`,
    text: "你好，本周的进度已经整理好了。登录模块完成 80%，收信同步已联调。",
    minutesAgo: 25,
  },
  {
    uid: 102,
    from: { name: "李四", address: "lisi@example.com" },
    subject: "Re: 项目进度同步",
    html: `<p>收到，我这边今天会补上测试用例。</p><blockquote>本周的进度已经整理好了…</blockquote>`,
    text: "收到，我这边今天会补上测试用例。",
    minutesAgo: 12,
    inReplyTo: "<demo-1@example.com>",
  },
  {
    uid: 103,
    from: { name: "GitHub", address: "notifications@github.com" },
    subject: "[bun-mail] Pull request #12: IMAP 增量同步",
    html: `<p><strong>kaito</strong> opened pull request #12.</p><p>实现 UIDVALIDITY/UIDNEXT 游标与失败重试。</p><p><a href="https://github.com/example/bun-mail/pull/12">View on GitHub</a></p>`,
    text: "kaito opened pull request #12: IMAP 增量同步",
    minutesAgo: 180,
  },
  {
    uid: 106,
    from: { name: "Gravatar", address: "donotreply@gravatar.com" },
    subject: "KKAGLQ is your Gravatar code",
    html: `<div style="padding:28px"><h2>Verify your email to continue</h2><p>Your one time code is below.</p><div style="font-size:32px;letter-spacing:14px;padding:16px 0">K K A G L Q</div><p>If you did not request this email, please ignore it. For security reasons, this code will expire in 5 minutes.</p><p>Please do not reply to this automated message.</p></div>`,
    text: "Verify your email to continue. Your one time code is below. K K A G L Q. This code will expire in 5 minutes.",
    minutesAgo: 4,
  },
  {
    uid: 107,
    from: { name: "Steam 客服", address: "noreply@steampowered.com" },
    subject: "您的 Steam 帐户：来自新网页或移动设备的访问",
    html: `<div style="padding:28px;background:#1b2838;color:#c7d5e0"><p style="color:#66c0f4;font-size:20px">mygirlcomeon,</p><p>看起来您正在尝试使用新设备登录。此处是您访问帐户所需的 Steam 令牌验证码：</p><div style="background:#171a21;padding:20px;text-align:center"><div>请求来自</div><div style="font-size:18px">香港</div><div style="font-size:40px;color:#66c0f4">35VWX</div></div></div>`,
    text: "看起来您正在尝试使用新设备登录。此处是您访问帐户所需的 Steam 令牌验证码：请求来自 香港 35VWX",
    minutesAgo: 2,
  },
  {
    uid: 104,
    from: { name: "网易邮箱", address: "service@163.com" },
    subject: "安全提醒：新设备登录",
    html: `<p>你的邮箱刚刚在一台新设备上登录。</p><p>如果这不是你本人操作，请立即修改授权码。</p>`,
    text: "你的邮箱刚刚在一台新设备上登录。",
    minutesAgo: 1440,
  },
];

let index = 0;
for (const message of demoMessages) {
  index += 1;
  const date = new Date(now - message.minutesAgo * 60_000);
  const messageId = `<demo-${index}@example.com>`;
  const id = ingestMessage({
    accountId,
    mailboxPath: "INBOX",
    role: "inbox",
    uidValidity: 777,
    msg: {
      uid: message.uid,
      size: 4096,
      flags: new Set(index === 1 ? [] : ["\\Seen"]),
      internalDate: date,
      envelope: {
        subject: message.subject,
        messageId,
        inReplyTo: message.inReplyTo,
        from: [message.from],
        to: [{ address: "demo@gmail.com" }],
      },
    },
  });

  repo.saveMessageBody(id, {
    html: message.html,
    text: message.text,
    headers: "",
  });
  repo.updateMessageSnippet(id, message.text);
  repo.indexMessage(id);
}

for (const thread of repo.listThreadRows({ view: "unified", limit: 100, offset: 0 }).rows) {
  repo.recomputeThread(thread.id);
}

console.log(`seeded ${demoMessages.length} messages into ${DB_PATH}`);
closeDb();