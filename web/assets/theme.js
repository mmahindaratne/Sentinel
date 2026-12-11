// Loaded in <head> so the theme applies before first paint.
(function () {
  var saved = null;
  try { saved = localStorage.getItem("sentinel-theme"); } catch (e) {}
  var light = saved ? saved === "light"
    : !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches);
  if (light) document.documentElement.setAttribute("data-theme", "light");
})();
