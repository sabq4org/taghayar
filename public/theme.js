try {
  var theme = localStorage.getItem("taghayar.theme");
  if (theme === "dark" || theme === "light") document.documentElement.dataset.theme = theme;
} catch (e) {}
