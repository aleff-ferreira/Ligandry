// SETUP.TEST (UX_SPEC 3.6 Test, route /setup/test): "Making sure each part really works". The tests are real: an engine
// docks a tiny molecule, the preparation tools prepare one. `--version` is not a test. A part whose test fails reads
// "Installed but not working" with the decoded reason and a Repair button, never "Installed" (AC-TEST-01), and the test
// that ran is named on its row.
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';

import { copy } from '../../shared/messages';
import { usePrimaryAction } from '../../shared/shell';
import { ToolOutput, installText, useDoctorRun, type DoctorRow } from '../../shared/system';
import { Button, ErrorPanel, Skeleton, StatusPill } from '../../shared/ui';
import { SetupFrame } from './SetupFrame';

const GROUPS: DoctorRow['group'][] = ['engine', 'prep', 'record', 'test_screen'];

function decodedCause(row: DoctorRow): string | null {
  const decoded = row.smoke_test?.decoded;
  if (!decoded) return null;
  return installText(decoded.code, 'cause', { engine: row.title, library: decoded.library ?? '', need: decoded.need ?? '', have: decoded.have ?? '' });
}

function TestRow({ row }: { row: DoctorRow }) {
  const [open, setOpen] = useState(false);
  const failed = row.status === 'fix' || row.status === 'blocked' || row.smoke_test?.status === 'failed';
  const test = row.smoke_test;
  const repair = row.fixes.find((f) => f.kind === 'install' || f.kind === 'retry') ?? row.fixes[0];
  const cause = failed ? (decodedCause(row) ?? row.detail) : row.detail;
  return (
    <li className="space-y-2 rounded-2 border border-line-2 bg-surface-1 px-4 py-3" data-test-row={row.id} data-status={failed ? 'failed' : row.status}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-[500] text-ink">{row.title}</span>
        {failed ? <StatusPill kind="failure" word={installText('S35', 'chip') ?? ''} /> : row.status === 'pending' ? <StatusPill kind="running" word={copy('ui.setup.test.testing')} /> : <StatusPill kind={row.status === 'note' ? 'info' : 'ok'} word={copy('ui.setup.test.works')} />}
      </div>
      <p className="text-sm text-ink-2">{cause}</p>
      {test ? (
        <p className="text-xs text-ink-3" data-test-name="">
          {copy('ui.setup.test.test_named', { test: test.title })}
        </p>
      ) : null}
      {failed ? (
        <div className="flex flex-wrap items-center gap-2">
          {row.group === 'engine' ? (
            <Link to="/engines/$id" params={{ id: row.id }} className="no-underline">
              <Button size="sm" variant="primary">
                {repair?.label ?? copy('ui.setup.test.repair')}
              </Button>
            </Link>
          ) : (
            <Link to="/engines" className="no-underline">
              <Button size="sm" variant="primary">
                {repair?.label ?? copy('ui.setup.test.repair')}
              </Button>
            </Link>
          )}
          {test && test.log_tail.length > 0 ? (
            <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
              {open ? copy('ui.setup.test.hide_details') : copy('ui.setup.test.show_details')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {open && test ? <ToolOutput text={test.log_tail.join('\n')} label={copy('ui.setup.test.output')} /> : null}
    </li>
  );
}

export function SetupTestPage() {
  const navigate = useNavigate();
  const doctor = useDoctorRun();
  const started = useRef(false);

  // The tests run on arrival: this step exists to run them (3.6 Test).
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    doctor.run();
  }, [doctor]);

  const rows = doctor.rows.filter((r) => GROUPS.includes(r.group));
  const finish = () => void navigate({ to: '/setup/done' });
  usePrimaryAction(doctor.running ? null : finish);

  return (
    <SetupFrame step="test" screen="SETUP.TEST" title={copy('ui.setup.test.title')}>
      <p className="text-ink-2">{copy('ui.setup.test.body')}</p>
      {doctor.error ? (
        <ErrorPanel
          error={doctor.error}
          alert
          actions={
            <Button variant="primary" size="sm" onClick={() => doctor.run()}>
              {copy('ui.action.try_again')}
            </Button>
          }
        />
      ) : doctor.running && rows.length === 0 ? (
        <div className="space-y-2" aria-busy="true">
          <p className="text-sm text-ink-2" role="status">
            {copy('ui.setup.test.running')}
          </p>
          <Skeleton lines={4} label={copy('ui.state.loading')} />
        </div>
      ) : (
        <>
          {doctor.running ? (
            <p className="text-sm text-ink-2" role="status">
              {copy('ui.setup.test.running')}
            </p>
          ) : null}
          <ul className="space-y-2" aria-label={copy('ui.setup.test.title')}>
            {rows.map((row) => (
              <TestRow key={row.id} row={row} />
            ))}
          </ul>
          {!doctor.running && rows.length === 0 ? <p className="text-sm text-ink-2">{copy('ui.setup.test.none')}</p> : null}
        </>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <Button onClick={() => doctor.run()} loading={doctor.running}>
          {copy('ui.setup.test.again')}
        </Button>
        <Button variant="primary" onClick={finish} disabledReason={doctor.running ? copy('ui.setup.test.wait') : undefined}>
          {copy('ui.setup.test.finish')}
        </Button>
      </div>
    </SetupFrame>
  );
}

