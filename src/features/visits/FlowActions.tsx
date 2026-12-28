import { lazy } from "react";

// The popups are downloaded the first time one opens.
export const VitalsDialog = lazy(() => import("./FlowDialogs").then((m) => ({ default: m.VitalsDialog })));
