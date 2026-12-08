import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
} from "react";
import { useTranslation } from "react-i18next";
import type {
  Account,
  OutgoingAttachment,
  SignatureKind,
  SignatureState,
} from "@shared/types";
import type { Notice } from "@shared/errors.ts";
import { senderNameFor } from "@shared/account";
import DOMPurify from "dompurify";
import { api } from "../api.ts";
import { i18n } from "../i18n.ts";
import { describeError, noticeText } from "../lib/errors.ts";
import { joinNames } from "../lib/format.ts";
import { currentLocale } from "../lib/locale.ts";
import {
  MAX_ATTACHMENT_BYTES,
  MAX_INLINE_IMAGE_BYTES,
  MAX_TOTAL_ATTACHMENT_BYTES,
} from "../lib/attachments.ts";
import {
  bodyHasContentWithoutSignature,
  escapeHtml,
  fileToBase64,
  formatBytes,
  htmlIsEmpty,
  normalizeLink,
  parseAddressInput,
  readFileAsDataUrl,
  recipientsFrom,
  textToHtml,
  uniqueRecipients,
  type Recipient,
} from "../lib/compose.ts";
import Avatar from "./Avatar.tsx";
import {
  AlertIcon,
  CheckIcon,
  ChevronIcon,
  CloseIcon,
  EllipsisIcon,
  EraserIcon,
  FileIcon,
  ImagePlusIcon,
  LinkIcon,
  ListBulletIcon,
  ListNumberedIcon,
  PaperclipIcon,
  PaperPlaneIcon,
  QuoteIcon,
  SaveIcon,
  TypeIcon,
} from "./Icons.tsx";

export interface ComposerSeed {
  accountId?: string | null;
  to?: string | string[];
  cc?: string | string[];
  bcc?: string | string[];
  subject?: string;
  bodyHtml?: string;
  bodyText?: string;
  inReplyTo?: string | null;
  references?: string[];
  draftId?: string;
  /** Server draft being reopened; saving replaces this copy. */
  draftMessageId?: number | null;
  /** Files restored when a saved draft is reopened. */
  attachments?: OutgoingAttachment[];
  /**
   * Which default signature applies: "new" for a fresh message, "reply" for
   * replies and forwards. Omitted for reopened drafts, whose body already
   * holds whatever signature was saved with them.
   */
  signatureKind?: SignatureKind;
}

export interface ComposerCloseInfo {
  saved: boolean;
  /** The user chose "Discard draft": the saved copy was removed. */
  discarded?: boolean;
  error?: string;
}

export interface ComposerSentInfo {
  accepted: string[];
  warning?: Notice;
}

interface ComposerProps {
  seed: ComposerSeed | null;
  accounts: Account[];
  onClose: (info?: ComposerCloseInfo) => void;
  onSent: (info: ComposerSentInfo) => void;
}

interface AttachmentItem extends OutgoingAttachment {
  key: string;
}

type DraftState = "idle" | "saving" | "saved" | "local" | "error";

/** Rapid save clicks inside this window collapse into one update. */
const DRAFT_SAVE_DEBOUNCE = 3000;

function recipientList(people: Recipient[]): string[] {
  return people.map((person) => person.address);
}

function mergeRecipients(current: Recipient[], incoming: string[]): Recipient[] {
  return uniqueRecipients([...current, ...incoming.map((address) => ({ address }))]);
}

type RecipientKind = "to" | "cc" | "bcc";

/** The message under a recipient field whose input holds unparseable text. */
function recipientErrorText(kind: RecipientKind, invalid: string[]): string {
  const sample = joinNames(invalid.slice(0, 2), currentLocale());
  const more = invalid.length > 2 ? i18n.t("composer.recipient.andMore") : "";
  return i18n.t("composer.recipient.invalid", {
    field: i18n.t(`composer.field.${kind}`),
    sample,
  }) + more;
}

export default function Composer({
  seed,
  accounts,
  onClose,
  onSent,
}: ComposerProps) {
  const { t } = useTranslation();
  const open = seed !== null;
  const [accountId, setAccountId] = useState("");
  const [to, setTo] = useState<Recipient[]>([]);
  const [cc, setCc] = useState<Recipient[]>([]);
  const [bcc, setBcc] = useState<Recipient[]>([]);
  const [toInput, setToInput] = useState("");
  const [ccInput, setCcInput] = useState("");
  const [bccInput, setBccInput] = useState("");
  const [showCc, setShowCc] = useState(false);
  const [showBcc, setShowBcc] = useState(false);
  const [subject, setSubject] = useState("");
  const [inReplyTo, setInReplyTo] = useState<string | null>(null);
  const [references, setReferences] = useState<string[]>([]);
  const [html, setHtml] = useState("");
  const [text, setText] = useState("");
  const [bodyEmpty, setBodyEmpty] = useState(true);
  const [attachments, setAttachments] = useState<AttachmentItem[]>([]);
  const [draftState, setDraftState] = useState<DraftState>("idle");
  const [draftTime, setDraftTime] = useState<Date | null>(null);
  const [draftWarning, setDraftWarning] = useState("");
  const [fromOpen, setFromOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [formatBar, setFormatBar] = useState(true);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkInput, setLinkInput] = useState("");
  const [linkError, setLinkError] = useState("");
  const [recipientError, setRecipientError] = useState("");
  const [sendError, setSendError] = useState("");
  const [sending, setSending] = useState(false);
  const [marks, setMarks] = useState<Record<string, boolean>>({});
  const [dragActive, setDragActive] = useState(false);
  const [readingFiles, setReadingFiles] = useState(false);
  const [signatureState, setSignatureState] = useState<SignatureState | null>(null);
  const [signatureId, setSignatureId] = useState<string | null>(null);
  /** Close confirmation shown when the body still holds unsaved text. */
  const [closePrompt, setClosePrompt] = useState(false);

  const editorRef = useRef<HTMLDivElement | null>(null);
  const toInputRef = useRef<HTMLInputElement | null>(null);
  const ccInputRef = useRef<HTMLInputElement | null>(null);
  const bccInputRef = useRef<HTMLInputElement | null>(null);
  const subjectRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const colorInputRef = useRef<HTMLInputElement | null>(null);
  const fromWrapRef = useRef<HTMLDivElement | null>(null);
  const moreWrapRef = useRef<HTMLDivElement | null>(null);
  const draftIdRef = useRef<string>(crypto.randomUUID());
  const draftVersionRef = useRef(0);
  const draftMessageIdRef = useRef<number | null>(null);
  const draftPayloadRef = useRef<Parameters<typeof api.saveDraft>[0] | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savePromiseRef = useRef<Promise<boolean> | null>(null);
  const savingDraftRef = useRef(false);
  const queuedSaveRef = useRef(false);
  const lastSaveClickRef = useRef(0);
  const lastSaveCompletedAtRef = useRef(0);
  const performDraftSaveRef = useRef<() => Promise<boolean>>(async () => true);
  const openRef = useRef(open);
  const sendingRef = useRef(sending);
  const emptyDraftRef = useRef(false);
  const lastRangeRef = useRef<Range | null>(null);
  const closingRef = useRef(false);
  const sentRef = useRef(false);
  const accountIdRef = useRef("");
  const editorReadyRef = useRef(false);
  const signatureStateRef = useRef<SignatureState | null>(null);
  /** Exact HTML of the signature block we inserted, to spot user edits. */
  const signatureHtmlRef = useRef<string | null>(null);
  /** True once the user picked a signature by hand in the "More" menu. */
  const signatureChosenRef = useRef(false);
  /** Element that had focus when the close confirmation opened. */
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const selectedAccount = useMemo(
    () => accounts.find((account) => account.id === accountId) ?? null,
    [accountId, accounts],
  );

  const syncEditor = useCallback(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const nextHtml = editor.innerHTML;
    setHtml(nextHtml);
    setText(editor.innerText);
    setBodyEmpty(htmlIsEmpty(nextHtml));
  }, []);

  // ---------------------------------------------------------------- signature
  //
  // The signature is one marked block inside the body. It comes from the
  // sender account's default when the sheet opens, follows the account when
  // the sender changes, and can be replaced by hand from the "More" menu.
  const signatureKind = seed?.signatureKind ?? null;

  const insertSignatureBlock = useCallback(
    (editor: HTMLDivElement, html: string, id: string, aboveQuote: boolean) => {
      const block = document.createElement("div");
      block.setAttribute("data-bunmail-signature", id);
      block.innerHTML = html;
      const anchor = aboveQuote
        ? editor.querySelector(".bunmail-quote-header, blockquote")
        : null;
      if (anchor && anchor.parentElement === editor) {
        editor.insertBefore(block, anchor);
      } else {
        editor.appendChild(block);
      }
      return block;
    },
    [],
  );

  const applyDefaultSignature = useCallback(() => {
    const state = signatureStateRef.current;
    const editor = editorRef.current;
    if (!state || !editor || !editorReadyRef.current || !signatureKind) return;
    if (signatureChosenRef.current) return;
    const existing = editor.querySelector<HTMLElement>("[data-bunmail-signature]");
    if (existing) {
      // A signature the user has typed into stays exactly as it is.
      if (existing.innerHTML !== signatureHtmlRef.current) return;
      existing.remove();
    }
    signatureHtmlRef.current = null;
    const id = state.defaults[accountIdRef.current]?.[signatureKind] ?? null;
    const signature = id
      ? (state.signatures.find((item) => item.id === id) ?? null)
      : null;
    setSignatureId(signature?.id ?? null);
    if (signature) {
      const block = insertSignatureBlock(
        editor,
        DOMPurify.sanitize(signature.html),
        signature.id,
        signatureKind === "reply" && !state.belowQuote,
      );
      signatureHtmlRef.current = block.innerHTML;
    }
    syncEditor();
  }, [insertSignatureBlock, signatureKind, syncEditor]);

  const chooseSignature = useCallback(
    (id: string | null) => {
      const state = signatureStateRef.current;
      const editor = editorRef.current;
      if (!state || !editor || !editorReadyRef.current) return;
      signatureChosenRef.current = true;
      const signature = id
        ? (state.signatures.find((item) => item.id === id) ?? null)
        : null;
      editor.querySelector("[data-bunmail-signature]")?.remove();
      signatureHtmlRef.current = null;
      setSignatureId(signature?.id ?? null);
      if (signature) {
        const kind = signatureKind ?? (inReplyTo ? "reply" : "new");
        const block = insertSignatureBlock(
          editor,
          DOMPurify.sanitize(signature.html),
          signature.id,
          kind === "reply" && !state.belowQuote,
        );
        signatureHtmlRef.current = block.innerHTML;
      }
      syncEditor();
    },
    [inReplyTo, insertSignatureBlock, signatureKind, syncEditor],
  );

  // Signatures are optional: a failed lookup just composes without one.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void api
      .signatures()
      .then((state) => {
        if (cancelled) return;
        signatureStateRef.current = state;
        setSignatureState(state);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, seed]);

  // Re-run when the signature list arrives or the sender account changes.
  useEffect(() => {
    applyDefaultSignature();
  }, [accountId, applyDefaultSignature, signatureState]);

  // Reset the whole sheet whenever App hands us a new compose seed.
  useEffect(() => {
    if (!seed) return;
    const account =
      accounts.find((item) => item.id === seed.accountId) ?? accounts[0] ?? null;
    setAccountId(account?.id ?? "");
    accountIdRef.current = account?.id ?? "";
    editorReadyRef.current = false;
    signatureChosenRef.current = false;
    signatureHtmlRef.current = null;
    setSignatureId(null);
    setTo(recipientsFrom(seed.to));
    setCc(recipientsFrom(seed.cc));
    setBcc(recipientsFrom(seed.bcc));
    setToInput("");
    setCcInput("");
    setBccInput("");
    setShowCc(Boolean(seed.cc && recipientsFrom(seed.cc).length));
    setShowBcc(Boolean(seed.bcc && recipientsFrom(seed.bcc).length));
    setSubject(seed.subject ?? "");
    setInReplyTo(seed.inReplyTo ?? null);
    setReferences(seed.references ?? []);
    setAttachments(
      (seed.attachments ?? []).map((attachment) => ({
        ...attachment,
        key: crypto.randomUUID(),
      })),
    );
    setDraftState("idle");
    setDraftTime(null);
    setDraftWarning("");
    setFromOpen(false);
    setMoreOpen(false);
    setClosePrompt(false);
    previousFocusRef.current = null;
    setFormatBar(true);
    setLinkOpen(false);
    setLinkError("");
    setRecipientError("");
    setSendError("");
    setSending(false);
    setMarks({});
    sentRef.current = false;
    draftIdRef.current = seed.draftId ?? crypto.randomUUID();
    draftMessageIdRef.current = seed.draftMessageId ?? null;
    draftVersionRef.current += 1;
    draftPayloadRef.current = null;
    savingDraftRef.current = false;
    queuedSaveRef.current = false;
    savePromiseRef.current = null;
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    lastRangeRef.current = null;

    const initialHtml =
      seed.bodyHtml ?? (seed.bodyText ? textToHtml(seed.bodyText) : "");
    setHtml(initialHtml);
    setText(seed.bodyText ?? "");
    setBodyEmpty(htmlIsEmpty(initialHtml));

    requestAnimationFrame(() => {
      const editor = editorRef.current;
      if (editor) {
        document.execCommand("defaultParagraphSeparator", false, "p");
        editor.innerHTML = initialHtml;
        if (!initialHtml) {
          editor.innerHTML = "<p><br></p>";
          lastRangeRef.current = null;
        }
        document.execCommand("defaultParagraphSeparator", false, "p");
        editorReadyRef.current = true;
        applyDefaultSignature();
      }
      syncEditor();
      if (!recipientsFrom(seed.to).length) toInputRef.current?.focus();
      else if (!seed.subject) subjectRef.current?.focus();
      else editorRef.current?.focus();
    });
    // A new seed object is the signal to reset; accounts can arrive later.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed]);

  // Keep the rest of the app out of the tab order while the compose sheet is
  // open. The overlay itself is excluded so its controls stay interactive.
  useEffect(() => {
    if (!open) return;
    const root = document.querySelector(".app");
    if (!root) return;
    const siblings = Array.from(root.children).filter(
      (element) => !element.classList.contains("composer-overlay"),
    );
    for (const element of siblings) element.setAttribute("inert", "");
    return () => {
      for (const element of siblings) element.removeAttribute("inert");
    };
  }, [open]);

  // Accounts load asynchronously on a cold start.
  useEffect(() => {
    if (!open || accountId || !accounts.length) return;
    setAccountId(accounts[0].id);
    accountIdRef.current = accounts[0].id;
  }, [open, accountId, accounts]);

  // Addresses typed but not yet turned into chips still belong in the draft;
  // otherwise closing the window (or a crash) silently drops them.
  const effectiveTo = useMemo(
    () => mergeRecipients(to, parseAddressInput(toInput).valid),
    [to, toInput],
  );
  const effectiveCc = useMemo(
    () => mergeRecipients(cc, parseAddressInput(ccInput).valid),
    [cc, ccInput],
  );
  const effectiveBcc = useMemo(
    () => mergeRecipients(bcc, parseAddressInput(bccInput).valid),
    [bcc, bccInput],
  );

  const emptyDraft =
    !effectiveTo.length &&
    !effectiveCc.length &&
    !effectiveBcc.length &&
    !subject.trim() &&
    bodyEmpty &&
    !attachments.length;

  openRef.current = open;
  sendingRef.current = sending;
  emptyDraftRef.current = emptyDraft;

  const draftPayload = useMemo(
    () => ({
      id: draftIdRef.current,
      accountId: accountId || null,
      to: recipientList(effectiveTo),
      cc: recipientList(effectiveCc),
      bcc: recipientList(effectiveBcc),
      subject,
      html,
      text,
      attachments,
      inReplyTo,
      references,
    }),
    [
      accountId,
      effectiveTo,
      effectiveCc,
      effectiveBcc,
      subject,
      html,
      text,
      attachments,
      inReplyTo,
      references,
    ],
  );

  draftPayloadRef.current = draftPayload;

  // Typing after a save turns the "saved" badge back into an unsaved state.
  // The payload only changes when content changes, not when the save itself
  // updates the status, so this does not clear the confirmation.
  useEffect(() => {
    setDraftState((current) =>
      current === "saved" || current === "local" ? "idle" : current,
    );
  }, [draftPayload]);

  // Saving is explicit: the toolbar button (or the menu) is the only thing
  // that writes a draft. A burst of clicks is coalesced by the 3 second
  // trailing window; every save reuses the same local id and, once synced,
  // replaces the same server copy instead of piling up duplicates.
  /** Resolves to false only when the save failed; nothing to save counts as done. */
  const performDraftSave = useCallback(async (): Promise<boolean> => {
    if (!openRef.current || sendingRef.current || emptyDraftRef.current) return true;
    if (savingDraftRef.current) {
      queuedSaveRef.current = true;
      return true;
    }
    const payload = draftPayloadRef.current;
    if (!payload) return true;
    const version = draftVersionRef.current;
    const editor = editorRef.current;
    const request: Parameters<typeof api.saveDraft>[0] = {
      ...payload,
      html: editor ? editor.innerHTML : payload.html,
      text: editor ? editor.innerText : payload.text,
      previousMessageId: draftMessageIdRef.current,
    };

    savingDraftRef.current = true;
    queuedSaveRef.current = false;
    setDraftState("saving");
    setDraftWarning("");
    const task = (async () => {
      try {
        const result = await api.saveDraft(request);
        if (version !== draftVersionRef.current) return true;
        if (result.serverMessageId) {
          draftMessageIdRef.current = result.serverMessageId;
        }
        setDraftState(result.synced ? "saved" : "local");
        setDraftWarning(noticeText(result.warning) ?? "");
        setDraftTime(new Date());
        lastSaveCompletedAtRef.current = Date.now();
        return true;
      } catch (error) {
        if (version !== draftVersionRef.current) return true;
        setDraftState("error");
        setDraftWarning(describeError(error));
        lastSaveCompletedAtRef.current = Date.now();
        return false;
      } finally {
        if (version === draftVersionRef.current) {
          savingDraftRef.current = false;
          if (queuedSaveRef.current) {
            queuedSaveRef.current = false;
            const wait = Math.max(
              0,
              DRAFT_SAVE_DEBOUNCE - (Date.now() - lastSaveClickRef.current),
            );
            if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
            saveTimerRef.current = setTimeout(() => {
              saveTimerRef.current = null;
              void performDraftSaveRef.current();
            }, wait);
          }
        }
      }
    })();
    savePromiseRef.current = task;
    return task;
  }, []);
  performDraftSaveRef.current = performDraftSave;

  const requestSaveDraft = useCallback(() => {
    if (!open || sending || emptyDraft) return;
    lastSaveClickRef.current = Date.now();
    if (savingDraftRef.current) {
      queuedSaveRef.current = true;
      return;
    }
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null;
        void performDraftSaveRef.current();
      }, DRAFT_SAVE_DEBOUNCE);
      return;
    }
    if (Date.now() - lastSaveCompletedAtRef.current < DRAFT_SAVE_DEBOUNCE) {
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null;
        void performDraftSaveRef.current();
      }, DRAFT_SAVE_DEBOUNCE);
      return;
    }
    void performDraftSaveRef.current();
  }, [emptyDraft, open, sending]);

  const commitRecipients = useCallback(
    (
      kind: RecipientKind,
      current: Recipient[],
      value: string,
      setPeople: (people: Recipient[]) => void,
      setValue: (value: string) => void,
      focus?: () => void,
    ): { people: Recipient[]; ok: boolean } => {
      const parsed = parseAddressInput(value);
      if (parsed.invalid.length) {
        setRecipientError(recipientErrorText(kind, parsed.invalid));
        focus?.();
        return { people: current, ok: false };
      }
      const next = mergeRecipients(current, parsed.valid);
      if (parsed.valid.length) {
        setPeople(next);
        setValue("");
        setRecipientError("");
      }
      return { people: next, ok: true };
    },
    [],
  );

  const onRecipientKeyDown = useCallback(
    (
      event: ReactKeyboardEvent<HTMLInputElement>,
      kind: "to" | "cc" | "bcc",
      value: string,
      current: Recipient[],
      setPeople: (people: Recipient[]) => void,
      setValue: (value: string) => void,
      focus?: () => void,
    ) => {
      if (event.key === "Enter" || event.key === "," || event.key === ";") {
        event.preventDefault();
        commitRecipients(
          kind,
          current,
          value,
          setPeople,
          setValue,
          focus,
        );
      } else if (event.key === "Backspace" && !value && current.length) {
        setPeople(current.slice(0, -1));
      } else if (event.key === "Tab" && value.trim()) {
        commitRecipients(
          kind,
          current,
          value,
          setPeople,
          setValue,
          focus,
        );
      }
    },
    [commitRecipients],
  );

  const onRecipientPaste = useCallback(
    (
      event: ReactClipboardEvent<HTMLInputElement>,
      kind: "to" | "cc" | "bcc",
      current: Recipient[],
      setPeople: (people: Recipient[]) => void,
      setValue: (value: string) => void,
    ) => {
      const pasted = event.clipboardData.getData("text/plain");
      if (!/[,;\n\r]/.test(pasted)) return;
      event.preventDefault();
      setValue("");
      const parsed = parseAddressInput(pasted);
      if (parsed.invalid.length) {
        setRecipientError(recipientErrorText(kind, parsed.invalid));
      } else {
        setRecipientError("");
      }
      if (parsed.valid.length) setPeople(mergeRecipients(current, parsed.valid));
    },
    [],
  );

  const rememberSelection = useCallback(() => {
    const selection = window.getSelection();
    const editor = editorRef.current;
    if (!selection?.rangeCount || !editor) return;
    if (!editor.contains(selection.anchorNode)) return;
    lastRangeRef.current = selection.getRangeAt(0).cloneRange();
  }, []);

  const restoreSelection = useCallback(() => {
    const range = lastRangeRef.current;
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    if (!range) return;
    const selection = window.getSelection();
    if (!selection) return;
    selection.removeAllRanges();
    selection.addRange(range);
  }, []);

  const refreshMarks = useCallback(() => {
    const selection = window.getSelection();
    const editor = editorRef.current;
    if (!selection?.anchorNode || !editor?.contains(selection.anchorNode)) return;
    const block = String(document.queryCommandValue("formatBlock") || "").toLowerCase();
    setMarks({
      bold: document.queryCommandState("bold"),
      italic: document.queryCommandState("italic"),
      underline: document.queryCommandState("underline"),
      strike: document.queryCommandState("strikeThrough"),
      ul: document.queryCommandState("insertUnorderedList"),
      ol: document.queryCommandState("insertOrderedList"),
      quote: block.includes("blockquote"),
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    document.addEventListener("selectionchange", refreshMarks);
    return () => document.removeEventListener("selectionchange", refreshMarks);
  }, [open, refreshMarks]);

  const exec = useCallback(
    (command: string, value?: string) => {
      const editor = editorRef.current;
      if (!editor) return;
      editor.focus();
      document.execCommand("styleWithCSS", false, "true");
      document.execCommand(command, false, value);
      refreshMarks();
      syncEditor();
      rememberSelection();
    },
    [refreshMarks, rememberSelection, syncEditor],
  );

  const applyLink = useCallback(() => {
    const target = normalizeLink(linkInput);
    if (!target) {
      setLinkError(i18n.t("composer.link.invalid"));
      return;
    }
    restoreSelection();
    const selection = window.getSelection();
    if (selection?.isCollapsed) {
      document.execCommand(
        "insertHTML",
        false,
        `<a href="${escapeHtml(target)}">${escapeHtml(target)}</a>`,
      );
    } else {
      document.execCommand("createLink", false, target);
    }
    setLinkOpen(false);
    setLinkInput("");
    setLinkError("");
    refreshMarks();
    syncEditor();
    rememberSelection();
  }, [linkInput, refreshMarks, rememberSelection, restoreSelection, syncEditor]);

  const openLink = useCallback(() => {
    rememberSelection();
    const selection = window.getSelection();
    const anchor = selection?.anchorNode?.parentElement?.closest("a");
    setLinkInput(anchor?.getAttribute("href") ?? "https://");
    setLinkError("");
    setLinkOpen(true);
  }, [rememberSelection]);

  const clearFormatting = useCallback(() => {
    restoreSelection();
    document.execCommand("removeFormat");
    document.execCommand("unlink");
    document.execCommand("formatBlock", false, "p");
    setMarks({});
    refreshMarks();
    syncEditor();
    rememberSelection();
  }, [refreshMarks, rememberSelection, restoreSelection, syncEditor]);

  const readAttachment = useCallback(async (file: File): Promise<AttachmentItem | null> => {
    if (file.size > MAX_ATTACHMENT_BYTES) {
      setSendError(i18n.t("composer.attachment.tooLarge", { name: file.name }));
      return null;
    }
    const dataBase64 = await fileToBase64(file);
    return {
      key: crypto.randomUUID(),
      filename: file.name || "attachment",
      mimeType: file.type || "application/octet-stream",
      size: file.size,
      dataBase64,
    };
  }, []);

  const addFiles = useCallback(
    async (files: File[]) => {
      if (!files.length) return;
      setSendError("");
      setReadingFiles(true);
      try {
        let total = attachments.reduce((sum, item) => sum + item.size, 0);
        const next: AttachmentItem[] = [];
        for (const file of files) {
          if (total + file.size > MAX_TOTAL_ATTACHMENT_BYTES) {
            setSendError(i18n.t("composer.attachment.totalTooLarge"));
            break;
          }
          const item = await readAttachment(file);
          if (!item) continue;
          total += file.size;
          next.push(item);
        }
        if (next.length) {
          setAttachments((previous) => [...previous, ...next]);
        }
      } catch (error) {
        setSendError(describeError(error));
      } finally {
        setReadingFiles(false);
      }
    },
    [attachments, readAttachment],
  );

  const insertInlineImage = useCallback(
    async (file: File) => {
      if (!file.type.startsWith("image/")) return;
      if (file.size > MAX_INLINE_IMAGE_BYTES) {
        setSendError(i18n.t("composer.image.tooLarge"));
        return;
      }
      try {
        const dataUrl = await readFileAsDataUrl(file);
        restoreSelection();
        const editor = editorRef.current;
        if (!editor) return;
        // A block wrapper keeps a large image from stretching the baseline of
        // the text line it is inserted into.
        const imageHtml = `<p><img src="${dataUrl}" style="max-width:100%;height:auto;" alt=""></p><p><br></p>`;
        const hadRange = Boolean(lastRangeRef.current);
        if (!hadRange) {
          editor.insertAdjacentHTML("beforeend", imageHtml);
          const range = document.createRange();
          range.selectNodeContents(editor);
          range.collapse(false);
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
          editor.focus();
        } else {
          document.execCommand("insertHTML", false, imageHtml);
        }
        setSendError("");
        syncEditor();
        rememberSelection();
      } catch (error) {
        setSendError(describeError(error));
      }
    },
    [rememberSelection, restoreSelection, syncEditor],
  );

  const onPaste = useCallback(
    (event: ReactClipboardEvent<HTMLDivElement>) => {
      const fromFiles = Array.from(event.clipboardData.files).filter((file) =>
        file.type.startsWith("image/"),
      );
      const fromItems = Array.from(event.clipboardData.items)
        .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
        .map((item) => item.getAsFile())
        .filter((file): file is File => Boolean(file));
      const images = [...fromFiles, ...fromItems];
      if (!images.length) return;
      event.preventDefault();
      rememberSelection();
      void (async () => {
        for (const file of images) await insertInlineImage(file);
      })();
    },
    [insertInlineImage, rememberSelection],
  );

  const onDrop = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      event.preventDefault();
      setDragActive(false);
      const files = Array.from(event.dataTransfer.files);
      if (!files.length) return;
      const images = files.filter((file) => file.type.startsWith("image/"));
      const others = files.filter((file) => !file.type.startsWith("image/"));
      rememberSelection();
      void (async () => {
        for (const image of images) await insertInlineImage(image);
      })();
      if (others.length) void addFiles(others);
    },
    [addFiles, insertInlineImage, rememberSelection],
  );

  const collectRecipients = useCallback(() => {
    const toCheck = parseAddressInput(toInput);
    if (toCheck.invalid.length) {
      setRecipientError(recipientErrorText("to", toCheck.invalid));
      toInputRef.current?.focus();
      return null;
    }
    const ccCheck = parseAddressInput(ccInput);
    if (ccCheck.invalid.length) {
      setRecipientError(recipientErrorText("cc", ccCheck.invalid));
      ccInputRef.current?.focus();
      return null;
    }
    const bccCheck = parseAddressInput(bccInput);
    if (bccCheck.invalid.length) {
      setRecipientError(recipientErrorText("bcc", bccCheck.invalid));
      bccInputRef.current?.focus();
      return null;
    }
    const finalTo = mergeRecipients(to, toCheck.valid);
    const finalCc = mergeRecipients(cc, ccCheck.valid).filter(
      (person) => !finalTo.some((item) => item.address === person.address),
    );
    const finalBcc = mergeRecipients(bcc, bccCheck.valid).filter(
      (person) =>
        !finalTo.some((item) => item.address === person.address) &&
        !finalCc.some((item) => item.address === person.address),
    );
    if (!finalTo.length && !finalCc.length && !finalBcc.length) {
      setRecipientError(i18n.t("composer.recipient.required"));
      toInputRef.current?.focus();
      return null;
    }
    setTo(finalTo);
    setCc(finalCc);
    setBcc(finalBcc);
    setToInput("");
    setCcInput("");
    setBccInput("");
    setRecipientError("");
    return { to: finalTo, cc: finalCc, bcc: finalBcc };
  }, [bcc, bccInput, cc, ccInput, to, toInput]);

  const send = useCallback(async () => {
    if (!open || sending) return;
    if (sentRef.current) return;
    if (!accountId) {
      setSendError(i18n.t("composer.send.noAccount"));
      return;
    }
    const recipients = collectRecipients();
    if (!recipients) return;
    const editor = editorRef.current;
    const outgoingHtml = editor ? editor.innerHTML : html;
    const outgoingText = editor ? editor.innerText : text;
    const finalHtml = htmlIsEmpty(outgoingHtml) ? "" : outgoingHtml;
    const finalText = outgoingText.trim();

    setSending(true);
    setSendError("");
    try {
      const result = await api.send({
        accountId,
        to: recipientList(recipients.to),
        cc: recipientList(recipients.cc),
        bcc: recipientList(recipients.bcc),
        subject: subject.trim(),
        html: finalHtml,
        text: finalText,
        attachments: attachments.map(({ key: _key, ...attachment }) => attachment),
        inReplyTo,
        references,
        draftId: draftIdRef.current,
        draftMessageId: draftMessageIdRef.current,
      });
      sentRef.current = true;
      onSent({ accepted: result.accepted, warning: result.warning });
    } catch (error) {
      setSendError(describeError(error));
      setSending(false);
    }
  }, [
    accountId,
    attachments,
    collectRecipients,
    html,
    onSent,
    open,
    references,
    inReplyTo,
    sending,
    subject,
    text,
  ]);

  const requestClose = useCallback(
    async (discard = false) => {
      if (!open || sending || closingRef.current) return;
      closingRef.current = true;
      try {
        // Closing itself never saves. Still finish a save the user already
        // asked for: a click that was coalesced by the 3 second window must
        // not be dropped just because the window closed first.
        if (saveTimerRef.current || queuedSaveRef.current) {
          if (saveTimerRef.current) {
            clearTimeout(saveTimerRef.current);
            saveTimerRef.current = null;
          }
          if (savePromiseRef.current) {
            await savePromiseRef.current.catch(() => {});
          }
          if (!emptyDraftRef.current) {
            await performDraftSaveRef.current();
          }
        } else if (savePromiseRef.current) {
          await savePromiseRef.current.catch(() => {});
        }
        if (saveTimerRef.current) {
          clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        queuedSaveRef.current = false;
        if (discard) {
          const serverMessageId = draftMessageIdRef.current;
          if (serverMessageId) {
            await api.discardDraft(serverMessageId).catch(() => {});
          }
          await api.deleteDraft(draftIdRef.current).catch(() => {});
        }
        onClose({ saved: false, discarded: discard });
      } finally {
        closingRef.current = false;
      }
    },
    [onClose, open, sending],
  );

  const cancelClosePrompt = useCallback(() => {
    setClosePrompt(false);
    const previous = previousFocusRef.current;
    previousFocusRef.current = null;
    requestAnimationFrame(() => previous?.focus());
  }, []);

  /**
   * Esc, the close button and a click on the backdrop all land here. Only text
   * the user wrote asks for a confirmation: the signature is inserted on its
   * own, and content that is already saved (or being saved right now) cannot
   * be lost by closing.
   */
  const requestCloseWithConfirm = useCallback(() => {
    if (!open || sending || closingRef.current) return;
    const editor = editorRef.current;
    const hasBody = bodyHasContentWithoutSignature(editor ? editor.innerHTML : html);
    const saveInFlight = Boolean(
      saveTimerRef.current || queuedSaveRef.current || savingDraftRef.current,
    );
    const alreadySaved = draftState === "saved" || draftState === "local";
    if (!hasBody || saveInFlight || alreadySaved) {
      void requestClose();
      return;
    }
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    setClosePrompt(true);
  }, [draftState, html, open, requestClose, sending]);

  /** "Discard": drop the unsaved text and close. A copy saved earlier stays. */
  const discardAndClose = useCallback(() => {
    setClosePrompt(false);
    void requestClose();
  }, [requestClose]);

  /** "Save draft": save now, then close once the draft is stored. */
  const saveDraftAndClose = useCallback(async () => {
    if (!open || sending || closingRef.current) return;
    const version = draftVersionRef.current;
    setClosePrompt(false);
    // This explicit save replaces a click still waiting in the debounce
    // window; a save already in flight has to finish first.
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    queuedSaveRef.current = false;
    if (savePromiseRef.current) await savePromiseRef.current.catch(() => false);
    if (draftVersionRef.current !== version) return;
    const saved = await performDraftSaveRef.current();
    // A failed save keeps the window open: the status line shows the error
    // and the text is still there to retry or discard.
    if (!saved || draftVersionRef.current !== version) return;
    await requestClose();
  }, [open, requestClose, sending]);

  // Escape closes the sheet (or the nearest popover first); Cmd/Ctrl+Enter
  // sends without leaving the body.
  useEffect(() => {
    if (!open) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (closePrompt) {
          event.preventDefault();
          cancelClosePrompt();
          return;
        }
        if (fromOpen) {
          setFromOpen(false);
          return;
        }
        if (moreOpen) {
          setMoreOpen(false);
          return;
        }
        if (linkOpen) {
          setLinkOpen(false);
          return;
        }
        event.preventDefault();
        requestCloseWithConfirm();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        // The confirmation owns the keyboard while it is open.
        if (closePrompt) return;
        void send();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [
    cancelClosePrompt,
    closePrompt,
    fromOpen,
    linkOpen,
    moreOpen,
    open,
    requestCloseWithConfirm,
    send,
  ]);

  // Dismiss popovers on an outside click.
  useEffect(() => {
    if (!fromOpen && !moreOpen) return;
    const handler = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (fromOpen && !fromWrapRef.current?.contains(target)) setFromOpen(false);
      if (moreOpen && !moreWrapRef.current?.contains(target)) setMoreOpen(false);
    };
    window.addEventListener("mousedown", handler);
    return () => window.removeEventListener("mousedown", handler);
  }, [fromOpen, moreOpen]);

  if (!open) return null;

  const fromName = selectedAccount ? senderNameFor(selectedAccount) : t("composer.from.placeholder");
  const fromEmail = selectedAccount?.email ?? "";
  const fromPerson = selectedAccount
    ? { name: senderNameFor(selectedAccount), address: selectedAccount.email }
    : undefined;
  const savedTime = draftTime
    ? draftTime.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })
    : "";
  const statusLabel =
    draftState === "saving"
      ? t("composer.status.saving")
      : draftState === "saved"
        ? t("composer.status.saved", { time: savedTime ? ` ${savedTime}` : "" })
        : draftState === "local"
          ? t("composer.status.local")
          : draftState === "error"
            ? t("composer.status.error")
            : "";

  return (
    <div
      className="composer-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) requestCloseWithConfirm();
      }}
    >
      <section
        className="composer-window"
        role="dialog"
        aria-modal="true"
        aria-label={t("composer.title")}
        aria-busy={sending}
        inert={closePrompt}
      >
        <header className="composer-topbar">
          <div className="composer-top-left">
            <button
              className="composer-circle composer-close"
              title={t("common.close")}
              aria-label={t("common.close")}
              disabled={sending}
              onClick={requestCloseWithConfirm}
            >
              <CloseIcon size={16} />
            </button>
            <div className="composer-actions">
              <button
                className="composer-circle"
                title={t("composer.attach")}
                aria-label={t("composer.attach")}
                onClick={() => fileInputRef.current?.click()}
              >
                <PaperclipIcon size={17} />
              </button>
              <button
                className="composer-circle"
                title={t("composer.insertImage")}
                aria-label={t("composer.insertImage")}
                onClick={() => {
                  rememberSelection();
                  imageInputRef.current?.click();
                }}
              >
                <ImagePlusIcon size={17} />
              </button>
              <button
                className={`composer-circle ${formatBar ? "active" : ""}`}
                title={t(formatBar ? "composer.format.hide" : "composer.format.show")}
                aria-label={t("composer.format.label")}
                aria-pressed={formatBar}
                onClick={() => setFormatBar((value) => !value)}
              >
                <TypeIcon size={17} />
              </button>
              <div className="composer-more-wrap" ref={moreWrapRef}>
                <button
                  className={`composer-circle ${moreOpen ? "active" : ""}`}
                  title={t("composer.more")}
                  aria-label={t("composer.more")}
                  aria-expanded={moreOpen}
                  onClick={() => setMoreOpen((value) => !value)}
                >
                  <EllipsisIcon size={17} />
                </button>
                {moreOpen && (
                  <div className="composer-popover composer-more-menu" role="menu">
                    {signatureState && signatureState.signatures.length ? (
                      <label className="composer-more-signature">
                        <span>{t("composer.signature.label")}</span>
                        <select
                          value={signatureId ?? ""}
                          aria-label={t("composer.signature.label")}
                          onChange={(event) => {
                            setMoreOpen(false);
                            chooseSignature(event.target.value || null);
                          }}
                        >
                          <option value="">{t("composer.signature.none")}</option>
                          {signatureState.signatures.map((signature) => (
                            <option key={signature.id} value={signature.id}>
                              {signature.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                    <button
                      role="menuitem"
                      onClick={() => {
                        setMoreOpen(false);
                        setFormatBar(true);
                        clearFormatting();
                      }}
                    >
                      {t("composer.format.clearBody")}
                    </button>
                    <button
                      role="menuitem"
                      onClick={() => {
                        setMoreOpen(false);
                        fileInputRef.current?.click();
                      }}
                    >
                      {t("composer.attach")}
                    </button>
                    <button
                      className="danger"
                      role="menuitem"
                      onClick={() => {
                        setMoreOpen(false);
                        if (window.confirm(i18n.t("composer.discardConfirm"))) void requestClose(true);
                      }}
                    >
                      {t("composer.discard")}
                    </button>
                  </div>
                )}
              </div>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = "";
                void addFiles(files);
              }}
            />
            <input
              ref={imageInputRef}
              type="file"
              accept="image/*"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void insertInlineImage(file);
              }}
            />
          </div>

          <div className="composer-top-right">
            <button
              className={`composer-save ${draftState === "saving" ? "is-saving" : ""}`}
              title={t("composer.saveDraft")}
              aria-label={t("composer.saveDraft")}
              disabled={sending || emptyDraft}
              onClick={requestSaveDraft}
            >
              {draftState === "saving" ? (
                <span className="spinner composer-save-spinner" />
              ) : (
                <SaveIcon size={15} />
              )}
              <span>{t("composer.saveDraftShort")}</span>
            </button>
            {sending ? (
              <span className="composer-send-state">
                <span className="spinner composer-spinner" /> {t("composer.send.sending")}
              </span>
            ) : (
              <span
                className={`composer-draft-state ${draftState}`}
                title={draftWarning || undefined}
              >
                {statusLabel}
              </span>
            )}
            <button
              className="composer-send"
              title={t("composer.send.title")}
              aria-label={t("composer.send.label")}
              disabled={sending || !accounts.length}
              onClick={() => void send()}
            >
              {sending ? <span className="spinner composer-send-spinner" /> : <PaperPlaneIcon size={19} />}
            </button>
          </div>
        </header>

        <div className="composer-meta">
          <div className="composer-field from-field" ref={fromWrapRef}>
            <span className="composer-label">{t("composer.field.from")}</span>
            <div className="composer-from-control">
              <button
                className="composer-from"
                onClick={() => setFromOpen((value) => !value)}
                aria-haspopup="listbox"
                aria-expanded={fromOpen}
              >
                <Avatar person={fromPerson} src={selectedAccount?.avatar} size={24} />
                <span className="composer-from-name">{fromName}</span>
                {fromEmail && fromName !== fromEmail && (
                  <span className="composer-from-email">{fromEmail}</span>
                )}
                <ChevronIcon size={13} className="composer-chevron" />
              </button>
              {fromOpen && (
                <div className="composer-popover composer-from-popover" role="listbox">
                  {accounts.length ? (
                    accounts.map((account) => (
                      <button
                        key={account.id}
                        className={`composer-account ${account.id === accountId ? "active" : ""}`}
                        role="option"
                        aria-selected={account.id === accountId}
                        onClick={() => {
                          setAccountId(account.id);
                          accountIdRef.current = account.id;
                          setFromOpen(false);
                        }}
                      >
                        <Avatar
                          person={{ name: senderNameFor(account), address: account.email }}
                          src={account.avatar}
                          size={26}
                        />
                        <span className="composer-account-text">
                          <strong>{senderNameFor(account)}</strong>
                          <span>{account.email}</span>
                        </span>
                        {account.id === accountId && <CheckIcon size={15} />}
                      </button>
                    ))
                  ) : (
                    <div className="composer-account-empty">{t("composer.from.noAccounts")}</div>
                  )}
                </div>
              )}
            </div>
          </div>

          <RecipientField
            label={t("composer.field.to")}
            people={to}
            value={toInput}
            inputRef={toInputRef}
            autoFocus={!to.length}
            onChange={(value) => {
              setToInput(value);
              setRecipientError("");
            }}
            onKeyDown={(event) =>
              onRecipientKeyDown(event, "to", toInput, to, setTo, setToInput, () =>
                toInputRef.current?.focus(),
              )
            }
            onPaste={(event) => onRecipientPaste(event, "to", to, setTo, setToInput)}
            onBlur={() =>
              commitRecipients("to", to, toInput, setTo, setToInput)
            }
            onRemove={(address) => {
              setTo((previous) => previous.filter((item) => item.address !== address));
              setRecipientError("");
            }}
            trailing={
              <>
                <button
                  className={`composer-cc-toggle ${showCc ? "active" : ""}`}
                  onClick={() => {
                    setShowCc(true);
                    requestAnimationFrame(() => ccInputRef.current?.focus());
                  }}
                >
                  {t("composer.field.cc")}
                  {cc.length ? ` ${cc.length}` : ""}
                </button>
                <button
                  className={`composer-cc-toggle ${showBcc ? "active" : ""}`}
                  onClick={() => {
                    setShowBcc(true);
                    requestAnimationFrame(() => bccInputRef.current?.focus());
                  }}
                >
                  {t("composer.field.bcc")}
                  {bcc.length ? ` ${bcc.length}` : ""}
                </button>
              </>
            }
          />

          {showCc && (
            <RecipientField
              label={t("composer.field.cc")}
              people={cc}
              value={ccInput}
              inputRef={ccInputRef}
              onChange={(value) => {
                setCcInput(value);
                setRecipientError("");
              }}
              onKeyDown={(event) =>
                onRecipientKeyDown(event, "cc", ccInput, cc, setCc, setCcInput, () =>
                  ccInputRef.current?.focus(),
                )
              }
              onPaste={(event) => onRecipientPaste(event, "cc", cc, setCc, setCcInput)}
              onBlur={() => commitRecipients("cc", cc, ccInput, setCc, setCcInput)}
              onRemove={(address) =>
                setCc((previous) => previous.filter((item) => item.address !== address))
              }
            />
          )}

          {showBcc && (
            <RecipientField
              label={t("composer.field.bcc")}
              people={bcc}
              value={bccInput}
              inputRef={bccInputRef}
              onChange={(value) => {
                setBccInput(value);
                setRecipientError("");
              }}
              onKeyDown={(event) =>
                onRecipientKeyDown(event, "bcc", bccInput, bcc, setBcc, setBccInput, () =>
                  bccInputRef.current?.focus(),
                )
              }
              onPaste={(event) => onRecipientPaste(event, "bcc", bcc, setBcc, setBccInput)}
              onBlur={() => commitRecipients("bcc", bcc, bccInput, setBcc, setBccInput)}
              onRemove={(address) =>
                setBcc((previous) => previous.filter((item) => item.address !== address))
              }
            />
          )}

          <label className="composer-field subject-field">
            <span className="composer-label">{t("composer.field.subject")}</span>
            <input
              ref={subjectRef}
              className="composer-subject"
              value={subject}
              placeholder=""
              spellCheck={false}
              onChange={(event) => setSubject(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  editorRef.current?.focus();
                }
              }}
            />
          </label>

          {recipientError && (
            <div className="composer-inline-error">
              <AlertIcon size={13} /> {recipientError}
            </div>
          )}
        </div>

        {formatBar && (
          <div className="composer-formatbar" role="toolbar" aria-label={t("composer.format.bar")}>
            <FormatButton
              label={t("composer.format.bold")}
              active={marks.bold}
              onMouseDown={(event) => {
                event.preventDefault();
                rememberSelection();
              }}
              onClick={() => exec("bold")}
            >
              <span className="format-glyph" style={{ fontWeight: 750 }}>B</span>
            </FormatButton>
            <FormatButton
              label={t("composer.format.italic")}
              active={marks.italic}
              onMouseDown={(event) => {
                event.preventDefault();
                rememberSelection();
              }}
              onClick={() => exec("italic")}
            >
              <span className="format-glyph" style={{ fontStyle: "italic", fontFamily: "Georgia, serif" }}>I</span>
            </FormatButton>
            <FormatButton
              label={t("composer.format.underline")}
              active={marks.underline}
              onMouseDown={(event) => {
                event.preventDefault();
                rememberSelection();
              }}
              onClick={() => exec("underline")}
            >
              <span className="format-glyph" style={{ textDecoration: "underline" }}>U</span>
            </FormatButton>
            <FormatButton
              label={t("composer.format.strike")}
              active={marks.strike}
              onMouseDown={(event) => {
                event.preventDefault();
                rememberSelection();
              }}
              onClick={() => exec("strikeThrough")}
            >
              <span className="format-glyph" style={{ textDecoration: "line-through" }}>S</span>
            </FormatButton>
            <span className="format-sep" />
            <FormatButton
              label={t("composer.format.color")}
              onMouseDown={(event) => {
                event.preventDefault();
                rememberSelection();
              }}
              onClick={() => colorInputRef.current?.click()}
            >
              <span className="format-color">
                A<span className="format-color-bar" />
              </span>
              <input
                ref={colorInputRef}
                type="color"
                className="format-color-input"
                tabIndex={-1}
                defaultValue="#1d1d1b"
                onChange={(event) => {
                  restoreSelection();
                  exec("foreColor", event.target.value);
                }}
              />
            </FormatButton>
            <span className="format-sep" />
            <FormatButton
              label={t("composer.format.ul")}
              active={marks.ul}
              onMouseDown={(event) => {
                event.preventDefault();
                rememberSelection();
              }}
              onClick={() => exec("insertUnorderedList")}
            >
              <ListBulletIcon size={17} />
            </FormatButton>
            <FormatButton
              label={t("composer.format.ol")}
              active={marks.ol}
              onMouseDown={(event) => {
                event.preventDefault();
                rememberSelection();
              }}
              onClick={() => exec("insertOrderedList")}
            >
              <ListNumberedIcon size={17} />
            </FormatButton>
            <FormatButton
              label={t("composer.format.quote")}
              active={marks.quote}
              onMouseDown={(event) => {
                event.preventDefault();
                rememberSelection();
              }}
              onClick={() => exec("formatBlock", marks.quote ? "p" : "blockquote")}
            >
              <QuoteIcon size={17} />
            </FormatButton>
            <FormatButton
              label={t("composer.format.link")}
              active={linkOpen}
              onMouseDown={(event) => {
                event.preventDefault();
                rememberSelection();
              }}
              onClick={openLink}
            >
              <LinkIcon size={17} />
            </FormatButton>
            <FormatButton
              label={t("composer.format.clear")}
              onMouseDown={(event) => {
                event.preventDefault();
                rememberSelection();
              }}
              onClick={clearFormatting}
            >
              <EraserIcon size={17} />
            </FormatButton>
          </div>
        )}

        {linkOpen && (
          <div className="composer-linkbar">
            <LinkIcon size={15} />
            <input
              autoFocus
              value={linkInput}
              placeholder="https://example.com"
              spellCheck={false}
              onChange={(event) => {
                setLinkInput(event.target.value);
                setLinkError("");
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  applyLink();
                }
                if (event.key === "Escape") setLinkOpen(false);
              }}
            />
            {linkError && <span className="composer-link-error">{linkError}</span>}
            <button className="composer-link-apply" onClick={applyLink}>
              {t("composer.link.apply")}
            </button>
            <button
              className="composer-link-remove"
              onClick={() => {
                restoreSelection();
                document.execCommand("unlink");
                setLinkOpen(false);
                syncEditor();
              }}
            >
              {t("composer.link.remove")}
            </button>
          </div>
        )}

        <div
          className={`composer-body-wrap ${dragActive ? "drag-active" : ""}`}
          onDragOver={(event) => {
            event.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node)) return;
            setDragActive(false);
          }}
          onDrop={onDrop}
        >
          {bodyEmpty && (
            <div className="composer-placeholder" aria-hidden="true">
              {t("composer.placeholder")}
            </div>
          )}
          <div
            ref={editorRef}
            className="composer-body"
            contentEditable
            suppressContentEditableWarning
            role="textbox"
            aria-multiline="true"
            aria-label={t("composer.body")}
            onInput={syncEditor}
            onPaste={onPaste}
            onMouseUp={rememberSelection}
            onKeyUp={rememberSelection}
          />
          {dragActive && <div className="composer-drop-hint">{t("composer.dropHint")}</div>}
        </div>

        {attachments.length > 0 && (
          <div className="composer-attachments">
            {attachments.map((attachment, index) => (
              <div className="composer-attachment" key={attachment.key}>
                <span className="composer-file-icon">
                  <FileIcon size={15} />
                </span>
                <span className="composer-file-text">
                  <strong title={attachment.filename}>{attachment.filename}</strong>
                  <span>
                    {formatBytes(attachment.size)}
                    {readingFiles && index === attachments.length - 1
                      ? t("composer.attachment.reading")
                      : ""}
                  </span>
                </span>
                <button
                  className="composer-file-remove"
                  title={t("composer.attachment.remove")}
                  aria-label={t("composer.attachment.removeNamed", {
                    name: attachment.filename,
                  })}
                  onClick={() => {
                    setAttachments((previous) =>
                      previous.filter((item) => item.key !== attachment.key),
                    );
                  }}
                >
                  <CloseIcon size={12} />
                </button>
              </div>
            ))}
          </div>
        )}

        {sendError && (
          <div className="composer-error" role="alert">
            <AlertIcon size={15} />
            <span>{sendError}</span>
          </div>
        )}

        <footer className="composer-footer">
          <span className="composer-hint">
            {accounts.length
              ? t("composer.hint", { count: to.length + cc.length + bcc.length })
              : t("composer.hintNoAccount")}
          </span>
          <span className="composer-signature">Bun Mail</span>
        </footer>
      </section>

      {closePrompt && (
        <div
          className="modal-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) cancelClosePrompt();
          }}
        >
          <div
            className="modal confirm-modal"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="composer-close-title"
            aria-describedby="composer-close-message"
          >
            <header className="modal-header">
              <div className="modal-title">
                <h2 id="composer-close-title">{t("composer.closePrompt.title")}</h2>
              </div>
            </header>
            <p className="confirm-message" id="composer-close-message">
              {t("composer.closePrompt.message")}
            </p>
            <footer className="modal-footer">
              <span />
              <div className="modal-buttons">
                <button type="button" className="secondary" onClick={cancelClosePrompt}>
                  {t("common.cancel")}
                </button>
                <button type="button" className="primary danger" onClick={discardAndClose}>
                  {t("composer.closePrompt.discard")}
                </button>
                <button
                  type="button"
                  className="primary"
                  autoFocus
                  onClick={() => void saveDraftAndClose()}
                >
                  {t("composer.closePrompt.save")}
                </button>
              </div>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}

function FormatButton({
  label,
  shortcut,
  active,
  onMouseDown,
  onClick,
  children,
}: {
  label: string;
  shortcut?: string;
  active?: boolean;
  onMouseDown: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      className={`format-button ${active ? "active" : ""}`}
      title={shortcut ? `${label} (${shortcut})` : label}
      aria-label={label}
      aria-pressed={active}
      onMouseDown={onMouseDown}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function RecipientField({
  label,
  people,
  value,
  inputRef,
  autoFocus,
  onChange,
  onKeyDown,
  onPaste,
  onBlur,
  onRemove,
  trailing,
}: {
  label: string;
  people: Recipient[];
  value: string;
  inputRef: React.RefObject<HTMLInputElement | null>;
  autoFocus?: boolean;
  onChange: (value: string) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  onPaste: (event: ReactClipboardEvent<HTMLInputElement>) => void;
  onBlur: () => void;
  onRemove: (address: string) => void;
  trailing?: React.ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="composer-field recipient-field">
      <span className="composer-label">{label}</span>
      <div className="composer-recipient-box">
        <div className="composer-recipient-list">
          {people.map((person) => (
            <span className="recipient-chip" key={person.address} title={person.address}>
              <span className="recipient-chip-text">{person.address}</span>
              <button
                className="recipient-chip-remove"
                title={t("composer.recipient.remove", { address: person.address })}
                aria-label={t("composer.recipient.remove", { address: person.address })}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onRemove(person.address)}
              >
                <CloseIcon size={10} />
              </button>
            </span>
          ))}
          <input
            ref={inputRef}
            className="composer-recipient-input"
            value={value}
            autoFocus={autoFocus}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onBlur={onBlur}
          />
        </div>
        {trailing && <div className="composer-recipient-trailing">{trailing}</div>}
      </div>
    </div>
  );
}
