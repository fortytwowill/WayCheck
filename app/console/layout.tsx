import type { ReactNode } from "react";

import { AskAiDock } from "./AskAiDock";

export default function ConsoleLayout({ children }: { readonly children: ReactNode }) {
  return (
    <>
      {children}
      <AskAiDock />
    </>
  );
}
