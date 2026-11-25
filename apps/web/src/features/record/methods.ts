// What the Record page does with the Methods paragraph and the citations sealed into a record (API_CONTRACT 9.9 `methods`, `citations`).
// The paragraph is written from the plan when the screen starts, so it can still hold a choice the plan could not make for the user: a
// Methods section must say what was done, not "A, or B". The page therefore says so beside the text and leaves the choice to the person.

export interface RecordCitation {
  engine: string;
  text: string;
  bibtex: string;
}

/** The plan-time alternative for how molecules were built (`your 3D file, or ETKDGv3 seed 42 + MMFF94`): true when the paragraph still holds it. */
export function methodsNeedsChoice(methods: string): boolean {
  return /\byour 3D file, or ETKDGv3\b/.test(methods);
}

/** The BibTeX of every citation, one entry per paragraph, in the order the record lists them; entries without BibTeX are left out. */
export function bibtexOf(citations: readonly RecordCitation[]): string {
  return citations
    .map((c) => c.bibtex.trim())
    .filter((entry) => entry.length > 0)
    .join('\n\n');
}
