import { render } from 'preact';
import { App } from './App';
import './style.css';

export { App as PopupApp };

const root = document.getElementById('app');
if (root) {
  render(<App />, root);
}
