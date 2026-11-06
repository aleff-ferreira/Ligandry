// The log drawer's body (UX_SPEC 3.6 Install): a virtualised, filterable list of the install log with Copy and Save.
// Tokens and proxy credentials are redacted in what is shown, copied and saved (AC-SETUP.INSTALL-05); the server
// redacts the file too. Lines of stderr carry the word `stderr`, so a stream is never told apart by colour alone.
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowDown, Check, Copy, Download } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { copy } from '../messages';
import { Button, Select, cn, useCopy } from '../ui';
import { saveTextFile } from './download';
import { redactLine } from './redact';

export interface LogLine {
  id: string | number;
  text: string;
  component?: string | null;
  stream?: string | null;
}

export interface LogViewerProps {
  lines: LogLine[];
  /** The parts the log can be filtered by. */
  parts: { id: string; title: string }[];
  /** `''` means every part. */
  component: string;
  /** `''` means both streams. */
  stream: string;
  onFilter: (next: { component: string; stream: string }) => void;
  /** Where the full text lives (`<prefix>/logs/install-<id>.log`). */
  logPath?: string | null;
  saveName?: string;
  loading?: boolean;
  /** Older lines exist on the server and are not loaded here. */
  hasOlder?: boolean;
  onLoadOlder?: () => void;
  /** Tests give the virtualiser a size, because jsdom has no layout. */
  initialRect?: { width: number; height: number };
  className?: string;
}

const ROW_HEIGHT = 20;

export function LogViewer({ lines, parts, component, stream, onFilter, logPath, saveName = 'install.log', loading, hasOlder, onLoadOlder, initialRect, className }: LogViewerProps) {
  const scroller = useRef<HTMLDivElement | null>(null);
  const [following, setFollowing] = useState(true);
  const { copied, copyText } = useCopy();

  const visible = useMemo(
    () =>
      lines
        .filter((l) => (component === '' || !l.component || l.component === component) && (stream === '' || !l.stream || l.stream === stream))
        .map((l) => ({ ...l, text: redactLine(l.text) })),
    [lines, component, stream],
  );

  const virtualizer = useVirtualizer({
    count: visible.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 16,
    initialRect,
  });

  useEffect(() => {
    if (following && visible.length > 0) virtualizer.scrollToIndex(visible.length - 1, { align: 'end' });
  }, [following, visible.length, virtualizer]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    setFollowing(el.scrollTop + el.clientHeight >= el.scrollHeight - ROW_HEIGHT);
  };

  const text = () => visible.map((l) => l.text).join('\n');
  const save = () => saveTextFile(saveName, text());

  const items = virtualizer.getVirtualItems();
  return (
    <div className={cn('flex min-h-0 flex-col gap-3', className)} data-log-viewer="">
      <div className="flex flex-wrap items-end gap-3">
        <Select
          label={copy('install.log.component')}
          value={component}
          onChange={(value) => onFilter({ component: value, stream })}
          options={[{ value: '', label: copy('install.log.all_parts') }, ...parts.map((p) => ({ value: p.id, label: p.title }))]}
          className="min-w-44"
        />
        <Select
          label={copy('install.log.stream')}
          value={stream}
          onChange={(value) => onFilter({ component, stream: value })}
          options={[
            { value: '', label: copy('install.log.both_streams') },
            { value: 'stdout', label: copy('install.log.stdout') },
            { value: 'stderr', label: copy('install.log.stderr') },
          ]}
          className="min-w-44"
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => void copyText(text())} icon={copied ? <Check size={14} /> : <Copy size={14} />}>
            {copied ? copy('ui.action.copied') : copy('install.log.copy')}
          </Button>
          <Button size="sm" onClick={save} icon={<Download size={14} />} disabledReason={visible.length === 0 ? copy('install.log.empty') : undefined}>
            {copy('install.log.save')}
          </Button>
        </div>
      </div>
      {logPath ? <p className="mono break-all text-xs text-ink-3">{copy('install.log.full_text', { path: logPath })}</p> : null}
      {hasOlder && onLoadOlder ? (
        <div>
          <Button size="sm" variant="ghost" onClick={onLoadOlder} loading={loading}>
            {copy('install.log.older')}
          </Button>
        </div>
      ) : null}
      <div className="relative min-h-0 flex-1">
        <div
          ref={scroller}
          role="log"
          // A scrollable region has to take focus so the keyboard can scroll it (WCAG 2.1.1, axe scrollable-region-focusable).
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
          tabIndex={0}
          aria-label={copy('install.log.label')}
          aria-live="off"
          onScroll={onScroll}
          className="panel-scroll h-[min(55vh,28rem)] rounded-2 border border-line-2 bg-inset"
          data-log-lines={visible.length}
        >
          {visible.length === 0 ? (
            <p className="p-3 text-sm text-ink-3">{loading ? copy('ui.state.loading') : copy('install.log.empty')}</p>
          ) : (
            <div className="relative w-max min-w-full" style={{ height: virtualizer.getTotalSize() }}>
              {items.map((item) => {
                const line = visible[item.index];
                if (!line) return null;
                return (
                  <div key={line.id} data-line={item.index} className="mono absolute left-0 w-full whitespace-pre px-3 text-xs text-ink" style={{ top: 0, height: ROW_HEIGHT, lineHeight: `${ROW_HEIGHT}px`, transform: `translateY(${item.start}px)` }}>
                    {line.stream === 'stderr' ? <span className="mr-2 rounded-1 border border-line-2 px-1 text-ink-2">{copy('install.log.stderr_tag')}</span> : null}
                    {line.text}
                  </div>
                );
              })}
            </div>
          )}
        </div>
        {!following && visible.length > 0 ? (
          <Button size="sm" className="absolute bottom-3 right-3" icon={<ArrowDown size={14} />} onClick={() => setFollowing(true)}>
            {copy('install.log.newest')}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
