import { render } from 'preact';
import '../content/style.css';
import './style.css';
import { TranslatorApp } from './App';

const root = document.getElementById('app');
if (root) {
  render(<TranslatorApp />, root);
}
