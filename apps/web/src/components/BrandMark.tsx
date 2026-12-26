import type { CSSProperties } from "react";

type BrandMarkProps = { size?: number; className?: string; orbit?: boolean };

export function BrandMark({ size = 24, className = "", orbit = false }: BrandMarkProps) {
  const style = { "--brand-size": size + "px" } as CSSProperties;
  const gradientId = "munyar-gradient-" + className.replace(/\\s+/g, "-");
  return (
    <div className={"munyar-brand " + className} style={style} aria-label="MUNYAR">
      <svg className="munyar-brand-symbol" width={size} height={size} viewBox="0 0 48 48" role="img" aria-hidden="true">
        <defs>
          <linearGradient id={gradientId} x1="7" y1="5" x2="41" y2="44" gradientUnits="userSpaceOnUse">
            <stop stopColor="#C4B5FD" />
            <stop offset="1" stopColor="#7565E8" />
          </linearGradient>
        </defs>
        <path d="M24 4.5c-10.77 0-19.5 7.93-19.5 17.72 0 5.18 2.46 9.84 6.38 13.08l-1.1 7.4 8.16-3.16c1.93.57 3.97.87 6.06.87 10.77 0 19.5-7.93 19.5-17.72S34.77 4.5 24 4.5Z" fill={"url(#" + gradientId + ")"} />
        <path d="m12.5 27.8 7.7-9.2 5.2 5.3 5.8-7.1" fill="none" stroke="#fff" strokeWidth="3.1" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="31.3" cy="16.8" r="2.1" fill="#fff" />
      </svg>
      {orbit && <span className="munyar-brand-orbit" aria-hidden="true" />}
    </div>
  );
}
