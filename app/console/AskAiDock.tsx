import { useEffect, useMemo, useRef, useState } from "react";
    let active = true;
    let latestRefresh = 0;
    const refresh = () => {
      const refreshId = ++latestRefresh;
      void sendJson<{ companyId: string; enabled: boolean; maxMessages: number; maxMessageChars: number }>("/api/console/ask-ai", "GET").then((sent) => {
        if (!active || refreshId !== latestRefresh) return;
        if (sent.ok && sent.body) {
          if (currentCompanyId.current !== null && currentCompanyId.current !== sent.body.companyId) {
            chat.setMessages([]);
            chat.clearError();
            setInput("");
          }
          currentCompanyId.current = sent.body.companyId;
          setCompanyId(sent.body.companyId);
        }
        if (sent.ok && sent.body?.enabled) {
          setLimits({ maxMessages: sent.body.maxMessages, maxMessageChars: sent.body.maxMessageChars });
        } else {
          setLimits(null);
          setOpened(false);
        }
      });
    };
    refresh();
    window.addEventListener("waycheck:ai-settings-saved", refresh);
      active = false;
      window.removeEventListener("waycheck:ai-settings-saved", refresh);
  }, [chat.clearError, chat.setMessages]);
  const setMessages = chat.setMessages;
    setMessages((messages) => {
  }, [chatError, setMessages]);
      <Drawer opened={opened} onClose={() => setOpened(false)} title="Ask AI" position="right" size="md">
                    : "Ask AI could not finish that response. Try again."}