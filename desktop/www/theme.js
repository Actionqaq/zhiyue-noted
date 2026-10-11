(() => {
  const storageKey = 'study-review:theme';
  const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
  let preference = null;
  let nativeSequence = 0;
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved === 'dark' || saved === 'light') preference = saved;
  } catch { /* A blocked preference store must not prevent opening notes. */ }

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    const toggle = document.getElementById('theme-toggle');
    if (toggle) {
      const action = theme === 'dark' ? '切换到浅色' : '切换到深色';
      toggle.querySelector('.theme-label').textContent = action;
      toggle.setAttribute('aria-label', action);
      toggle.title = `${action}主题`;
    }
    if (window.chrome?.webview) {
      window.chrome.webview.postMessage({
        id: `theme-${++nativeSequence}`, method: 'PUT', path: '/app/theme', body: { theme }
      });
    }
  }

  // Run before the stylesheets render, so reopening a dark window stays dark.
  applyTheme(preference || (systemTheme.matches ? 'dark' : 'light'));
  document.addEventListener('DOMContentLoaded', () => {
    applyTheme(document.documentElement.dataset.theme);
    document.getElementById('theme-toggle').addEventListener('click', () => {
      preference = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      applyTheme(preference);
      const status = document.getElementById('theme-status');
      status.textContent = preference === 'dark' ? '已切换到深色主题' : '已切换到浅色主题';
      try { localStorage.setItem(storageKey, preference); }
      catch {
        status.textContent += '，本次无法记住选择。';
        document.getElementById('theme-toggle').title = status.textContent;
      }
    });
  });
  systemTheme.addEventListener('change', event => {
    if (preference === null) applyTheme(event.matches ? 'dark' : 'light');
  });
})();
