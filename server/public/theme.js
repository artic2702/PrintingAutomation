// Runs before the page is drawn, so the wrong theme never flashes.
// The choice is kept on this computer: "light", "dark" or "windows".
(() => {
  const windows = matchMedia("(prefers-color-scheme: dark)");
  const saved = () => { try { return localStorage.getItem("theme") ?? "light"; } catch { return "light"; } };
  const show = (choice) => { document.documentElement.dataset.theme = choice === "windows" ? (windows.matches ? "dark" : "light") : choice; };
  window.theme = {
    get: saved,
    set(choice) { try { localStorage.setItem("theme", choice); } catch { /* private window: only for now */ } show(choice); },
  };
  windows.addEventListener("change", () => show(saved()));
  addEventListener("storage", () => show(saved())); // changed in another window
  show(saved());
})();
