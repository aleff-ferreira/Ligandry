import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { StructureEditor } from './StructureEditor';
import { label } from './model';
import { storeDrawing } from './sketchTransfer';

function StandaloneEditor() {
  const [error, setError] = useState(false);
  return <main className="sk-standalone">
    <StructureEditor onUse={(mol) => {
      try {
        storeDrawing(mol);
        window.location.assign('/protonation?from=sketch');
      } catch {
        setError(true);
      }
    }} />
    {error && <p role="alert">{label('sketch_storage')}</p>}
  </main>;
}
createRoot(document.getElementById('root')!).render(<StandaloneEditor />);
