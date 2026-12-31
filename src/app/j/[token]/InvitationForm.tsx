"use client";

import { useEffect, useRef } from "react";

// A HEAD, link preview or prerender must never enroll a lead. Keep a manual
// path for browsers with scripting disabled.
export function InvitationForm({ code }: { code: string }) {
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    let submitted = false;
    function open() {
      if (document.visibilityState !== "visible" || submitted || navigator.webdriver) return;
      submitted = true;
      form.current?.requestSubmit();
    }
    open();
    document.addEventListener("visibilitychange", open);
    return () => document.removeEventListener("visibilitychange", open);
  }, []);
  return (
    <main className="flex min-h-screen items-center justify-center">
      <form ref={form} method="post" action={`/api/invitations/${code}`}>
        <button className="rounded-lg bg-brand px-5 py-3 font-bold text-white">Open my seat</button>
      </form>
    </main>
  );
}
