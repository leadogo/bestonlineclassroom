"use client";

import { useEffect, useRef, useState } from "react";
import { confirmationUrl } from "@/lib/challenge-confirmation";

export function Scheduler({ href }: { href: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(620);

  useEffect(() => {
    // Handle the inline widget's messages ourselves. The stock script forwards
    // the entire parent query string and follows arbitrary redirect targets.
    function receive(event: MessageEvent) {
      if (event.origin !== "https://app.iclosed.io" || !frame.current || event.source !== frame.current.contentWindow) return;
      const data = event.data;
      if (data?.type === "openInParentTab") {
        const destination = confirmationUrl(data.url, new URL(href).searchParams.get("utm_term"));
        if (destination) window.location.assign(destination);
      } else if (data?.type === "iclosed.widget_height" && typeof data.height === "string") {
        const pixels = Number.parseFloat(data.height);
        if (Number.isFinite(pixels)) setHeight(Math.max(400, Math.min(2400, Math.ceil(pixels))));
      } else if (data?.type === "scrollIntoView") {
        frame.current.scrollIntoView({ block: "start" });
      }
    }
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [href]);

  return (
    <>
      {/* Cross-origin iframes can emit load even on failure. Keep the escape link visible above the frame. */}
      <p className="mb-3 text-center text-sm text-[#52677d]">
        <a href={href} referrerPolicy="no-referrer" className="font-semibold text-[#235d8e] underline underline-offset-2">Open booking calendar</a>
      </p>
      <iframe
        ref={frame}
        title="Book a call with Book More Showings"
        className="w-full rounded-xl border-0"
        height={height}
        sandbox="allow-forms allow-scripts allow-same-origin allow-popups"
        referrerPolicy="no-referrer"
        src={href + "&embedType=inline"}
      />
    </>
  );
}
