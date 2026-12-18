// The page around the dashboard: the nav darkens after scrolling, and the "How it works"
// list marks the step whose example is in view. app.js runs the dashboard itself.
(() => {
  "use strict";
  const nav = document.getElementById("nav");
  const onScroll = () => nav.classList.toggle("scrolled", window.scrollY > 8);
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  const tabs = [...document.querySelectorAll(".step-tab")];
  const byId = new Map(tabs.map((t) => [t.getAttribute("href").slice(1), t]));
  if (!("IntersectionObserver" in window) || !tabs.length) return;
  const seen = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        for (const t of tabs) t.classList.toggle("is-active", t === byId.get(e.target.id));
      }
    },
    { rootMargin: "-45% 0px -45% 0px" },
  );
  for (const id of byId.keys()) {
    const panel = document.getElementById(id);
    if (panel) seen.observe(panel);
  }
})();
