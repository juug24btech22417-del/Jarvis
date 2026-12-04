"use client";

import { useRef } from "react";

export function useDeliveryDraft() {
  const draft = useRef<{ recipient: string; message: string; key: string } | null>(null);
  function keyFor(recipient: string, message: string) {
    if (!draft.current || draft.current.recipient !== recipient || draft.current.message !== message) {
      draft.current = { recipient, message, key: crypto.randomUUID() };
    }
    return draft.current.key;
  }
  return { keyFor, clear: () => { draft.current = null; } };
}
