// One 3D view for the whole molecule page, which the tabs share. The view is rendered once, into a host element that the page keeps for as
// long as it lives (a React portal), and each tab that shows it gives the host a place: the canvas, the camera, the surface and the
// picks are the same ones when the person goes from Pose and 3D to Contacts, and the view is not made again.
import { useLayoutEffect, useRef, useState } from "react";

/** The element the 3D view is rendered into. It is made once, and it is `display: contents`, so it takes no place of its own. */
export function useStageHost(): HTMLElement | null {
  const [host] = useState<HTMLElement | null>(() => {
    if (typeof document === "undefined") return null;
    const el = document.createElement("div");
    el.style.display = "contents";
    el.dataset.stageHost = "";
    return el;
  });
  return host;
}

/** A place for the view: while it is on the page, the host is in it. */
export function StageSlot({ host, className }: { host: HTMLElement | null; className?: string }) {
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const place = slot.current;
    if (!place || !host) return;
    place.appendChild(host);
    return () => {
      if (host.parentNode === place) place.removeChild(host);
    };
  }, [host]);
  return <div ref={slot} className={className} data-stage-slot="" />;
}
