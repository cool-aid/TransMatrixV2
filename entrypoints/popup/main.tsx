import { render } from 'preact';

export function PopupApp() {
  return (
    <main>
      <h1>TransMatrix</h1>
    </main>
  );
}

const root = document.getElementById('app');
if (root) {
  render(<PopupApp />, root);
}
