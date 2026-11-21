#!/usr/bin/env bash
# Download the public PoseBusters reference data and verify it against the checksums published on the Zenodo record.
#
#   fetch_reference_data.sh WORK_DIR
#
# Sources (all public, non-sensitive):
#   Zenodo record 8278563 (CC BY 4.0): posebusters_paper_results.csv and posebusters_paper_data.zip
#   GitHub maabuu/posebusters: the 308 identifiers the journal paper reports on
# Layout written under WORK_DIR: csv/  zip/  ids308/  data/ (the zip extracted: inputs only, no predicted poses)
# Nothing is written outside WORK_DIR. The downloaded files are data, never code: they are only read by the
# scripts next to this one.
set -euo pipefail

WORK="${1:?usage: fetch_reference_data.sh WORK_DIR}"
mkdir -p "$WORK/csv" "$WORK/zip" "$WORK/ids308" "$WORK/data"

curl -fsSL -o "$WORK/csv/posebusters_paper_results.csv" \
  "https://zenodo.org/records/8278563/files/posebusters_paper_results.csv?download=1"
curl -fsSL -o "$WORK/zip/posebusters_paper_data.zip" \
  "https://zenodo.org/records/8278563/files/posebusters_paper_data.zip?download=1"
curl -fsSL -o "$WORK/ids308/posebusters_pdb_ccd_ids.txt" \
  "https://github.com/maabuu/posebusters/files/14516485/posebusters_pdb_ccd_ids.txt"

# md5 sums as listed by the Zenodo API for record 8278563 (read 2026-11-20)
echo "a7cbe725e86e412fdfeb3c3e35c566dd  $WORK/csv/posebusters_paper_results.csv" | md5sum -c -
echo "f004ac7c4e68317b5348497d2bb6bee6  $WORK/zip/posebusters_paper_data.zip" | md5sum -c -
test "$(wc -l < "$WORK/ids308/posebusters_pdb_ccd_ids.txt")" -eq 308

python3 -I -c 'import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])' \
  "$WORK/zip/posebusters_paper_data.zip" "$WORK/data"
echo "reference data ready in $WORK"
