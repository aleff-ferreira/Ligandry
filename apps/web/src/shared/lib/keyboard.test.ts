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
