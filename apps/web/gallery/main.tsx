// The gallery entry point. It mounts the design system only: no router, no session and no API, so a component that
// needs server data is represented by its own states here and by its screen in the page matrix instead (13.5).
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../src/styles/base.css';
import { Gallery } from './Gallery';

createRoot(document.getElementById('gallery-root')!).render(
  <StrictMode>
    <Gallery />
  </StrictMode>,
);
