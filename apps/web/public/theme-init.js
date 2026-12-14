(function () {
  try {
    var saved = localStorage.getItem('nexus-theme');
    var dark = saved ? saved === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
    document.body.classList.toggle('dark', dark);
  } catch (e) {
    /* Storage blocked: stay light. */
  }
})();
