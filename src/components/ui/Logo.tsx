import { BrandMark } from "./BrandMark";

export function Logo() {
  return (
    <div className="flex items-center gap-2.5">
      <BrandMark />
      <span className="text-lg font-bold text-ink">QlinicPal</span>
    </div>
  );
}
