export function BrandMark({ size = 24 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="vt-g" x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#5e6ad2" />
          <stop offset="100%" stopColor="#38bdf8" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="28" height="28" rx="8" fill="url(#vt-g)" fillOpacity="0.16" stroke="url(#vt-g)" strokeWidth="1.6" />
      <path d="M9 10.5L16 22.5L23 10.5" stroke="url(#vt-g)" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M12.5 10.5H19.5" stroke="#38bdf8" strokeWidth="2" strokeLinecap="round" strokeOpacity="0.7" />
    </svg>
  );
}
