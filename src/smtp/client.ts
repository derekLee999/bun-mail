// A small SMTP client for the three supported providers. It speaks just
// enough of RFC 5321 (EHLO, AUTH LOGIN/PLAIN, MAIL, RCPT, DATA, QUIT) and
// enforces TLS certificate validation for real sends.

import { createConnection, isIP, type Socket } from "node:net";
import { connect as tlsConnect, type TLSSocket } from "node:tls";
import type { ErrorParams } from "../../shared/errors.ts";
import { AppError } from "../errors.ts";

export type SmtpAuth =
  | { user: string; pass: string }
  | { user: string; accessToken: string };

export interface SmtpOptions {
  host: string;
  port: number;
  /** Implicit TLS on 465 for Gmail / QQ / 163. Tests use false. */
  secure?: boolean;
  /** Upgrade a plaintext 587 connection with STARTTLS before AUTH. */
  starttls?: boolean;
  auth?: SmtpAuth;
  envelopeFrom: string;
  recipients: string[];
  message: string;
  timeoutMs?: number;
  heloName?: string;
  /** Only for a local test server; production always verifies certificates. */
  rejectUnauthorized?: boolean;
}

export interface SmtpResult {
  accepted: string[];
}

type Stage =
  | "connect"
  | "greeting"
  | "ehlo"
  | "auth"
  | "mail"
  | "rcpt"
  | "data"
  | "quit"
  | "unknown";

export class SmtpError extends AppError {
  constructor(
    code: string,
    params: ErrorParams | undefined,
    readonly stage: Stage,
    /** The SMTP reply code, when the failure came from a server response. */
    readonly responseCode?: number,
    /** The server's own text; the user sees it through `params.detail`. */
    readonly detail?: string,
  ) {
    super(code, params, 502);
    this.name = "SmtpError";
  }
}

interface SmtpResponse {
  code: number;
  lines: string[];
  text: string;
}

function responseText(lines: string[]): string {
  return lines
    .map((line) => line.replace(/^\d{3}[- ]?/, "").trim())
    .filter(Boolean)
    .join(" ");
}

function smtpFailure(stage: Stage, response: SmtpResponse): SmtpError {
  const server = responseText(response.lines);
  // Every translation embeds `detail`, so the reply code stands in for a
  // response that carried no text of its own.
  const detail = server || `SMTP ${response.code}`;
  if (stage === "auth" || [530, 534, 535, 538].includes(response.code)) {
    return new SmtpError("smtp.auth_failed", { detail }, "auth", response.code, server);
  }
  if (response.code === 552 || response.code === 452) {
    return new SmtpError("smtp.message_too_large", { detail }, stage, response.code, server);
  }
  if (stage === "rcpt") {
    return new SmtpError("smtp.recipient_rejected", { detail }, stage, response.code, server);
  }
  if (stage === "data") {
    return new SmtpError("smtp.message_rejected", { detail }, stage, response.code, server);
  }
  const code =
    stage === "greeting"
      ? "smtp.greeting_rejected"
      : stage === "mail"
        ? "smtp.mail_from_rejected"
        : "smtp.server_response_invalid";
  const reply = server ? `${response.code}: ${server}` : `${response.code}`;
  return new SmtpError(code, { detail: reply }, stage, response.code, server);
}

function networkFailure(stage: Stage, error: unknown, host: string, port: number): SmtpError {
  const code = (error as NodeJS.ErrnoException)?.code ?? "";
  const message = error instanceof Error ? error.message : String(error);
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
    return new SmtpError("smtp.host_not_found", { host }, stage);
  }
  if (code === "ECONNREFUSED") {
    return new SmtpError("smtp.connection_refused", { host, port }, stage);
  }
  if (code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT") {
    return new SmtpError("smtp.connect_timeout", { host }, stage);
  }
  if (
    /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS|EPROTO/i.test(code) ||
    /certificate|tls|ssl/i.test(message)
  ) {
    return new SmtpError("smtp.tls_failed", { detail: message }, stage);
  }
  return new SmtpError("send.failed", { detail: message }, stage);
}

class SmtpConnection {
  private socket: Socket | TLSSocket | null = null;
  private buffer = "";
  private lines: SmtpResponse[] = [];
  private waiter:
    | {
        resolve: (value: SmtpResponse) => void;
        reject: (error: Error) => void;
        timer: ReturnType<typeof setTimeout>;
      }
    | null = null;
  private closed = false;
  private pendingLines: string[] = [];
  private readonly timeoutMs: number;

  constructor(
    private readonly host: string,
    private readonly port: number,
    timeoutMs: number,
  ) {
    this.timeoutMs = timeoutMs;
  }

  async connect(secure: boolean, rejectUnauthorized: boolean): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const onConnect = () => resolve();
      const onError = (error: Error) => reject(networkFailure("connect", error, this.host, this.port));
      if (secure) {
        const socket = tlsConnect(
          {
            host: this.host,
            port: this.port,
            // Node rejects an IP literal as TLS ServerName (SNI); omit it and
            // still validate against the certificate chain.
            servername: isIP(this.host) ? undefined : this.host,
            rejectUnauthorized,
          },
          onConnect,
        );
        this.socket = socket;
        socket.once("error", onError);
      } else {
        const socket = createConnection({ host: this.host, port: this.port }, onConnect);
        this.socket = socket;
        socket.once("error", onError);
      }
      this.attachSocket();
    });
  }

  /**
   * Wrap the existing plaintext socket in TLS after a successful STARTTLS
   * command. Only call this once the server has replied 220 to STARTTLS.
   */
  async upgradeToTls(rejectUnauthorized: boolean): Promise<void> {
    const plain = this.socket;
    if (!plain) throw new SmtpError("smtp.not_connected", undefined, "connect");
    plain.removeAllListeners("data");
    plain.removeAllListeners("error");
    plain.removeAllListeners("close");
    // Nothing may be buffered between the 220 and the TLS handshake.
    this.buffer = "";
    this.pendingLines = [];
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        reject(networkFailure("connect", error, this.host, this.port));
      };
      const socket = tlsConnect(
        {
          socket: plain as Socket,
          servername: isIP(this.host) ? undefined : this.host,
          rejectUnauthorized,
        },
        () => {
          socket.off("error", onError);
          resolve();
        },
      );
      socket.once("error", onError);
      this.socket = socket;
      this.closed = false;
      this.attachSocket();
    });
  }

  private attachSocket(): void {
    const socket = this.socket;
    if (!socket) return;
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => this.onData(chunk));
    socket.on("error", (error: Error) =>
      this.failPending(networkFailure("unknown", error, this.host, this.port)),
    );
    socket.on("close", () => {
      this.closed = true;
      this.failPending(new SmtpError("smtp.connection_closed", undefined, "unknown"));
    });
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let index = this.buffer.indexOf("\n");
    while (index >= 0) {
      const raw = this.buffer.slice(0, index);
      this.buffer = this.buffer.slice(index + 1);
      const line = raw.replace(/\r$/, "");
      const match = line.match(/^(\d{3})([- ])(.*)$/);
      if (match) {
        this.pendingLines.push(line);
        if (match[2] === " ") {
          const response: SmtpResponse = {
            code: Number(match[1]),
            lines: this.pendingLines,
            text: responseText(this.pendingLines),
          };
          this.pendingLines = [];
          this.deliver(response);
        }
      } else if (this.pendingLines.length) {
        // Some servers wrap long diagnostic text without repeating the code.
        this.pendingLines.push(line);
      }
      index = this.buffer.indexOf("\n");
    }
  }

  private deliver(response: SmtpResponse): void {
    if (this.waiter) {
      const waiter = this.waiter;
      this.waiter = null;
      clearTimeout(waiter.timer);
      waiter.resolve(response);
    } else {
      this.lines.push(response);
    }
  }

  private failPending(error: SmtpError): void {
    if (this.waiter) {
      const waiter = this.waiter;
      this.waiter = null;
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  readResponse(stage: Stage): Promise<SmtpResponse> {
    const queued = this.lines.shift();
    if (queued) return Promise.resolve(queued);
    if (this.closed) {
      return Promise.reject(new SmtpError("smtp.connection_closed", undefined, stage));
    }
    return new Promise<SmtpResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.waiter) return;
        this.waiter = null;
        reject(
          new SmtpError(
            "smtp.response_timeout",
            { seconds: Math.round(this.timeoutMs / 1000) },
            stage,
          ),
        );
        this.destroy();
      }, this.timeoutMs);
      this.waiter = { resolve, reject, timer };
    });
  }

  async command(line: string, stage: Stage): Promise<SmtpResponse> {
    const socket = this.socket;
    if (!socket) throw new SmtpError("smtp.not_connected", undefined, "connect");
    await new Promise<void>((resolve, reject) => {
      socket.write(`${line}\r\n`, (error) => {
        if (error) reject(networkFailure(stage, error, this.host, this.port));
        else resolve();
      });
    });
    return this.readResponse(stage);
  }

  async writeData(message: string): Promise<SmtpResponse> {
    const socket = this.socket;
    if (!socket) throw new SmtpError("smtp.not_connected", undefined, "connect");
    const normalized = message.replace(/\r?\n/g, "\r\n").replace(/\r\n$/, "");
    const stuffed = normalized
      .split("\r\n")
      .map((line) => (line.startsWith(".") ? `.${line}` : line))
      .join("\r\n");
    await new Promise<void>((resolve, reject) => {
      socket.write(`${stuffed}\r\n.\r\n`, (error) => {
        if (error) reject(networkFailure("data", error, this.host, this.port));
        else resolve();
      });
    });
    return this.readResponse("data");
  }

  async close(): Promise<void> {
    const socket = this.socket;
    this.socket = null;
    if (!socket) return;
    this.closed = true;
    try {
      socket.end();
    } catch {
      // ignore
    }
    this.failPending(new SmtpError("smtp.connection_closed", undefined, "unknown"));
  }

  destroy(): void {
    this.socket?.destroy();
    this.socket = null;
    this.closed = true;
  }
}

export function xoauth2Token(user: string, accessToken: string): string {
  return Buffer.from(`user=${user}\x01auth=Bearer ${accessToken}\x01\x01`, "utf8").toString(
    "base64",
  );
}

async function authenticate(
  connection: SmtpConnection,
  auth: SmtpAuth,
  capabilities: Set<string>,
): Promise<void> {
  if ("accessToken" in auth) {
    if (!capabilities.has("XOAUTH2")) {
      throw new SmtpError("smtp.xoauth2_unsupported", undefined, "auth");
    }
    const token = xoauth2Token(auth.user, auth.accessToken);
    const response = await connection.command(`AUTH XOAUTH2 ${token}`, "auth");
    if (response.code === 334) {
      // The server sent a base64 error challenge; an empty line terminates it.
      await connection.command("", "auth").catch(() => {});
      throw new SmtpError("smtp.microsoft_auth_rejected", undefined, "auth", response.code);
    }
    if ([235, 503].includes(response.code)) return;
    throw smtpFailure("auth", response);
  }
  const login = capabilities.has("LOGIN");
  const plain = capabilities.has("PLAIN");
  if (!login && !plain) {
    throw new SmtpError("smtp.auth_mechanism_unsupported", undefined, "auth");
  }
  if (login) {
    let response = await connection.command("AUTH LOGIN", "auth");
    if (response.code !== 334) throw smtpFailure("auth", response);
    response = await connection.command(Buffer.from(auth.user, "utf8").toString("base64"), "auth");
    if (response.code !== 334) throw smtpFailure("auth", response);
    response = await connection.command(Buffer.from(auth.pass, "utf8").toString("base64"), "auth");
    if (![235, 503].includes(response.code)) throw smtpFailure("auth", response);
    return;
  }
  const token = Buffer.from(`\0${auth.user}\0${auth.pass}`, "utf8").toString("base64");
  const response = await connection.command(`AUTH PLAIN ${token}`, "auth");
  if (![235, 503].includes(response.code)) throw smtpFailure("auth", response);
}

function capabilitiesFrom(response: SmtpResponse): Set<string> {
  const caps = new Set<string>();
  for (const line of response.lines) {
    const body = line.replace(/^\d{3}[- ]?/, "").trim();
    const match = body.match(/^(AUTH(?:=|\s+))(.+)$/i);
    if (match) {
      for (const mechanism of match[2].split(/\s+/)) {
        caps.add(mechanism.toUpperCase());
      }
      continue;
    }
    const keyword = body.split(/\s+/)[0]?.toUpperCase();
    if (keyword) caps.add(keyword);
  }
  caps.delete("");
  return caps;
}

export async function sendSmtp(options: SmtpOptions): Promise<SmtpResult> {
  const timeoutMs = options.timeoutMs ?? 45_000;
  const heloName = options.heloName ?? "bunmail.local";
  const connection = new SmtpConnection(options.host, options.port, timeoutMs);
  try {
    try {
      await connection.connect(options.secure !== false, options.rejectUnauthorized !== false);
    } catch (error) {
      if (error instanceof SmtpError) throw error;
      throw networkFailure("connect", error, options.host, options.port);
    }

    let response = await connection.readResponse("greeting");
    if (response.code !== 220) throw smtpFailure("greeting", response);

    response = await connection.command(`EHLO ${heloName}`, "ehlo");
    if (response.code !== 250) {
      response = await connection.command(`HELO ${heloName}`, "ehlo");
      if (response.code !== 250) throw smtpFailure("ehlo", response);
    }
    let capabilities = capabilitiesFrom(response);

    if (options.starttls && options.secure === false) {
      if (!capabilities.has("STARTTLS")) {
        throw new SmtpError("smtp.starttls_unsupported", undefined, "ehlo");
      }
      response = await connection.command("STARTTLS", "ehlo");
      if (response.code !== 220) throw smtpFailure("ehlo", response);
      await connection.upgradeToTls(options.rejectUnauthorized !== false);
      response = await connection.command(`EHLO ${heloName}`, "ehlo");
      if (response.code !== 250) throw smtpFailure("ehlo", response);
      capabilities = capabilitiesFrom(response);
    }

    if (options.auth) await authenticate(connection, options.auth, capabilities);

    const from = options.envelopeFrom.replace(/[<>\r\n]/g, "").trim();
    response = await connection.command(`MAIL FROM:<${from}>`, "mail");
    if (response.code !== 250) throw smtpFailure("mail", response);

    const accepted: string[] = [];
    const rejected: Array<{ address: string; response: SmtpResponse }> = [];
    for (const recipient of options.recipients) {
      const address = recipient.replace(/[<>\r\n]/g, "").trim();
      response = await connection.command(`RCPT TO:<${address}>`, "rcpt");
      if ([250, 251, 252].includes(response.code)) {
        accepted.push(address);
      } else {
        rejected.push({ address, response });
      }
    }
    if (rejected.length) {
      const first = rejected[0];
      const error = smtpFailure("rcpt", first.response);
      throw new SmtpError(
        "smtp.recipients_rejected",
        {
          addresses: rejected.map((item) => item.address).join(", "),
          detail: error.detail || `SMTP ${first.response.code}`,
        },
        "rcpt",
        first.response.code,
        error.detail,
      );
    }

    response = await connection.command("DATA", "data");
    if (response.code !== 354) throw smtpFailure("data", response);

    response = await connection.writeData(options.message);
    if (response.code !== 250) throw smtpFailure("data", response);

    try {
      response = await connection.command("QUIT", "quit");
      void response;
    } catch {
      // The message was accepted; a dropped QUIT connection is harmless.
    }
    return { accepted };
  } finally {
    await connection.close();
  }
}
