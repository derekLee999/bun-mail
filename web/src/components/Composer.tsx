import { useEffect, useRef, useState } from "react";
import type { Account } from "@shared/types";
import { api } from "../api.ts";
import { CloseIcon, SendIcon } from "./Icons.tsx";

export interface ComposerSeed {
  accountId?: string | null;
  to?: string;
  cc?: string;
  subject?: string;
  body?: string;
}

interface ComposerProps {
  seed: ComposerSeed | null;
  accounts: Account[];
  onClose: () => void;
}

export default function Composer({ seed, accounts, onClose }: ComposerProps) {
  const [accountId, setAccountId] = useState<string>("");
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const draftId = useRef<string>(crypto.randomUUID());
  const opened = seed !== null;

  useEffect(() => {
    if (!opened) return;
    draftId.current = crypto.randomUUID();
    setAccountId(seed.accountId ?? accounts[0]?.id ?? "");
    setTo(seed.to ?? "");
    setCc(seed.cc ?? "");
    setSubject(seed.subject ?? "");
    setBody(seed.body ?? "");
    setStatus("idle");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened]);

  useEffect(() => {
    if (!opened) return;
    if (!to && !subject && !body) return;
    setStatus("saving");
    const timer = setTimeout(async () => {
      try {
        await api.saveDraft({
          id: draftId.current,
          accountId: accountId || null,
          to,
          cc,
          subject,
          body,
        });
        setStatus("saved");
      } catch {
        setStatus("error");
      }
    }, 700);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [to, cc, subject, body, accountId, opened]);

  if (!opened) return null;

  return (
    <div className="modal-overlay" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <div className="modal composer">
        <header className="modal-header">
          <div className="modal-title">
            <SendIcon size={17} />
            <h2>写邮件</h2>
            <span className="badge">v1 仅保留入口</span>
          </div>
          <button className="icon-button" onClick={onClose} title="关闭">
            <CloseIcon size={18} />
          </button>
        </header>

        <div className="composer-fields">
          <label className="composer-line">
            <span>发件账号</span>
            <select value={accountId} onChange={(event) => setAccountId(event.target.value)}>
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.displayName} · {account.email}
                </option>
              ))}
            </select>
          </label>
          <label className="composer-line">
            <span>收件人</span>
            <input
              value={to}
              onChange={(event) => setTo(event.target.value)}
              placeholder="someone@example.com"
              autoFocus
            />
          </label>
          <label className="composer-line">
            <span>抄送</span>
            <input
              value={cc}
              onChange={(event) => setCc(event.target.value)}
              placeholder="可选"
            />
          </label>
          <label className="composer-line">
            <span>主题</span>
            <input
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
              placeholder="邮件主题"
            />
          </label>
        </div>

        <textarea
          className="composer-body"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          placeholder="写点什么…"
        />

        <footer className="modal-footer">
          <span className={`draft-status ${status}`}>
            {status === "saving" && "正在保存草稿…"}
            {status === "saved" && "草稿已保存到本地"}
            {status === "error" && "草稿保存失败"}
            {status === "idle" && "草稿会自动保存到本地"}
          </span>
          <div className="modal-buttons">
            <button className="secondary" onClick={onClose}>
              关闭
            </button>
            <button
              className="primary"
              disabled
              title="v1 只做收信，SMTP 发送尚未接入"
            >
              <SendIcon size={15} /> 发送（未接入）
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}