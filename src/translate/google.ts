import {
  googleCode,
  type TranslateFormat,
  type TranslateTarget,
} from "../../shared/translate.ts";
import { AppError } from "../errors.ts";

/**
 * Google's web translation endpoint. It accepts the segments as repeated `q`
 * form fields and answers with one `[translated, detectedLanguage]` row per
 * segment. No API key is needed.
 *
 * The endpoint is undocumented. A self-hosted Google-compatible proxy can be
 * selected with BUN_MAIL_GOOGLE_TRANSLATE_URL.
 */
const DEFAULT_ENDPOINT = "https://translate.googleapis.com/translate_a/t";
const ENDPOINT = process.env.BUN_MAIL_GOOGLE_TRANSLATE_URL || DEFAULT_ENDPOINT;

const MAX_BATCH_ITEMS = 40;
const MAX_BATCH_CHARS = 10_000;
const REQUEST_TIMEOUT_MS = 25_000;

interface Batch {
  start: number;
  items: string[];
}

export function batches(segments: readonly string[]): Batch[] {
  const result: Batch[] = [];
  let start = 0;
  let items: string[] = [];
  let chars = 0;

  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index] ?? "";
    if (
      items.length > 0 &&
      (items.length >= MAX_BATCH_ITEMS || chars + segment.length > MAX_BATCH_CHARS)
    ) {
      result.push({ start, items });
      start = index;
      items = [];
      chars = 0;
    }
    items.push(segment);
    chars += segment.length;
  }
  if (items.length > 0) result.push({ start, items });
  return result;
}

function firstString(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = firstString(item);
      if (found !== null) return found;
    }
  }
  return null;
}

/** Normalise translate_a/t's nested arrays into one translation per row. */
export function parseGooglePayload(payload: unknown): Array<string | null> {
  if (!Array.isArray(payload)) {
    throw new AppError("translate.google_payload_invalid", undefined, 502);
  }
  return payload.map((row) => {
    if (Array.isArray(row)) return firstString(row);
    if (typeof row === "string") return row;
    return null;
  });
}

async function translateBatch(
  batch: Batch,
  target: TranslateTarget,
  format: TranslateFormat,
): Promise<string[]> {
  const url = new URL(ENDPOINT);
  url.searchParams.set("client", "gtx");
  url.searchParams.set("sl", "auto");
  url.searchParams.set("tl", googleCode(target));
  if (format === "html") url.searchParams.set("format", "html");

  const body = new URLSearchParams();
  for (const segment of batch.items) body.append("q", segment);

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
        accept: "application/json",
        "user-agent": "BunMail/0.1",
      },
      body: body.toString(),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new AppError("translate.google_network_error", { detail: reason }, 502);
  }

  if (!response.ok) {
    throw new AppError("translate.google_http_error", { status: response.status }, 502);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new AppError("translate.google_response_not_json", undefined, 502);
  }

  const rows = parseGooglePayload(payload);
  if (rows.length !== batch.items.length) {
    throw new AppError("translate.google_segment_count_mismatch", undefined, 502);
  }

  return rows.map((row, index) =>
    row && row.trim() ? row : (batch.items[index] ?? ""),
  );
}

/** Translate segments in order, splitting them into small POST requests. */
export async function translateGoogle(
  segments: readonly string[],
  target: TranslateTarget,
  format: TranslateFormat,
): Promise<string[]> {
  const output = new Array<string>(segments.length);
  for (const batch of batches(segments)) {
    const translated = await translateBatch(batch, target, format);
    translated.forEach((text, index) => {
      output[batch.start + index] = text;
    });
  }
  return output;
}

export const googleTranslateEndpoint = ENDPOINT;