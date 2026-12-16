(() => {
  const script = document.currentScript;
  const account = script?.dataset.account || 'anonymous';
  const key = `chat-theme:${account}`;
  const root = document.documentElement;
  const systemTheme = window.matchMedia?.('(prefers-color-scheme: dark)');
  let choice = 'system';

  try {
    const saved = localStorage.getItem(key);
    if (saved === 'light' || saved === 'dark') choice = saved;
  } catch {}

  function apply() {
    root.dataset.theme = choice === 'system' ? (systemTheme?.matches ? 'dark' : 'light') : choice;
    const button = document.getElementById('themeSwitch');
    if (button) button.textContent = root.dataset.theme === 'dark' ? '浅色模式' : '深色模式';
  }

  apply();
  document.addEventListener('DOMContentLoaded', apply);
  systemTheme?.addEventListener?.('change', () => { if (choice === 'system') apply(); });

  document.addEventListener('click', event => {
    const button = event.target.closest?.('#themeSwitch');
    if (!button) return;
    choice = root.dataset.theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem(key, choice); } catch {}
    apply();
    const menu = document.getElementById('workspaceMenu');
    if (menu) {
      if ('open' in menu) menu.open = false;
      else menu.close?.();
    }
  });
})();
