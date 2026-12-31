/** Copies the text that `read` gives. The button says for two seconds how it went. */
export function copyOnClick(button: HTMLButtonElement, read: () => string | Promise<string>): void {
  const label = button.textContent;
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(await read());
      button.textContent = 'Copied';
    } catch {
      button.textContent = 'Copy failed';
    }
    setTimeout(() => {
      button.textContent = label;
    }, 2000);
  };
  button.addEventListener('click', () => void copy());
}
