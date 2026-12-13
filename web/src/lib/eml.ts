import type { EmlContent, EmlExportEntry } from "@shared/types";
import { isTauri, pickEmlFolder, saveEmlFile, writeEmlFile } from "./native.ts";

/** Where the files go; swappable so the run can be tested without a shell. */
export interface EmlSink {
  /** Save one message through the save panel; false when the user cancelled. */
  saveOne: (payload: EmlContent) => Promise<boolean>;
  /** One folder for a multi-message export; null when cancelled. */
  pickFolder: () => Promise<string | null>;
  /** Write one message into that folder. */
  writeOne: (folder: string, payload: EmlContent) => Promise<void>;
}

export interface EmlExportResult {
  saved: number;
  failed: number;
  cancelled: boolean;
}

/**
 * Fetch and write the messages one by one, so a message that cannot be read
 * (offline account, oversized mail) costs one file instead of the whole run.
 */
export async function runEmlExport(
  entries: EmlExportEntry[],
  load: (messageId: number) => Promise<EmlContent>,
  sink: EmlSink = defaultSink(),
): Promise<EmlExportResult> {
  if (!entries.length) return { saved: 0, failed: 0, cancelled: false };

  if (entries.length === 1) {
    const payload = await load(entries[0].messageId);
    const written = await sink.saveOne(payload);
    return written
      ? { saved: 1, failed: 0, cancelled: false }
      : { saved: 0, failed: 0, cancelled: true };
  }

  const folder = await sink.pickFolder();
  if (!folder) return { saved: 0, failed: 0, cancelled: true };

  let saved = 0;
  let failed = 0;
  for (const entry of entries) {
    try {
      const payload = await load(entry.messageId);
      await sink.writeOne(folder, payload);
      saved += 1;
    } catch {
      failed += 1;
    }
  }
  return { saved, failed, cancelled: false };
}

/** The real sink: the desktop shell's panels, or plain browser downloads. */
export function defaultSink(): EmlSink {
  if (isTauri()) {
    return {
      saveOne: async (payload) =>
        (await saveEmlFile(payload.filename, payload.contentBase64)) !== null,
      pickFolder: pickEmlFolder,
      writeOne: async (folder, payload) => {
        await writeEmlFile(folder, payload.filename, payload.contentBase64);
      },
    };
  }

  return {
    saveOne: async (payload) => {
      downloadInBrowser(payload);
      return true;
    },
    pickFolder: async () => "",
    writeOne: async (_folder, payload) => {
      downloadInBrowser(payload);
    },
  };
}

/** The browser fallback: a Blob behind a temporary download link. */
function downloadInBrowser(payload: EmlContent): void {
  const binary = atob(payload.contentBase64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  const url = URL.createObjectURL(new Blob([bytes], { type: "message/rfc822" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = payload.filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Give the download a moment before the blob is released.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
