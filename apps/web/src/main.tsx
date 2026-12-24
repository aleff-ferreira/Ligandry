import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App, installStaleAssetReload } from './app';
import { applyEffects } from './shared/shell';
import './styles/base.css';

// A tab that was open during an upgrade reloads itself when a file of the old build is gone (N015): before anything can ask for one.
installStaleAssetReload();
// The tier of the surfaces (full or light) is set before the first render, so the first picture is the one that stays.
applyEffects();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
