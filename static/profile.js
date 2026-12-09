const displayNameForm = document.querySelector('#displayNameForm');
const profileStatus = document.querySelector('#profileSaveStatus');

if (displayNameForm && window.fetch) {
  displayNameForm.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = displayNameForm.querySelector('[type="submit"]');
    if (submit.disabled) return;
    const name = displayNameForm.elements.real_name;
    const values = new FormData(displayNameForm);
    profileStatus.hidden = true;
    submit.disabled = true;
    submit.textContent = '保存中…';
    try {
      const response = await fetch(displayNameForm.action, {method: 'POST', body: values});
      const url = new URL(response.url);
      if (response.redirected && url.pathname === '/login') {
        location.assign(url.href);
        return;
      }
      if (!response.ok || url.pathname !== '/' || !response.redirected) {
        throw new Error('保存失败，请刷新登录状态后重试。');
      }
      const savedName = String(values.get('real_name')).trim();
      if (name.value === values.get('real_name')) name.value = savedName;
      name.defaultValue = savedName;
      document.querySelector('.profile-avatar').textContent =
        Array.from(savedName)[0]?.toUpperCase() || name.dataset.accountInitial;
      profileStatus.classList.remove('error');
      profileStatus.classList.add('success');
      profileStatus.textContent = '资料已保存。';
    } catch (error) {
      profileStatus.classList.remove('success');
      profileStatus.classList.add('error');
      profileStatus.textContent = error instanceof TypeError ? '网络连接失败，请重试。' : error.message;
    } finally {
      profileStatus.hidden = false;
      submit.disabled = false;
      submit.textContent = '保存资料';
    }
  });
}
