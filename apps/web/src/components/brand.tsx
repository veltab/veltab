import { Badge } from "@veltab/ui/components/ui/badge";

/** Shell brand block: mark + wordmark + edition badge. */
export function BrandBlock() {
  return (
    <>
      <BrandMark size={26} />
      <span className="text-[17px] font-semibold tracking-tight group-data-[collapsible=icon]:hidden">
        Veltab
      </span>
      <Badge variant="secondary" className="group-data-[collapsible=icon]:hidden">
        OSS
      </Badge>
    </>
  );
}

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
