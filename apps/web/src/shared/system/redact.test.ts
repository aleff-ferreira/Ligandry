// AC-SETUP.INSTALL-05: secrets never appear in the log drawer, the copy or the saved file; and the support report keeps
// the home folder as ~ and holds no token (UX_SPEC 3.10.2).
import { describe, expect, it } from 'vitest';
import { buildSupportReport } from './report';
import { homeToTilde, redactLine } from './redact';

describe('redactLine', () => {
  it('hides credentials in proxy URLs', () => {
    expect(redactLine('HTTPS_PROXY=http://alice:hunter2@proxy.example:3128')).not.toContain('hunter2');
    expect(redactLine('HTTPS_PROXY=http://alice:hunter2@proxy.example:3128')).toContain('proxy.example:3128');
  });
  it('hides bearer tokens and key=value secrets', () => {
    expect(redactLine('Authorization: Bearer abcdef0123456789abcdef')).not.toContain('abcdef0123456789abcdef');
    expect(redactLine('token=ghp_aaaaaaaaaaaaaaaaaaaaaaaa')).not.toContain('ghp_');
    expect(redactLine('password: "s3cret value"')).not.toContain('s3cret');
  });
  it('hides the one-time setup token in a URL fragment', () => {
    expect(redactLine('opened http://127.0.0.1:8000/#t=0123456789abcdef0123456789abcdef')).not.toContain('0123456789abcdef0123456789abcdef');
  });
  it('leaves ordinary lines alone', () => {
    const line = '[ 48%] Building CUDA object src/kernels.cu.o';
    expect(redactLine(line)).toBe(line);
  });
});

describe('support report', () => {
  it('writes the home folder as ~ and carries no user name or token', () => {
    const text = buildSupportReport({
      heading: 'Ligandry 0.1.0 support report',
      host: ['System: Ubuntu 24.04'],
      checks: [{ id: 'P01', title: 'This computer', status: 'ok', detail: 'Ubuntu 24.04' }],
      failing: { component: 'AutoDock-GPU', step: 'Build', code: 'E_BUILD_FAILED', message: 'The compiler stopped' },
      logTail: ['cd /home/aleff/.ligandry/build', 'token=ghp_aaaaaaaaaaaaaaaaaaaaaaaa'],
    });
    expect(text).toContain('~/.ligandry/build');
    expect(text).not.toContain('aleff');
    expect(text).not.toContain('ghp_');
  });
  it('keeps only the last lines of the log', () => {
    const lines = Array.from({ length: 100 }, (_, i) => `line ${i}`);
    const text = buildSupportReport({ heading: 'h', host: [], checks: [], logTail: lines, tail: 5 });
    expect(text).toContain('line 99');
    expect(text).not.toContain('line 94');
  });
  it('rewrites /root and /Users too', () => {
    expect(homeToTilde('/root/x /Users/bob/y')).toBe('~/x ~/y');
  });
});
