import type { HTMLAttributes } from "react";
import { cardClass } from "./styles";

export function Card({ className = "", ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={`${cardClass} ${className}`} {...props} />;
}
