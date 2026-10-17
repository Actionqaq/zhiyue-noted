const pending = new Map();
let sequence = 0;

if (window.chrome?.webview) {
  window.chrome.webview.addEventListener('message', event => {
    const message = event.data;
    const request = pending.get(message?.id);
    if (!request) return;
    pending.delete(message.id);
    clearTimeout(request.timer);
    const { status, body } = message;
    request.resolve({ status, ok: status >= 200 && status < 300,
      json: async () => body, text: async () => body == null ? '' : typeof body === 'string' ? body : JSON.stringify(body) });
  });
}

export async function request(path, options = {}) {
  if (!window.chrome?.webview) throw new Error('请从桌面程序打开这个知识库。');
  let body = options.body ?? null;
  if (body instanceof FormData) {
    const file = body.get('file');
    if (!(file instanceof File)) throw new Error('请选择封面图片。');
    if (file.size > 5 * 1024 * 1024) throw new Error('封面图片不能超过5MB。');
    body = { dataUrl: await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('无法读取这张图片。'));
      reader.readAsDataURL(file);
    }) };
  } else if (typeof body === 'string') body = JSON.parse(body);
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = options.timeoutMs === null ? null : setTimeout(() => {
      pending.delete(id);
      reject(new Error('暂时未收到保存结果，请重新读取确认后再操作。'));
    }, options.timeoutMs ?? 30000);
    pending.set(id, { resolve, reject, timer });
    try { window.chrome.webview.postMessage({ id, method: options.method || 'GET', path, body }); }
    catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
  });
}
