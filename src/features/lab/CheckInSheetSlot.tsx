import { lazy, Suspense, type ComponentProps } from "react";

const CheckInSheet = lazy(() => import("./CheckInSheet").then((m) => ({ default: m.CheckInSheet })));

/** The sheet's code is downloaded the first time it opens. */
export function CheckInSheetSlot(props: ComponentProps<typeof CheckInSheet>) {
  return <Suspense fallback={null}><CheckInSheet {...props} /></Suspense>;
}
