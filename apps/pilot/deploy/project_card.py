"""Update Ligandry links in an existing AmazôniaWorks page and refresh its CSP.

Run on a copy of the active site export. Compare the full manifest before
publishing. A changed template or policy must be reviewed before proceeding.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import re
from pathlib import Path

ORIGIN = "https://ligandry.amazoniaworks.com"
BENCH = ORIGIN + "/"
SAMPLE = ORIGIN + "/ligandry/"
PORTUGUESE = ("Envie seu receptor e seus ligantes ou use o exemplo da biotina. "
              "Após a aprovação do operador, acompanhe a execução, compare as poses em 3D e baixe os resultados.")
ENGLISH = ("Upload your receptor and ligands or try the biotin example. "
           "Once an operator approves your run, track its progress, compare poses in 3D and download the results.")
LOGIN = ORIGIN + "/ligandry/entrar/?next=/ligandry/workbench/&lang="


def replace_one(source: str, before: str, after: str) -> str:
    if source.count(before) != 1:
        raise ValueError(f"Expected one match for {before[:72]!r}")
    return source.replace(before, after)


def revised(page: str) -> str:
    if page.count('data-project="ligandry"') != 1 or page.count("var cLig = cardBy(") != 1:
        raise ValueError("Check the project card and its language bindings.")
    if page.count('href="ligandry/"') != 5 or page.count(r'href=\"ligandry/\"') != 1:
        raise ValueError("Review the Ligandry navigation links.")
    page = page.replace('href="ligandry/"', f'href="{BENCH}"').replace(r'href=\"ligandry/\"', f'href=\\"{BENCH}\\"')
    start = page.index('data-project="ligandry"')
    end = page.index("</article>", start)
    card = page[start:end]
    card = replace_one(card, "Compare como pequenas moléculas se encaixam no local onde a biotina se liga à estreptavidina. "
                       "Use os exemplos ou informe uma molécula em formato SMILES. Baixe as posições previstas e as pontuações do modelo.", PORTUGUESE)
    card = replace_one(card, f'href="{BENCH}" class="pj-cta', f'href="{LOGIN.replace("&", "&amp;")}pt-BR" class="pj-cta')
    card = replace_one(card, "Abrir piloto Ligandry ", "Abrir Ligandry ")
    card = replace_one(card, 'href="https://www.rcsb.org/structure/1STP" class="pj-sub" target="_blank" rel="noopener">Ver estrutura 1STP ',
                       f'href="{SAMPLE}?lang=pt-BR" class="pj-sub">Exemplo 1STP ')
    card = replace_one(card, "↗</span>", "→</span>")
    page = page[:start] + card + page[end:]
    page = replace_one(page, "Compare how small molecules might fit into the biotin binding site of streptavidin. "
                       "Use the examples or enter a molecule in SMILES format. Download the predicted positions and model scores.", ENGLISH)
    page = replace_one(page, """        bind(ligActs[0], 'html', 'Open Ligandry pilot """,
                       f"""        bind(ligActs[0], 'attr', '{LOGIN}en-GB', 'href');
        bind(ligActs[1], 'attr', '{SAMPLE}?lang=en-GB', 'href');
        bind(ligActs[0], 'html', 'Open Ligandry """)
    return replace_one(page, """bind(ligActs[1], 'html', 'View structure 1STP <span aria-hidden="true">↗""",
                       """bind(ligActs[1], 'html', '1STP example <span aria-hidden="true">→""")


def hashes(page: str) -> list[str]:
    result = []
    for attrs, script in re.findall(r"<script\b([^>]*)>([\s\S]*?)</script\s*>", page, re.I):
        if 'type="application/ld+json"' in attrs or re.search(r"\bsrc=", attrs, re.I):
            continue
        body = script.replace("\r\n", "\n").replace("\r", "\n")
        result.append("'sha256-" + base64.b64encode(hashlib.sha256(body.encode()).digest()).decode() + "'")
    return result


def policy(original: str, updated: str, headers: str) -> str:
    before, after = hashes(original), hashes(updated)
    changed = [(a, b) for a, b in zip(before, after, strict=True) if a != b]
    if len(changed) != 1 or not all(item in headers for item in before):
        raise ValueError("Unexpected inline script manifest.")
    return replace_one(headers, *changed[0])


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("page", type=Path)
    parser.add_argument("--headers", type=Path)
    parser.add_argument("--write", action="store_true", help="apply after validating the page and optional header manifest")
    args = parser.parse_args()
    page = args.page.read_bytes().decode()
    updated = revised(page)
    headers = policy(page, updated, args.headers.read_bytes().decode()) if args.headers else None
    print(f"Validated {len(hashes(updated))} inline scripts. Page SHA-256 {hashlib.sha256(updated.encode()).hexdigest()}")
    if args.write:
        args.page.write_bytes(updated.encode())
        if headers is not None:
            args.headers.write_bytes(headers.encode())


if __name__ == "__main__":
    main()
