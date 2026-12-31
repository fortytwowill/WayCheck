"use client";

import { Anchor } from "@mantine/core";
import type { Components } from "react-markdown";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/**
 * Renders Ask AI answers. Images are reduced to their alt text so model output
 * cannot trigger external image loads, and links open in a new tab.
 */
const COMPONENTS: Components = {
  img: ({ alt }) => (alt ? <span>{alt}</span> : null),
  a: ({ href, children }) => (
    <Anchor href={href} target="_blank" rel="noreferrer">
      {children}
    </Anchor>
  ),
};

export function ChatMarkdown({ text }: { readonly text: string }) {
  return (
    <div className="ask-ai-markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={COMPONENTS}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
