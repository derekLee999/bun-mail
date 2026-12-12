import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button, Dialog, Glass, Input, Select, Switch } from "glisse";
import type {
  Account,
  Mailbox,
  Signature,
  SignatureKind,
  SignatureState,
} from "@shared/types";
import { api } from "../api.ts";
import { i18n } from "../i18n.ts";
import { describeError } from "../lib/errors.ts";
import { mailboxDisplayName } from "../lib/format.ts";
import { htmlToText, textToHtml } from "../lib/compose.ts";
import { pickImageFile } from "../lib/picker.ts";
import { fileToAvatarDataUrl } from "../lib/avatar.ts";
import { useCurrentLocale } from "../lib/useLocale.ts";
import {
  buildFolderTree,
  isFixedFolder,
  parentPathOf,
  sortMailboxes,
  type FolderNode,
} from "../lib/folder-tree.ts";
import Avatar from "./Avatar.tsx";
import AccountRules from "./AccountRules.tsx";
import {
  CameraIcon,
  EditIcon,
  FileIcon,
  FolderIcon,
  InboxIcon,
  SendIcon,
  TrashIcon,
} from "./Icons.tsx";

type ManageTab = "profile" | "folders" | "rules" | "signature";

interface AccountManagementProps {
  /** Called after an account was renamed or given another avatar. */
  onAccountsChanged: () => void;
  /** Called after an account was removed, so the app can drop its selection. */
  onAccountRemoved: () => void;
  /** Called after the folders of an account changed on the server. */
  onFoldersChanged: () => void;
}

/** The signature open in the editor: its name and the text shown there. */
interface SignatureDraft {
  id: string;
  name: string;
  text: string;
}

/** The icon of a fixed folder: inbox, sent and drafts keep their own. */
function fixedFolderIcon(box: Mailbox) {
  if (box.role === "inbox") return <InboxIcon size={14} />;
  if (box.role === "sent") return <SendIcon size={14} />;
  return <FileIcon size={14} />;
}

/**
 * One page for everything that belongs to an account: its name and avatar, the
 * folders of the account and the signature it writes with.
 *
 * The folders are the folders of the mail server: creating, filing and
 * removing them happens there, so the sidebar and the rules work with the
 * same folders.
 */
export default function AccountManagement({
  onAccountsChanged,
  onAccountRemoved,
  onFoldersChanged,
}: AccountManagementProps) {
  const { t } = useTranslation();
  const locale = useCurrentLocale();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [mailboxes, setMailboxes] = useState<Mailbox[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [tab, setTab] = useState<ManageTab>("profile");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  /** Names typed in the profile tab, kept until they are saved. */
  const [nameDraft, setNameDraft] = useState<{ displayName: string; senderName: string } | null>(
    null,
  );
  /** Name of the folder being created. */
  const [newFolderName, setNewFolderName] = useState("");
  /** The folder the new one is created in; empty means the top level. */
  const [newFolderParent, setNewFolderParent] = useState("");
  /** The folder whose "file under…" list is open. */
  const [filingPath, setFilingPath] = useState<string | null>(null);
  /** The folder being renamed. */
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renamingName, setRenamingName] = useState("");
  /** The destructive action waiting for an answer in the confirmation on top. */
  const [confirm, setConfirm] = useState<
    { kind: "account" } | { kind: "folder"; path: string } | { kind: "signature"; signature: Signature } | null
  >(null);

  const [signatures, setSignatures] = useState<SignatureState | null>(null);
  const [signatureLoading, setSignatureLoading] = useState(false);
  const [signatureSaving, setSignatureSaving] = useState(false);
  const [signatureError, setSignatureError] = useState<string | null>(null);
  const [newSignatureName, setNewSignatureName] = useState("");
  const [signatureDraft, setSignatureDraft] = useState<SignatureDraft | null>(null);

  const account = accounts.find((item) => item.id === activeId) ?? accounts[0] ?? null;

  const loadMailboxes = () =>
    api
      .mailboxes()
      .then((list) => {
        setMailboxes(list);
        return list;
      })
      .catch(() => {
        // The account list still works without the folders.
        return [] as Mailbox[];
      });

  useEffect(() => {
    let cancelled = false;
    void api
      .accounts()
      .then((list) => {
        if (cancelled) return;
        setAccounts(list);
        setActiveId((current) => current ?? list[0]?.id ?? null);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoadError(i18n.t("settings.manage.profile.loadFailed", { error: describeError(error) }));
      });
    void loadMailboxes();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setSignatureLoading(true);
    void api
      .signatures()
      .then((state) => {
        if (cancelled) return;
        setSignatures(state);
        setSignatureError(null);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setSignatureError(
          i18n.t("settings.signatures.loadFailed", { error: describeError(error) }),
        );
      })
      .finally(() => {
        if (!cancelled) setSignatureLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // The name fields follow the selected account until the user types.
  useEffect(() => {
    setNameDraft(
      account
        ? { displayName: account.displayName, senderName: account.senderName }
        : null,
    );
  }, [account?.id, account?.displayName, account?.senderName]);

  const runSignatureAction = async (action: () => Promise<SignatureState>) => {
    setSignatureSaving(true);
    setSignatureError(null);
    try {
      const state = await action();
      setSignatures(state);
      return state;
    } catch (error) {
      setSignatureError(describeError(error));
      return null;
    } finally {
      setSignatureSaving(false);
    }
  };

  /** "Signature N" with the smallest free N, used when no name was typed. */
  const nextSignatureIndex = () => {
    const taken = new Set((signatures?.signatures ?? []).map((signature) => signature.name));
    for (let index = 1; ; index += 1) {
      const name = i18n.t("settings.signatures.defaultName", { index });
      if (!taken.has(name)) return index;
    }
  };

  const addSignature = async () => {
    if (signatureSaving) return;
    const known = new Set((signatures?.signatures ?? []).map((signature) => signature.id));
    const name =
      newSignatureName.trim() ||
      i18n.t("settings.signatures.defaultName", { index: nextSignatureIndex() });
    const state = await runSignatureAction(() => api.createSignature({ name, html: "" }));
    if (!state) return;
    setNewSignatureName("");
    const created = state.signatures.find((signature) => !known.has(signature.id));
    if (created) setSignatureDraft({ id: created.id, name: created.name, text: "" });
  };

  const saveSignatureDraft = async () => {
    if (!signatureDraft || signatureSaving) return;
    const name = signatureDraft.name.trim();
    if (!name) {
      setSignatureError(i18n.t("settings.signatures.nameRequired"));
      return;
    }
    const state = await runSignatureAction(() =>
      api.updateSignature(signatureDraft.id, { name, html: textToHtml(signatureDraft.text) }),
    );
    if (state) setSignatureDraft(null);
  };

  const deleteSignature = async (signature: Signature) => {
    if (signatureSaving) return;
    const state = await runSignatureAction(() => api.deleteSignature(signature.id));
    if (state && signatureDraft?.id === signature.id) setSignatureDraft(null);
  };

  const changeSignatureDefault = async (accountId: string, kind: SignatureKind, value: string) => {
    if (signatureSaving) return;
    await runSignatureAction(() =>
      api.setSignatureDefault({ accountId, kind, signatureId: value || null }),
    );
  };

  const toggleSignatureBelowQuote = async () => {
    if (!signatures || signatureSaving) return;
    await runSignatureAction(() => api.setSignatureBelowQuote(!signatures.belowQuote));
  };

  // -------------------------------------------------------------- profile

  const saveNames = async () => {
    if (!account || !nameDraft) return;
    const displayName = nameDraft.displayName.trim();
    const senderName = nameDraft.senderName.trim();
    if (!displayName) {
      setActionError(i18n.t("settings.manage.profile.nameRequired"));
      return;
    }
    setSaving(true);
    setActionError(null);
    try {
      await api.setAccountNames(account.id, { displayName, senderName });
      setAccounts((previous) =>
        previous.map((item) =>
          item.id === account.id ? { ...item, displayName, senderName } : item,
        ),
      );
      onAccountsChanged();
    } catch (error) {
      setActionError(describeError(error));
    } finally {
      setSaving(false);
    }
  };

  const changeAvatar = async () => {
    if (!account) return;
    try {
      const file = await pickImageFile();
      if (!file) return;
      const avatar = await fileToAvatarDataUrl(file);
      await api.setAccountAvatar(account.id, avatar);
      setAccounts((previous) =>
        previous.map((item) => (item.id === account.id ? { ...item, avatar } : item)),
      );
      onAccountsChanged();
    } catch (error) {
      setActionError(describeError(error));
    }
  };

  const clearAvatar = async () => {
    if (!account) return;
    try {
      await api.setAccountAvatar(account.id, "");
      setAccounts((previous) =>
        previous.map((item) => (item.id === account.id ? { ...item, avatar: undefined } : item)),
      );
      onAccountsChanged();
    } catch (error) {
      setActionError(describeError(error));
    }
  };

  const removeAccount = async () => {
    if (!account) return;
    try {
      await api.deleteAccount(account.id);
      setAccounts((previous) => previous.filter((item) => item.id !== account.id));
      setActiveId((current) => (current === account.id ? null : current));
      onAccountRemoved();
    } catch (error) {
      setActionError(describeError(error));
    }
  };

  // -------------------------------------------------------------- folders

  const accountMailboxes = useMemo(
    () =>
      account ? sortMailboxes(mailboxes.filter((box) => box.accountId === account.id)) : [],
    [account, mailboxes],
  );
  /** The folders of the account as the tree the server holds. */
  const allFolders = useMemo(() => buildFolderTree(accountMailboxes), [accountMailboxes]);
  /** The fixed folders, which stay where they are. */
  const fixedFolders = allFolders.filter((node) => isFixedFolder(node.box));
  /** The folders that can be organized. */
  const folderTree = allFolders.filter((node) => !isFixedFolder(node.box));
  /** The folders a new folder or another folder can be put under. */
  const parentFolders = useMemo(
    () => folderTree.filter((node) => node.box.role === "custom" && node.children.length === 0),
    [folderTree],
  );

  const createFolder = async () => {
    if (!account || saving) return;
    const name = newFolderName.trim();
    if (!name) {
      setActionError(i18n.t("settings.manage.folders.nameRequired"));
      return;
    }
    setSaving(true);
    setActionError(null);
    try {
      await api.createMailbox({
        accountId: account.id,
        name,
        parentPath: newFolderParent || undefined,
      });
      setNewFolderName("");
      await loadMailboxes();
      onFoldersChanged();
    } catch (error) {
      setActionError(describeError(error));
    } finally {
      setSaving(false);
    }
  };

  const moveFolder = async (path: string, parentPath: string | null, name?: string) => {
    if (!account || saving) return;
    setSaving(true);
    setActionError(null);
    setFilingPath(null);
    try {
      await api.moveMailbox({ accountId: account.id, path, parentPath, name });
      await loadMailboxes();
      onFoldersChanged();
    } catch (error) {
      setActionError(describeError(error));
    } finally {
      setSaving(false);
    }
  };

  const removeFolder = async (path: string) => {
    if (!account || saving) return;
    setSaving(true);
    setActionError(null);
    try {
      await api.deleteMailbox(account.id, path);
      await loadMailboxes();
      onFoldersChanged();
    } catch (error) {
      setActionError(describeError(error));
    } finally {
      setSaving(false);
    }
  };

  const renameFolder = async () => {
    if (!renamingPath) return;
    const name = renamingName.trim();
    if (!name) {
      setActionError(i18n.t("settings.manage.folders.nameRequired"));
      return;
    }
    const path = renamingPath;
    // A renamed folder keeps the place it has: the folder below another one
    // stays below it.
    const box = accountMailboxes.find((item) => item.path === path);
    const parent = box ? parentPathOf(box.path, box.delimiter || "/") : "";
    const parentExists =
      parent && accountMailboxes.some((item) => item.path === parent);
    setRenamingPath(null);
    setRenamingName("");
    await moveFolder(path, parentExists ? parent : null, name);
  };

  // -------------------------------------------------------------- rendering

  const row = (label: string, hint: ReactNode, children: ReactNode) => (
    <div className="settings-row">
      <div className="settings-card-copy">
        <span className="settings-card-label">{label}</span>
        {hint ? <span className="settings-card-hint">{hint}</span> : null}
      </div>
      {children}
    </div>
  );

  const group = (title: string, id: string, children: ReactNode) => (
    <div className="settings-group" role="group" aria-labelledby={id}>
      <h3 className="settings-group-title" id={id}>
        {title}
      </h3>
      <Glass className="settings-group-glass">{children}</Glass>
    </div>
  );

  const signatureItems = [
    { value: "", label: t("common.none") },
    ...(signatures?.signatures ?? []).map((signature) => ({
      value: signature.id,
      label: signature.name,
    })),
  ];

  /**
   * One folder of the account. A fixed folder cannot be touched; a folder with
   * folders below it cannot be filed under another one, because that would
   * make a third level.
   */
  const renderFolderRow = (node: FolderNode, depth: number) => {
    const box = node.box;
    const fixed = isFixedFolder(box);
    const hasChildren = node.children.length > 0;
    const isChild = depth > 0;
    const parents = parentFolders.filter((parent) => parent.box.path !== box.path);
    return (
      <Fragment key={box.path}>
        <div className={`manage-folder-row${isChild ? " is-child" : ""}`}>
          <span className={`manage-folder-icon${fixed ? " is-fixed" : ""}`}>
            {fixed ? fixedFolderIcon(box) : <FolderIcon size={14} />}
          </span>
          {renamingPath === box.path ? (
            <input
              className="manage-rename-input"
              autoFocus
              maxLength={60}
              value={renamingName}
              onChange={(event) => setRenamingName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void renameFolder();
                }
              }}
            />
          ) : (
            <span className="manage-folder-name" title={box.path}>
              {mailboxDisplayName(box, locale)}
            </span>
          )}
          {(box.unread ?? 0) > 0 ? (
            <span className="manage-folder-count">{box.unread}</span>
          ) : null}
          {fixed ? (
            <span className="manage-folder-tag">{t("settings.manage.folders.fixedTag")}</span>
          ) : (
            <>
              {hasChildren ? (
                <span
                  className="manage-folder-tag"
                  title={t("settings.manage.folders.hasChildrenHint")}
                >
                  {t("settings.manage.folders.hasChildren", {
                    count: node.children.length,
                  })}
                </span>
              ) : isChild ? (
                <button
                  type="button"
                  className="manage-folder-action"
                  onClick={() => void moveFolder(box.path, null)}
                >
                  {t("settings.manage.folders.moveOut")}
                </button>
              ) : (
                <button
                  type="button"
                  className="manage-folder-action"
                  data-path={box.path}
                  onClick={() => setFilingPath(filingPath === box.path ? null : box.path)}
                >
                  {t("settings.manage.folders.file")}
                </button>
              )}
              {renamingPath === box.path ? (
                <button
                  type="button"
                  className="manage-folder-action"
                  onClick={() => void renameFolder()}
                >
                  {t("common.save")}
                </button>
              ) : (
                <button
                  type="button"
                  className="manage-folder-action is-icon"
                  title={t("settings.manage.folders.rename")}
                  aria-label={t("settings.manage.folders.rename")}
                  onClick={() => {
                    setRenamingPath(box.path);
                    setRenamingName(box.name);
                  }}
                >
                  <EditIcon size={12} />
                </button>
              )}
              <button
                type="button"
                className="manage-folder-action is-icon is-danger"
                title={t("settings.manage.folders.delete")}
                aria-label={t("settings.manage.folders.delete")}
                onClick={() => setConfirm({ kind: "folder", path: box.path })}
              >
                <TrashIcon size={12} />
              </button>
            </>
          )}
          {filingPath === box.path ? (
            <div className="manage-folder-menu">
              {parents.length === 0 ? (
                <span className="manage-folder-menu-empty">
                  {t("settings.manage.folders.noParent")}
                </span>
              ) : (
                parents.map((parent) => (
                  <button
                    type="button"
                    className="manage-folder-menu-item"
                    key={parent.box.path}
                    onClick={() => void moveFolder(box.path, parent.box.path)}
                  >
                    <FolderIcon size={13} />
                    {mailboxDisplayName(parent.box, locale)}
                  </button>
                ))
              )}
            </div>
          ) : null}
        </div>
        {node.children.map((child) => renderFolderRow(child, depth + 1))}
      </Fragment>
    );
  };

  if (loadError) {
    return <div className="form-error">{loadError}</div>;
  }

  if (!account) {
    return (
      <div className="manage-empty">
        <span>{t("settings.manage.noAccount")}</span>
      </div>
    );
  }

  return (
    <div className="manage-layout">
      <div className="manage-accounts">
        <div className="manage-accounts-head">
          <span>{t("settings.manage.accounts")}</span>
          <span>{accounts.length}</span>
        </div>
        <div className="manage-accounts-list">
          {accounts.map((item) => (
            <button
              type="button"
              className={`manage-account-item${item.id === account.id ? " is-active" : ""}`}
              key={item.id}
              onClick={() => setActiveId(item.id)}
            >
              <Avatar
                person={{ name: item.displayName, address: item.email }}
                src={item.avatar}
                size={28}
              />
              <span className="manage-account-copy">
                <span className="manage-account-name">
                  {item.displayName || item.email}
                </span>
                <span className="manage-account-email">{item.email}</span>
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className="manage-detail">
        <div className="manage-detail-head">
          <Avatar
            person={{ name: account.displayName, address: account.email }}
            src={account.avatar}
            size={32}
          />
          <div className="manage-detail-copy">
            <span className="manage-detail-name">{account.displayName || account.email}</span>
            <span className="manage-detail-sub">{account.email}</span>
          </div>
          <button
            type="button"
            className="manage-remove-account"
            onClick={() => setConfirm({ kind: "account" })}
          >
            {t("settings.manage.profile.remove")}
          </button>
        </div>

        <div className="manage-tabs" role="tablist">
          {(
            [
              { id: "profile", label: t("settings.manage.tabs.profile") },
              { id: "folders", label: t("settings.manage.tabs.folders") },
              { id: "rules", label: t("settings.manage.tabs.rules") },
              { id: "signature", label: t("settings.manage.tabs.signature") },
            ] as Array<{ id: ManageTab; label: string }>
          ).map((item) => (
            <button
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              className={`manage-tab${tab === item.id ? " is-active" : ""}`}
              key={item.id}
              onClick={() => setTab(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="manage-body">
          {tab === "profile" ? (
            <section aria-label={t("settings.manage.tabs.profile")}>
              {group(
                t("settings.manage.profile.avatar"),
                "manage-group-avatar",
                row(
                  t("settings.manage.profile.avatar"),
                  t("settings.manage.profile.avatarHint"),
                  <div className="manage-avatar-actions">
                    <Avatar
                      person={{ name: account.displayName, address: account.email }}
                      src={account.avatar}
                      size={36}
                    />
                    <Button size="sm" icon={<CameraIcon size={13} />} onClick={() => void changeAvatar()}>
                      {t("settings.manage.profile.pickAvatar")}
                    </Button>
                    {account.avatar ? (
                      <Button size="sm" onClick={() => void clearAvatar()}>
                        {t("settings.manage.profile.removeAvatar")}
                      </Button>
                    ) : null}
                  </div>,
                ),
              )}

              {group(
                t("settings.manage.profile.names"),
                "manage-group-names",
                <>
                  {row(
                    t("settings.manage.profile.displayName"),
                    t("settings.manage.profile.displayNameHint"),
                    <label className="manage-field">
                      <input
                        type="text"
                        maxLength={60}
                        value={nameDraft?.displayName ?? ""}
                        onChange={(event) =>
                          setNameDraft((current) =>
                            current ? { ...current, displayName: event.target.value } : current,
                          )
                        }
                      />
                    </label>,
                  )}
                  {row(
                    t("settings.manage.profile.senderName"),
                    t("settings.manage.profile.senderNameHint"),
                    <label className="manage-field">
                      <input
                        type="text"
                        maxLength={60}
                        value={nameDraft?.senderName ?? ""}
                        onChange={(event) =>
                          setNameDraft((current) =>
                            current ? { ...current, senderName: event.target.value } : current,
                          )
                        }
                      />
                    </label>,
                  )}
                  {row(
                    t("settings.manage.profile.email"),
                    t("settings.manage.profile.emailHint"),
                    <span className="manage-static">{account.email}</span>,
                  )}
                  <div className="settings-row manage-save-row">
                    <Button size="sm" variant="filled" loading={saving} onClick={() => void saveNames()}>
                      {t("common.save")}
                    </Button>
                  </div>
                </>,
              )}

              {actionError ? <div className="form-error">{actionError}</div> : null}
            </section>
          ) : tab === "folders" ? (
            <section aria-label={t("settings.manage.tabs.folders")}>
              <p className="settings-panel-hint">{t("settings.manage.folders.hint")}</p>

              {actionError ? <div className="form-error">{actionError}</div> : null}

              <div className="settings-group">
                <h3 className="settings-group-title">{t("settings.manage.folders.fixed")}</h3>
                <Glass className="settings-group-glass manage-folder-list">
                  {fixedFolders.length === 0 ? (
                    <div className="manage-folder-empty">{t("settings.manage.folders.none")}</div>
                  ) : (
                    fixedFolders.map((node) => renderFolderRow(node, 0))
                  )}
                </Glass>
              </div>

              <div className="settings-group">
                <h3 className="settings-group-title">{t("settings.manage.folders.server")}</h3>
                <Glass className="settings-group-glass manage-folder-list">
                  {folderTree.length === 0 ? (
                    <div className="manage-folder-empty">{t("settings.manage.folders.empty")}</div>
                  ) : (
                    folderTree.map((node) => renderFolderRow(node, 0))
                  )}
                  <div className="manage-new-folder">
                    <input
                      type="text"
                      maxLength={60}
                      placeholder={t("settings.manage.folders.newPlaceholder")}
                      value={newFolderName}
                      onChange={(event) => setNewFolderName(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void createFolder();
                        }
                      }}
                    />
                    <span className="select">
                      <Select
                        items={[
                          { value: "", label: t("settings.manage.folders.topLevel") },
                          ...parentFolders.map((node) => ({
                            value: node.box.path,
                            label: mailboxDisplayName(node.box, locale),
                          })),
                        ]}
                        value={newFolderParent}
                        onValueChange={setNewFolderParent}
                      />
                    </span>
                    <button
                      type="button"
                      className="btn small primary"
                      disabled={saving}
                      onClick={() => void createFolder()}
                    >
                      {t("settings.manage.folders.create")}
                    </button>
                  </div>
                </Glass>
              </div>
            </section>
          ) : tab === "rules" ? (
            <AccountRules account={account} mailboxes={mailboxes} />
          ) : (
            <section aria-label={t("settings.manage.tabs.signature")}>
              {signatureError ? <div className="form-error">{signatureError}</div> : null}

              <div className="settings-group">
                <h3 className="settings-group-title">{t("settings.signatures.current")}</h3>
                <Glass className="settings-group-glass">
                  {row(
                    t("settings.signatures.forNew"),
                    t("settings.signatures.forNewHint"),
                    <Select
                      items={signatureItems}
                      value={signatures?.defaults[account.id]?.new ?? ""}
                      disabled={signatureSaving}
                      onValueChange={(value) =>
                        void changeSignatureDefault(account.id, "new", value)
                      }
                    />,
                  )}
                  {row(
                    t("settings.signatures.forReply"),
                    t("settings.signatures.forReplyHint"),
                    <Select
                      items={signatureItems}
                      value={signatures?.defaults[account.id]?.reply ?? ""}
                      disabled={signatureSaving}
                      onValueChange={(value) =>
                        void changeSignatureDefault(account.id, "reply", value)
                      }
                    />,
                  )}
                  {row(
                    t("settings.signatures.belowQuote"),
                    t("settings.signatures.belowQuoteHint"),
                    <Switch
                      aria-label={t("settings.signatures.belowQuote")}
                      checked={signatures?.belowQuote ?? false}
                      disabled={signatureSaving || !signatures}
                      onCheckedChange={() => void toggleSignatureBelowQuote()}
                    />,
                  )}
                </Glass>
              </div>

              <div className="settings-group">
                <h3 className="settings-group-title">{t("settings.signatures.library")}</h3>
                <Glass className="settings-group-glass settings-list">
                  {signatureLoading && !signatures ? (
                    <div className="signature-row">
                      <span className="signature-row-name">
                        {t("settings.signatures.loading")}
                      </span>
                    </div>
                  ) : null}
                  {(signatures?.signatures ?? []).map((signature) => (
                    <div className="signature-row" key={signature.id}>
                      <span className="signature-row-name">{signature.name}</span>
                      <div className="signature-row-actions">
                        <Button
                          size="sm"
                          onClick={() =>
                            setSignatureDraft({
                              id: signature.id,
                              name: signature.name,
                              text: htmlToText(signature.html),
                            })
                          }
                        >
                          {t("settings.signatures.edit")}
                        </Button>
                        <Button
                          size="sm"
                          disabled={signatureSaving}
                          onClick={() => setConfirm({ kind: "signature", signature })}
                        >
                          {t("common.delete")}
                        </Button>
                      </div>
                    </div>
                  ))}
                  <div className="settings-new">
                    <Input
                      value={newSignatureName}
                      onValueChange={setNewSignatureName}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void addSignature();
                        }
                      }}
                      placeholder={t("settings.signatures.newPlaceholder")}
                      aria-label={t("settings.signatures.newName")}
                      spellCheck={false}
                      autoComplete="off"
                    />
                    <Button size="sm" disabled={signatureSaving} onClick={() => void addSignature()}>
                      {t("settings.signatures.add")}
                    </Button>
                  </div>
                </Glass>
                {signatureDraft ? (
                  <Glass className="settings-group-glass settings-editor">
                    <label className="settings-field">
                      <span>{t("settings.signatures.name")}</span>
                      <Input
                        value={signatureDraft.name}
                        onValueChange={(name) => setSignatureDraft({ ...signatureDraft, name })}
                        spellCheck={false}
                        autoComplete="off"
                      />
                    </label>
                    <label className="settings-field">
                      <span>{t("settings.signatures.content")}</span>
                      <textarea
                        value={signatureDraft.text}
                        onChange={(event) =>
                          setSignatureDraft({ ...signatureDraft, text: event.target.value })
                        }
                        rows={5}
                        placeholder={t("settings.signatures.contentPlaceholder")}
                        spellCheck={false}
                      />
                    </label>
                    <div className="settings-editor-actions">
                      <Button
                        variant="filled"
                        size="sm"
                        loading={signatureSaving}
                        onClick={() => void saveSignatureDraft()}
                      >
                        {t("common.save")}
                      </Button>
                      <Button
                        size="sm"
                        disabled={signatureSaving}
                        onClick={() => setSignatureDraft(null)}
                      >
                        {t("common.cancel")}
                      </Button>
                    </div>
                  </Glass>
                ) : null}
                <p className="field-hint">{t("settings.signatures.sharedHint")}</p>
              </div>
            </section>
          )}
        </div>
      </div>

      <Dialog
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open) setConfirm(null);
        }}
        title={
          confirm?.kind === "account"
            ? t("settings.manage.profile.removeTitle", { email: account.email })
            : confirm?.kind === "folder"
              ? t("settings.manage.folders.deleteTitle", {
                  name:
                    accountMailboxes.find((box) => box.path === confirm.path)?.name ??
                    confirm.path,
                })
              : confirm?.kind === "signature"
                ? t("settings.signatures.deleteConfirm", { name: confirm.signature.name })
                : ""
        }
        description={
          confirm?.kind === "account"
            ? t("settings.manage.profile.removeHint")
            : confirm?.kind === "folder"
              ? t("settings.manage.folders.deleteHint")
              : null
        }
        actions={
          <>
            <Button size="sm" onClick={() => setConfirm(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              size="sm"
              destructive
              onClick={() => {
                const pending = confirm;
                setConfirm(null);
                if (pending?.kind === "account") void removeAccount();
                if (pending?.kind === "folder") void removeFolder(pending.path);
                if (pending?.kind === "signature") void deleteSignature(pending.signature);
              }}
            >
              {confirm?.kind === "account"
                ? t("settings.manage.profile.remove")
                : t("common.delete")}
            </Button>
          </>
        }
      />
    </div>
  );
}
