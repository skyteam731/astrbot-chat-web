const studioLink = document.querySelector('.studio-signin-link');
const studioStatus = document.querySelector('.studio-signin-status');
const wash = document.querySelector('.studio-signin-wash');
let studioResetTimer;

function resetStudioLogin() {
  clearTimeout(studioResetTimer);
  studioLink.removeAttribute('aria-busy');
  wash.classList.remove('is-running');
  studioStatus.textContent = '';
}

studioLink.addEventListener('click', (event) => {
  if (event.button || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
  if (studioLink.hasAttribute('aria-busy')) {
    event.preventDefault();
    return;
  }
  const bounds = studioLink.getBoundingClientRect();
  const x = bounds.left + bounds.width / 2;
  const y = bounds.top + bounds.height / 2;
  const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  wash.style.setProperty('--studio-origin-x', x + 'px');
  wash.style.setProperty('--studio-origin-y', y + 'px');
  wash.style.setProperty('--studio-cover', String(radius / 12));
  studioLink.setAttribute('aria-busy', 'true');
  wash.classList.add('is-running');
  studioStatus.textContent = '正在打开工作室登录';
  studioResetTimer = setTimeout(resetStudioLogin, 4000);
});

window.addEventListener('pageshow', resetStudioLogin);
