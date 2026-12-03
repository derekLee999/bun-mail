import type { SVGProps } from "react";

type TranslateIconProps = SVGProps<SVGSVGElement> & { size?: number };

/** The 文/A mark used by Fog's translate action. */
export default function TranslateIcon({ size = 18, ...rest }: TranslateIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      {...rest}
    >
      <text
        x="1.4"
        y="16.4"
        fill="currentColor"
        stroke="none"
        fontSize="13"
        fontWeight="600"
        fontFamily="'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif"
      >
        文
      </text>
      <path
        d="M13.4 19.2 16.8 10l3.4 9.2M14.65 16.1h4.3"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}