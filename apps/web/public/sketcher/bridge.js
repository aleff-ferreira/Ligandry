/* The editor and all its assets run on the local Ligandry server. */
window.jsmeOnLoad = function () {
  const editor = new window.JSApplet.JSME('editor', '100%', '100%', { options: 'autoez,stereo' });
  function publish() {
    window.parent.postMessage({ kind: 'ligandry-sketch', smiles: editor.smiles() }, window.location.origin);
  }
  editor.setCallBack('AfterStructureModified', publish);
  window.addEventListener('message', function (event) {
    if (event.origin !== window.location.origin || event.source !== window.parent) return;
    if (event.data?.kind === 'ligandry-sketch-load' && typeof event.data.mol === 'string') {
      editor.readMolFile(event.data.mol);
      publish();
    }
  });
  window.parent.postMessage({ kind: 'ligandry-sketch-ready' }, window.location.origin);
};
