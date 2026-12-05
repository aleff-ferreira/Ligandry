import { describe, expect, it, vi } from 'vitest';
import { KeyboardMap, displayKeys } from './keyboard';

function key(target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  Object.defineProperty(e, 'target', { value: target });
  return e;
}

describe('keyboard map (UX_SPEC 2.7)', () => {
  it('runs a two-key sequence and a single key outside text fields only', () => {
    const map = new KeyboardMap();
    const go = vi.fn();
    const single = vi.fn();
    map.register({ id: 'go-home', keys: 'g h', description: 'ui.keys.go_home', handler: go });
    map.register({ id: 'new', keys: 'n', description: 'ui.keys.new_screen', handler: single });
    const body = document.createElement('div');
    map.handle(key(body, { key: 'g' }));
    map.handle(key(body, { key: 'h' }));
    expect(go).toHaveBeenCalledTimes(1);
    map.handle(key(body, { key: 'n' }));
    expect(single).toHaveBeenCalledTimes(1);
    const input = document.createElement('input');
    map.handle(key(input, { key: 'n' }));
    expect(single).toHaveBeenCalledTimes(1);
  });
  it('keeps Ctrl chords working inside text fields and honours the single-key switch', () => {
    const enabled = { value: false };
    const map = new KeyboardMap({ singleKeysEnabled: () => enabled.value });
    const palette = vi.fn();
    const single = vi.fn();
    map.register({ id: 'palette', keys: 'ctrl+k', description: 'ui.keys.palette', handler: palette, allowInTextField: true });
    map.register({ id: 'rail', keys: '[', description: 'ui.keys.rail', handler: single });
    const input = document.createElement('input');
    map.handle(key(input, { key: 'k', ctrlKey: true }));
    expect(palette).toHaveBeenCalledTimes(1);
    map.handle(key(document.createElement('div'), { key: '[' }));
    expect(single).not.toHaveBeenCalled();
    enabled.value = true;
    map.handle(key(document.createElement('div'), { key: '[' }));
    expect(single).toHaveBeenCalledTimes(1);
  });
  it('formats keys for display', () => {
    expect(displayKeys('ctrl+k')).toEqual([['Ctrl', 'K']]);
    expect(displayKeys('g h')).toEqual([['G'], ['H']]);
  });
});

// F242: a chord without Shift is not a chord with Shift. `ctrl+z` also matched Ctrl+Shift+Z, so wherever undo was registered before redo (the Freeze
// assistant), redo undid; every new pair of shortcuts would have repeated it. A letter shortcut also fired on its capital (Shift+N).
describe('keyboard map and the Shift key', () => {
  const body = () => document.createElement('div');

  it('keeps Ctrl+Z and Ctrl+Shift+Z apart, whichever was registered first, as a browser reports them (key "Z" with Shift)', () => {
    for (const order of ['undo first', 'redo first']) {
      const map = new KeyboardMap();
      const undo = vi.fn();
      const redo = vi.fn();
      const defs = [
        { id: 'u', keys: 'ctrl+z', description: 'ui.keys.undo', handler: undo },
        { id: 'r', keys: 'ctrl+shift+z', description: 'ui.keys.redo', handler: redo },
      ];
      for (const def of order === 'undo first' ? defs : [...defs].reverse()) map.register(def);
      map.handle(key(body(), { key: 'Z', ctrlKey: true, shiftKey: true }));
      expect([order, undo.mock.calls.length, redo.mock.calls.length]).toEqual([order, 0, 1]);
      map.handle(key(body(), { key: 'z', ctrlKey: true }));
      expect([order, undo.mock.calls.length, redo.mock.calls.length]).toEqual([order, 1, 1]);
    }
  });

  it('does not fire a letter shortcut on its capital, and still fires it with Caps Lock on', () => {
    const map = new KeyboardMap();
    const fresh = vi.fn();
    map.register({ id: 'new', keys: 'n', description: 'ui.keys.new_screen', handler: fresh });
    map.handle(key(body(), { key: 'N', shiftKey: true }));
    expect(fresh).not.toHaveBeenCalled();
    map.handle(key(body(), { key: 'N' }));
    expect(fresh).toHaveBeenCalledTimes(1);
    map.handle(key(body(), { key: 'n' }));
    expect(fresh).toHaveBeenCalledTimes(2);
  });

  it('does not run a two-key sequence typed with Shift', () => {
    const map = new KeyboardMap();
    const go = vi.fn();
    map.register({ id: 'go-home', keys: 'g h', description: 'ui.keys.go_home', handler: go });
    map.handle(key(body(), { key: 'G', shiftKey: true }));
    map.handle(key(body(), { key: 'h' }));
    expect(go).not.toHaveBeenCalled();
  });

  it('still takes a shortcut written with Shift when Shift is down, and not when it is not', () => {
    const map = new KeyboardMap();
    const redo = vi.fn();
    map.register({ id: 'r', keys: 'ctrl+shift+z', description: 'ui.keys.redo', handler: redo });
    map.handle(key(body(), { key: 'z', ctrlKey: true }));
    expect(redo).not.toHaveBeenCalled();
    map.handle(key(body(), { key: 'Z', ctrlKey: true, shiftKey: true }));
    expect(redo).toHaveBeenCalledTimes(1);
  });

  it('leaves punctuation to the layout: ? is typed with Shift on most keyboards and without it on some, and both work', () => {
    const map = new KeyboardMap();
    const sheet = vi.fn();
    map.register({ id: 'sheet', keys: '?', description: 'ui.keys.sheet', handler: sheet });
    map.handle(key(body(), { key: '?', shiftKey: true }));
    map.handle(key(body(), { key: '?' }));
    expect(sheet).toHaveBeenCalledTimes(2);
  });

  it('does not take Shift+Enter or Shift+Arrow for Enter or the Alt+Arrow of the wizard', () => {
    const map = new KeyboardMap();
    const open = vi.fn();
    const next = vi.fn();
    map.register({ id: 'open', keys: 'enter', description: 'ui.keys.open', handler: open });
    map.register({ id: 'next', keys: 'alt+arrowright', description: 'ui.keys.next', handler: next, allowInTextField: true });
    map.handle(key(body(), { key: 'Enter', shiftKey: true }));
    map.handle(key(body(), { key: 'ArrowRight', altKey: true, shiftKey: true }));
    expect(open).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    map.handle(key(body(), { key: 'Enter' }));
    map.handle(key(body(), { key: 'ArrowRight', altKey: true }));
    expect(open).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledTimes(1);
  });
});
