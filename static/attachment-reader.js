// Only the ID, digest and confirmed line range belong in a draft or send request.
const attachmentReader = (() => {
  const states = new WeakMap();
  const sourceLimit = 1024 * 1024, textLimit = 32768;
  const size = text => new TextEncoder().encode(text).length;
  const supported = file => file.kind === 'file' && /\.(md|txt|csv|json)$/i.test(file.filename);
  const rangeLabel = spec => spec.mode === 'lines' ? '第 ' + spec.from_line + '–' + spec.to_line + ' 行' : '全文';
  function select(file, state, spec, body) {
    state.bytes = size(body);
    state.label = (spec.mode === 'lines' ? '已选' + rangeLabel(spec) : '全文可用') +
      ' · ' + Array.from(body).length.toLocaleString('zh-CN') + ' 字符';
    file.read = {...spec, sha256: state.hash};
  }

  async function prepare(file, local) {
    if (!supported(file)) return;
    const state = {label: '正在读取…'};
    states.set(file, state);
    const previous = file.read;
    try {
      if (file.size > sourceLimit) throw Error('超过 1 MiB，请拆分后上传');
      let source = local;
      if (!source) {
        const response = await fetch(chatPath('/api/attachments/' + encodeURIComponent(file.id)), {
          cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000)
        });
        if (!response.ok) throw Error('附件不可用，请重试或重新上传');
        const reader = response.body.getReader();
        const parts = [];
        let received = 0;
        while (true) {
          const {value, done} = await reader.read();
          if (done) break;
          received += value.byteLength;
          if (received > sourceLimit) {
            await reader.cancel();
            throw Error('超过 1 MiB，请拆分后上传');
          }
          parts.push(value);
        }
        source = new Blob(parts);
      }
      if (source.size > sourceLimit) throw Error('超过 1 MiB，请拆分后上传');
      const raw = await source.arrayBuffer();
      state.hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', raw)),
        n => n.toString(16).padStart(2, '0')).join('');
      if (previous && previous.sha256 !== state.hash) throw Error('内容已变化，请重新上传');
      let text;
      try { text = new TextDecoder('utf-8', {fatal:true}).decode(raw).replace(/\r\n?/g, '\n'); }
      catch { throw Error('请另存为 UTF-8 文本'); }
      if (!text.trim() || /[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) throw Error('未读到有效文字，请换用纯文本');
      state.text = text;
      delete file.read;
      if (size(text) <= textLimit) select(file, state, {mode:'full'}, text);
      else {
        state.lines = text.split('\n');
        state.label = '需选择范围 · ' + state.lines.length + ' 行';
        if (previous?.mode === 'lines') {
          const body = excerpt(state, previous.from_line, previous.to_line);
          if (body) select(file, state, previous, body);
        }
      }
    } catch (error) {
      state.error = error.name === 'Error' ? error.message : '读取失败，请重试';
      state.label = state.error;
    }
    if (pendingFiles.includes(file)) renderPendingFiles();
  }

  function excerpt(state, start, end) {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > state.lines.length) return '';
    const part = state.lines.slice(start - 1, end).join('\n');
    return part.trim() && size(part) <= textLimit ? part : '';
  }

  function preview(file, state) {
    if (busy || !state || !pendingFiles.includes(file)) return;
    if (state.error) {
      openDialog(file.filename, '<p class="dialog-copy" id="readError"></p><button class="secondary" id="retryRead">重试读取</button>');
      $('#readError').textContent = state.error;
      $('#retryRead').onclick = () => { closeDialog(); prepare(file); renderPendingFiles(); };
      return;
    }
    if (!state.text) return;
    const range = state.lines ? '<div class="read-range"><label>第 <input id="readStart" type="number" min="1" aria-label="开始行"></label>' +
      '<label>至 <input id="readEnd" type="number" min="1" aria-label="结束行"> 行</label>' +
      '<button id="applyRead" class="primary">使用选段</button></div>' : '';
    openDialog(file.filename, '<div class="read-panel">' + range +
      '<p id="readNote" role="status"></p><pre id="readPreview" tabindex="0"></pre></div>');
    const note = $('#readNote'), preview = $('#readPreview');
    if (!state.lines) {
      note.textContent = state.label + ' · 发送时将提供给当前模型';
      preview.textContent = state.text;
      return;
    }
    const start = $('#readStart'), end = $('#readEnd');
    start.max = end.max = state.lines.length;
    start.value = file.read?.from_line || 1;
    end.value = file.read?.to_line || Math.min(20, state.lines.length);
    const inspect = () => {
      const part = excerpt(state, start.valueAsNumber, end.valueAsNumber);
      $('#applyRead').disabled = !part;
      note.textContent = '共 ' + state.lines.length + ' 行 · ' + (part
        ? '选中 ' + size(part).toLocaleString() + ' 字节，确认后随问题发送'
        : '请选择有文字且不超过 32 KiB 的范围，单行过长请拆分文件');
      preview.textContent = part || state.text.slice(0, 4096);
    };
    start.oninput = end.oninput = inspect;
    inspect();
    const browse = action('查看带行号的原文', () => {
      let line = 0;
      preview.textContent = state.text.replace(/^/gm, () => (++line) + '  ');
      note.textContent = '共 ' + state.lines.length + ' 行 · 修改行号可预览选段';
      preview.scrollTop = 0;
    });
    browse.className = 'secondary';
    preview.after(browse);
    $('#applyRead').onclick = () => {
      const from_line = start.valueAsNumber, to_line = end.valueAsNumber;
      const part = excerpt(state, from_line, to_line);
      if (!part || !pendingFiles.includes(file)) return;
      select(file, state, {mode:'lines', from_line, to_line}, part);
      closeDialog();
      renderPendingFiles();
      inputEl.focus();
    };
  }

  function card(file) {
    if (!supported(file)) return null;
    const state = states.get(file);
    const button = action('', () => preview(file, state));
    button.className = 'read-card' + (state?.bytes ? '' : ' needs-read');
    const name = document.createElement('span'), status = document.createElement('small');
    name.textContent = file.filename;
    status.textContent = state?.label || '正在读取…';
    button.title = file.filename + ' · ' + status.textContent;
    button.append(name, status);
    return button;
  }

  function issue() {
    let total = 0;
    for (const file of pendingFiles) {
      if (!supported(file)) continue;
      const state = states.get(file);
      if (!state?.bytes || !file.read) return state?.label || '正在读取附件…';
      total += state.bytes;
    }
    for (const ref of window.workspaceFiles?.selected() || []) total += Number(ref.size || 0);
    return total > 65536 ? '正文合计超过 64 KiB，请移除部分文件或缩小选段。' : '';
  }
  function canScan(file) {
    return ['image/png','image/jpeg','application/pdf'].includes(file.mimetype) || /\.pdf$/i.test(file.filename);
  }

  function scanButton(file) {
    const button = action('识别文字', async () => {
      if (busy || loading || uploading || workspaceDialog.open) return notify('请等待当前操作完成。');
      if (file.size > 10485760) return notify('识别文件不能超过 10 MiB。');
      const original = pendingFiles.find(item => item.id === file.id);
      const controller = new AbortController();
      const cancel = () => controller.abort();
      const inDraft = !!original;
      openDialog('识别文字', '<div class="read-panel"><p id="ocrNote" role="status">正在本机识别中英文…</p>' +
        '<textarea hidden id="ocrText" aria-label="校对识别文字" spellcheck="false"></textarea>' +
        '<label id="ocrKeep" hidden><input type="checkbox"> 同时附上原件</label>' +
        '<button class="primary" hidden id="ocrApply">附加识别稿</button></div>', button);
      const note = $('#ocrNote'), field = $('#ocrText'), apply = $('#ocrApply'), keep = $('#ocrKeep');
      const stillOpen = () => workspaceDialog.open && note.isConnected && !controller.signal.aborted;
      workspaceDialog.addEventListener('close', cancel, {once:true});
      const timeout = setTimeout(cancel, 65000);
      uploading++;
      updateReadStatus();
      try {
        const response = await api('/api/attachments/' + encodeURIComponent(file.id) + '/ocr',
          {method:'POST',signal:controller.signal});
        if (!stillOpen()) return;
        field.value = response.text;
        field.hidden = apply.hidden = false;
        keep.hidden = !inDraft;
        note.textContent = '请校对识别结果。确认后将生成 TXT 附件。';
        apply.onclick = async () => {
          if (uploading || busy || loading || !stillOpen()) return;
          const replace = inDraft && !keep.querySelector('input').checked;
          if (!replace && pendingFiles.length >= 8) { note.textContent = '请先移除一个附件。'; return; }
          const text = field.value.trim();
          if (!text) { note.textContent = '请填写文字。'; return; }
          if (size(text) > sourceLimit) { note.textContent = '文字超过 1 MiB，请缩短。'; return; }
          const txt = new File([text], file.filename.slice(0,190) + '.ocr.txt', {type:'text/plain'});
          uploading++;
          apply.disabled = field.disabled = true;
          updateReadStatus();
          try {
            const uploaded = await uploadOne(txt);
            if (!stillOpen()) return;
            await prepare(uploaded, txt);
            if (!stillOpen()) return;
            if (states.get(uploaded)?.error) throw Error(states.get(uploaded).error);
            const index = pendingFiles.indexOf(original);
            if (replace && index >= 0) pendingFiles.splice(index, 1, uploaded);
            else pendingFiles.push(uploaded);
            renderPendingFiles();
            closeDialog();
            inputEl.focus();
          } catch (error) { note.textContent = error.message; }
          finally { uploading--; apply.disabled = field.disabled = false; updateReadStatus(); }
        };
      } catch (error) {
        if (note.isConnected) note.textContent = controller.signal.aborted ? '识别超时，请拆分文件重试。' : error.message;
      } finally {
        clearTimeout(timeout);
        uploading--;
        updateReadStatus();
      }
    });
    button.className = 'read-again scan-button';
    return button;
  }
  return {prepare, card, issue, rangeLabel, supported, canScan, scanButton};
})();
