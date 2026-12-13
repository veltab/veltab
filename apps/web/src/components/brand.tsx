export function BrandMark({ size = 26 }: { size?: number }) {
  return (
    <img
      src="/logo.svg"
      alt="Veltab"
      width={size}
      height={size}
      className="shrink-0 rounded-[6px]"
    />
  );
}
