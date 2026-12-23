"use client";

import { useEffect } from "react";

import { reportCrash } from "@/components/crash-report";
import { CrashContent } from "@/components/crash-view";

interface CrashPageProps {
  readonly error: unknown;
  readonly retry: () => void;
}

export default function CrashPage({ error, retry }: CrashPageProps) {
  useEffect(() => {
    reportCrash(error, "page");
  }, [error]);

  return <CrashContent onRetry={retry} />;
}
