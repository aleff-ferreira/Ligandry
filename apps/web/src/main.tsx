import './zodSetup'; // first: before any schema is built (it silences the refused `new Function` probe the page's CSP would report)
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App, installStaleAssetReload } from './app';
import './styles/base.css';

// A tab that was open during an upgrade reloads itself when a file of the old build is gone (N015): before anything can ask for one.
installStaleAssetReload();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
