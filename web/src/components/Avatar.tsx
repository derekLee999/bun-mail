import { useState } from "react";
import type { Participant } from "@shared/types";
import { API_BASE } from "../api.ts";
import { initialsFor, personLabel } from "../lib/format.ts";

const GRADIENTS = [
  "linear-gradient(145deg, #8fb8ff 0%, #4c7cf3 100%)",
  "linear-gradient(145deg, #c9b2ff 0%, #8b5cf6 100%)",
  "linear-gradient(145deg, #ffc2b8 0%, #f26b5e 100%)",
  "linear-gradient(145deg, #a8e6c9 0%, #30a46c 100%)",
  "linear-gradient(145deg, #ffdf9e 0%, #e0a021 100%)",
  "linear-gradient(145deg, #ffc6e0 0%, #d94f9a 100%)",
  "linear-gradient(145deg, #a9dfff 0%, #2f8fd8 100%)",
  "linear-gradient(145deg, #d5d5db 0%, #8e8e96 100%)",
];

function gradientFor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return GRADIENTS[hash % GRADIENTS.length];
}

interface AvatarProps {
  person?: Participant;
  /** Explicit image (for example an account's uploaded avatar data URL). */
  src?: string;
  size?: number;
  className?: string;
}

export default function Avatar({ person, src, size = 38, className = "" }: AvatarProps) {
  const seed = person?.address || person?.name || "?";
  const label = person ? initialsFor(person).slice(0, 2) : "?";
  const domain = person?.address?.split("@")[1]?.trim().toLowerCase() ?? "";
  // Track which URL finished loading / failing instead of a plain boolean.
  // Resetting a boolean in an effect races the image's own load event when the
  // src changes at runtime (for example after changing an account avatar):
  // the event can fire before the reset, leaving the image invisible until the
  // next remount. Keying the state by URL makes it self-healing.
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  const baseUrl =
    src ||
    (domain ? `${API_BASE}/api/avatar?domain=${encodeURIComponent(domain)}&v=2` : null);
  const avatarUrl = baseUrl && baseUrl !== failedUrl ? baseUrl : null;
  const loaded = Boolean(avatarUrl && avatarUrl === loadedUrl);
  return (
    <span
      className={`avatar ${className}`}
      title={person ? personLabel(person) : undefined}
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        fontSize: Math.max(11, Math.round(size * 0.32)),
        background: gradientFor(seed),
      }}
    >
      {label}
      {avatarUrl && (
        <img
          className={`avatar-image ${loaded ? "loaded" : ""}`}
          src={avatarUrl}
          alt=""
          loading="lazy"
          draggable={false}
          onLoad={() => setLoadedUrl(avatarUrl)}
          onError={() => setFailedUrl(avatarUrl)}
        />
      )}
    </span>
  );
}
