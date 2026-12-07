// F201: the Problems page reads the ledger page of either shape the server answers and writes its rows as a CSV, one line per pair.
import { describe, expect, it } from 'vitest';
import { ledgerCsv, ledgerPageOf, ledgerRowKey, rowIsRetryable } from './ledger';

describe('ledgerPageOf', () => {
  it('reads the real ledger document: rows are a Page inside the document', () => {
    const page = ledgerPageOf({ counts: {}, groups: [], rows: { rows: [{ ligand: 'a', engine: 'e1', status: 'failed' }], next_cursor: 'c1', total: 7 } });
    expect(page).toEqual({ rows: [{ ligand: 'a', engine: 'e1', status: 'failed' }], next: 'c1', total: 7 });
  });

  it('reads the flat page the demo server sends', () => {
    const page = ledgerPageOf({ rows: [{ ligand: 'a', status: 'done' }], next_cursor: null, total: 1 });
    expect(page).toEqual({ rows: [{ ligand: 'a', status: 'done' }], next: null, total: 1 });
  });

  it('has nothing for a document without rows', () => {
    expect(ledgerPageOf({})).toEqual({ rows: [], next: null, total: null });
  });
});

describe('ledgerRowKey', () => {
  it('tells the same molecule in two engines apart', () => {
    expect(ledgerRowKey({ ligand: 'aa', engine: 'apibroken', status: 'failed' })).not.toBe(ledgerRowKey({ ligand: 'aa', engine: 'apibroken2', status: 'failed' }));
    expect(ledgerRowKey({ ligand: 'aa', status: 'failed' })).toBe(ledgerRowKey({ ligand: 'aa', status: 'failed' }));
  });
});

describe('rowIsRetryable', () => {
  it('follows the server\'s own verdict and, without one, the states a retry takes up again', () => {
    expect(rowIsRetryable({ ligand: 'a', status: 'failed', retryable: false })).toBe(false);
    expect(rowIsRetryable({ ligand: 'a', status: 'failed', retryable: true })).toBe(true);
    for (const status of ['failed', 'invalid', 'not_attempted']) expect(rowIsRetryable({ ligand: 'a', status })).toBe(true);
    for (const status of ['prep_failed', 'skipped', 'done']) expect(rowIsRetryable({ ligand: 'a', status })).toBe(false);
  });
});

describe('ledgerCsv', () => {
  it('writes a header and one line per molecule and engine, with the engine\'s own message', () => {
    const csv = ledgerCsv([
      { ligand: 'aa', engine: 'apibroken', status: 'failed', scope: 'ligand', code: 'ENGINE_EXIT', message: 'exit 3: ', raw: '', flags: [], retryable: true },
      { ligand: 'aa', engine: 'apibroken2', status: 'failed', scope: 'ligand', code: 'ENGINE_EXIT', message: 'exit 3: ', raw: null, flags: ['ENGINE_DISAGREES', 'RIGID_BODY'], retryable: false },
    ]);
    expect(csv.split('\n')).toEqual([
      'ligand,engine,status,scope,code,message,raw,flags,retryable',
      'aa,apibroken,failed,ligand,ENGINE_EXIT,exit 3: ,,,true',
      'aa,apibroken2,failed,ligand,ENGINE_EXIT,exit 3: ,,ENGINE_DISAGREES|RIGID_BODY,false',
      '',
    ]);
  });

  it('quotes commas, quotes and line breaks so a message can never split a row', () => {
    const csv = ledgerCsv([{ ligand: 'x,y', engine: 'e', status: 'failed', message: 'He said "no"\nand left', raw: 'a,b' }]);
    expect(csv.split('\n').slice(1, 3).join('\n')).toBe('"x,y",e,failed,,,"He said ""no""\nand left","a,b",,');
  });

  it('is only the header for a ledger without rows', () => {
    expect(ledgerCsv([])).toBe('ligand,engine,status,scope,code,message,raw,flags,retryable\n');
  });
});
