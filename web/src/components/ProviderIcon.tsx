import type { ProviderId } from "@shared/types";
import qqMailIcon from "../assets/qqmail.png";

interface ProviderIconProps {
  provider: ProviderId;
  size?: number;
  className?: string;
}

/**
 * Provider marks. Gmail uses the official 2020 logo geometry and QQ uses the
 * official QQ Mail app mark (bundled PNG so it stays crisp offline and never
 * depends on a remote favicon). Outlook, iCloud Mail and the generic IMAP
 * option are simplified vector marks in the same visual weight as the
 * hand-drawn 163 seal.
 */
export default function ProviderIcon({
  provider,
  size = 36,
  className = "",
}: ProviderIconProps) {
  if (provider === "gmail") {
    return (
      <svg
        width={size}
        height={(size * 66) / 88}
        viewBox="52 42 88 66"
        className={`provider-icon provider-icon-gmail ${className}`}
        aria-hidden="true"
        focusable="false"
      >
        <path fill="#4285f4" d="M58 108h14V74L52 59v43c0 3.32 2.69 6 6 6" />
        <path fill="#34a853" d="M120 108h14c3.32 0 6-2.69 6-6V59l-20 15" />
        <path fill="#fbbc04" d="M120 48v26l20-15v-8c0-7.42-8.47-11.65-14.4-7.2" />
        <path fill="#ea4335" d="M72 74V48l24 18 24-18v26L96 92" />
        <path
          fill="#c5221f"
          d="M52 51v8l20 15V48l-5.6-4.2c-5.94-4.45-14.4-.22-14.4 7.2"
        />
      </svg>
    );
  }

  if (provider === "qq") {
    return (
      <img
        src={qqMailIcon}
        width={size}
        height={size}
        alt=""
        draggable={false}
        className={`provider-icon provider-icon-qq ${className}`}
      />
    );
  }

  if (provider === "outlook") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 48 48"
        className={`provider-icon provider-icon-outlook ${className}`}
        aria-hidden="true"
        focusable="false"
      >
        <defs>
          <linearGradient id="provider-outlook-bg" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#35b5f5" />
            <stop offset="0.55" stopColor="#1279d8" />
            <stop offset="1" stopColor="#0a4fbe" />
          </linearGradient>
        </defs>
        <rect x="4" y="4" width="40" height="40" rx="10" fill="url(#provider-outlook-bg)" />
        <path
          d="M12.5 16.2 24 24.6l11.5-8.4"
          fill="none"
          stroke="#ffffff"
          strokeOpacity="0.6"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="24" cy="29.2" r="6.6" fill="none" stroke="#ffffff" strokeWidth="4.3" />
      </svg>
    );
  }

  if (provider === "icloud") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 48 48"
        className={`provider-icon provider-icon-icloud ${className}`}
        aria-hidden="true"
        focusable="false"
      >
        <defs>
          <linearGradient id="provider-icloud-bg" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#8ed4ff" />
            <stop offset="0.5" stopColor="#4aa9ff" />
            <stop offset="1" stopColor="#1f7cec" />
          </linearGradient>
        </defs>
        <rect x="4" y="4" width="40" height="40" rx="11" fill="url(#provider-icloud-bg)" />
        <rect x="11.5" y="17.5" width="25" height="15.5" rx="3.4" fill="#ffffff" />
        <path
          d="M13 19.4 24 27l11-7.6"
          fill="none"
          stroke="#4aa9ff"
          strokeWidth="1.9"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  if (provider === "imap") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 48 48"
        className={`provider-icon provider-icon-imap ${className}`}
        aria-hidden="true"
        focusable="false"
      >
        <path d="M8 21.5h27a5 5 0 0 1 5 5V37H13a5 5 0 0 1-5-5V21.5z" fill="#8e8e93" />
        <path
          d="M8.6 21.5A9.4 9.4 0 0 1 18 12.6h10.2a9.4 9.4 0 0 1 9.4 8.9"
          fill="none"
          stroke="#8e8e93"
          strokeWidth="3.2"
          strokeLinecap="round"
        />
        <rect x="13.4" y="24.4" width="10.2" height="3.7" rx="1.85" fill="#ffffff" />
        <path
          d="M29 37v6.4M22 43.4h13"
          fill="none"
          stroke="#8e8e93"
          strokeWidth="3.4"
          strokeLinecap="round"
        />
        <path
          d="M40 20v9"
          fill="none"
          stroke="#8e8e93"
          strokeWidth="2.6"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      className={`provider-icon provider-icon-163 ${className}`}
      aria-hidden="true"
      focusable="false"
    >
      <text
        x="24"
        y="38.5"
        textAnchor="middle"
        fontSize="39"
        fontWeight="700"
        fontFamily="'Songti SC', 'STSong', 'Noto Serif CJK SC', serif"
        fill="#d8222b"
      >
        易
      </text>
    </svg>
  );
}