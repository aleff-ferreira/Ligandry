"""Look every cited paper up in Europe PMC by DOI and print what the record itself says (not what anyone remembers).

    python3 -I verify_citations.py [--abstracts] [DOI ...]

Prints: title, authors, journal, year, volume/pages, publication type, open-access flag, and with --abstracts the
abstract as indexed. A DOI that Europe PMC does not know is reported as such. Preprint servers are flagged by pubType.
Public API, no key: https://www.ebi.ac.uk/europepmc/webservices/rest/search
"""
import argparse
import json
import urllib.parse
import urllib.request

DEFAULT = [
    "10.1039/d3sc04185a",                 # PoseBusters, Buttenschoen, Morris, Deane
    "10.1039/d1ra05785e",                 # Scardino, Bollini, Cavasotto: pose + rank consensus
    "10.1021/ci300399w",                  # Houston and Walkinshaw: consensus docking
    "10.1021/ci500424n",                  # Tuccinardi et al.: consensus docking evaluation
    "10.1080/14756366.2016.1193736",      # Poli, Martinelli, Tuccinardi: reliability of consensus docking
    "10.1007/s10822-019-00227-7",         # Preto and Gentile: DockBox consensus docking
    "10.1021/ci900056c",                  # Cross et al. 2009: pose prediction and virtual screening accuracy
    "10.1186/s13321-017-0227-x",          # Chaput and Mouawad 2017
    "10.1186/s13321-016-0167-x",          # Chaput et al. 2016: dataset construction determines measured performance
    "10.1038/s42256-025-00993-0",         # Gu et al. 2025: AI-powered docking from the perspective of virtual screening
    "10.1038/s41596-021-00597-z",         # Bender et al. 2021: practical guide to large-scale docking
    "10.1021/acs.jmedchem.0c02227",       # Fischer et al. 2021: visual inspection of docking results
    "10.1021/jm300687e",                  # Mysinger et al. 2012: DUD-E
    "10.1021/acs.jcim.8b00545",           # Su et al. 2019: CASF-2016
    "10.1021/jm061277y",                  # Hartshorn et al. 2007: Astex Diverse set
]


def lookup(doi: str) -> dict:
    query = urllib.parse.urlencode({"query": f'DOI:"{doi}"', "resultType": "core", "format": "json"})
    url = f"https://www.ebi.ac.uk/europepmc/webservices/rest/search?{query}"
    with urllib.request.urlopen(url, timeout=60) as response:                # noqa: S310  fixed https host
        data = json.load(response)
    hits = data.get("resultList", {}).get("result", [])
    return hits[0] if hits else {}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--abstracts", action="store_true")
    ap.add_argument("dois", nargs="*")
    a = ap.parse_args()
    for doi in a.dois or DEFAULT:
        try:
            r = lookup(doi)
        except Exception as exc:                                              # noqa: BLE001
            print(f"\n{doi}\n  lookup failed: {type(exc).__name__}: {exc}")
            continue
        if not r:
            print(f"\n{doi}\n  not found in Europe PMC")
            continue
        j = (r.get("journalInfo") or {}).get("journal") or {}
        print(f"\n{doi}")
        print(f"  title   : {r.get('title')}")
        print(f"  authors : {r.get('authorString')}")
        print(f"  journal : {j.get('title') or r.get('bookOrReportDetails') or r.get('source')} | year {r.get('pubYear')} | "
              f"vol {(r.get('journalInfo') or {}).get('volume')} issue {(r.get('journalInfo') or {}).get('issue')} "
              f"pages {r.get('pageInfo')}")
        print(f"  type    : {r.get('pubType')} | open access: {r.get('isOpenAccess')} | source {r.get('source')} "
              f"| PMID {r.get('pmid')} PMCID {r.get('pmcid')}")
        if a.abstracts:
            print(f"  abstract: {(r.get('abstractText') or '(none indexed)')[:1800]}")


if __name__ == "__main__":
    main()
