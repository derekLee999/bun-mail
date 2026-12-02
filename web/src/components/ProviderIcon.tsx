import type { ProviderId } from "@shared/types";
import qqMailIcon from "../assets/qqmail.png";

interface ProviderIconProps {
  provider: ProviderId;
  size?: number;
  className?: string;
}

/**
 * Fog-style provider marks. Gmail uses the official 2020 logo geometry, QQ uses
 * the official QQ Mail app mark (bundled PNG so it stays crisp offline and
 * never depends on a remote favicon), and 163 is a simplified vector redraw.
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