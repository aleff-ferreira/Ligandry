import { useId, useRef, useState } from "react";
import { copy } from "../../shared/messages";
import { Button } from "../../shared/ui";
import { parseStructureText } from "../../shared/viewer";

export interface ReferenceLigand {
  name: string;
  model: string;
}

export function readReferenceLigand(source: string, fileName: string): ReferenceLigand | null {
  const [record = "", ...tail] = source.split(/^\$\$\$\$[ \t]*\r?$/m);
  if (tail.some((block) => block.trim()) || !record.split(/\r?\n/)[3]?.trimEnd().endsWith("V2000")) return null;
  const parsed = parseStructureText(record);
  if (parsed.ligandAtoms.length === 0 || parsed.ligandAtoms.length !== parsed.atomCount) return null;
  return { name: record.split(/\r?\n/, 1)[0]?.trim() || fileName, model: record };
}

export function readReferencePeptide(source: string, fileName: string): ReferenceLigand | null {
  const lines = source.split(/\r?\n/);
  if (lines.filter((line) => line.startsWith("MODEL ")).length > 1) return null;
  const parsed = parseStructureText(source);
  if (parsed.chainCount === 0 || parsed.atomCount === 0) return null;
  const title = lines.filter((line) => line.startsWith("TITLE ")).map((line) => line.slice(10).trim()).join(" ");
  return { name: title || fileName, model: source };
}

const referenceOptions = {
  ligand: {
    accept: ".sdf,.mol", read: readReferenceLigand,
    add: "results.molecule.reference_add", frame: "results.molecule.reference_frame",
    invalid: "results.molecule.reference_invalid", remove: "results.molecule.reference_remove",
  },
  peptide: {
    accept: ".pdb,.ent", read: readReferencePeptide,
    add: "results.molecule.peptide_add", frame: "results.molecule.peptide_frame",
    invalid: "results.molecule.peptide_invalid", remove: "results.molecule.peptide_remove",
  },
} as const;

export function ReferenceLigandOverlay({ kind = "ligand", reference, onChange }: {
  kind?: keyof typeof referenceOptions;
  reference: ReferenceLigand | null;
  onChange: (reference: ReferenceLigand | null) => void;
}) {
  const options = referenceOptions[kind];
  const input = useRef<HTMLInputElement>(null);
  const frameHelp = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const add = async (file: File) => {
    setError(null);
    setBusy(true);
    try {
      const ligand = options.read(await file.text(), file.name);
      if (ligand) onChange(ligand);
      else setError(copy(options.invalid));
    } catch {
      setError(copy("results.molecule.reference_read_error"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel space-y-2 p-4">
      <input ref={input} type="file" accept={options.accept} className="sr-only" tabIndex={-1} aria-hidden="true"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void add(file);
        }} />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" loading={busy} aria-describedby={frameHelp} onClick={() => input.current?.click()}>
          {copy(options.add)}
        </Button>
        {reference ? (
          <>
            <span className="text-sm text-ink" role="status">{reference.name}</span>
            <Button size="sm" variant="ghost" onClick={() => { setError(null); onChange(null); }}>
              {copy(options.remove)}
            </Button>
          </>
        ) : null}
      </div>
      <p id={frameHelp} className="text-sm text-ink-2">{copy(options.frame)}</p>
      {error ? <p role="alert" className="text-sm text-ink">{error}</p> : null}
    </section>
  );
}
