// Saving text as a file the person chooses to keep (components.lock, the install log). The browser writes it through a
// Blob link, so nothing leaves this computer and no server path is involved (SEC-8).
export function saveTextFile(name: string, text: string, type = 'text/plain;charset=utf-8'): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
