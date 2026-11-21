#!/usr/bin/env python3
"""Build the three self-hosted font subsets of UX_SPEC 8.5 with pyftsubset (fontTools + brotli).

Sources come from the pinned npm packages (inter-ui 4.1.1, jetbrains-mono 1.0.6, @fontsource-variable/newsreader 5.3.0). Outputs are committed under
public/fonts together with their OFL licences and a cmap.json (the code points each subset carries, plus the sha256 of
the woff2 it was read from) that scripts/check-glyphs.mjs uses. Run by hand: `npm run fonts` (needs the repo venv:
`../../.venv/bin/python scripts/build-fonts.py`, or any Python with fonttools and brotli).
"""
from __future__ import annotations

import hashlib
import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
OUT = ROOT / "public" / "fonts"
NM = ROOT / "node_modules"

INTER_UNICODES = (
    "U+0020-007E,U+00A0-00FF,U+0391-03A9,U+03B1-03C9,U+2010-2027,U+2030,U+2032-2033,U+2070-2079,U+207A-207C,"
    "U+2080-2089,U+20AC,U+2190-2194,U+21B5,U+21C4,U+21E7,U+2211,U+2212,U+221A,U+221E,U+2248,U+2260,U+2264-2265,"
    "U+2318,U+2325,U+25A0,U+25B2,U+25C6,U+25CB,U+25CF"
)
INTER_FEATURES = "tnum,pnum,zero,case,cv11,ss01,sups,subs,frac,kern,calt,ccmp,locl,mark,mkmk"
MONO_UNICODES = (
    "U+0020-007E,U+00A0-00FF,U+0391-03A9,U+03B1-03C9,U+2010-2027,U+2070-2079,U+2080-2089,U+2190-2194,U+2212,U+2248,"
    "U+2260,U+221E,U+2264-2265"
)
MONO_FEATURES = "zero,calt,ccmp,locl,kern,case,frac,sups,subs"

# The display face (Newsreader, OFL 1.1) is used for page titles, the hero sentence and the big numerals only. The
# variable source has two axes (wght 200-800, opsz 6-72); the build pins the optical size to the display cut (60) and keeps
# a narrow weight range (400-560), then subsets to Latin: one file of about 36 KB instead of 132 KB.
DISPLAY_UNICODES = (
    "U+0020-007E,U+00A0-00FF,U+2010-2027,U+2030,U+2032-2033,U+2070-2079,U+2080-2089,U+20AC,U+2190-2194,U+2212,"
    "U+221E,U+2248,U+2260,U+2264-2265"
)
DISPLAY_FEATURES = "tnum,lnum,pnum,kern,liga,calt,ccmp,locl,case,frac,sups,subs"
DISPLAY_PIN = ["opsz=60", "wght=400:560"]

JOBS = [
    ("inter-ligandry.woff2", NM / "inter-ui" / "variable" / "InterVariable.woff2", INTER_UNICODES, INTER_FEATURES),
    ("mono-ligandry-regular.woff2", NM / "jetbrains-mono" / "fonts" / "webfonts" / "JetBrainsMono-Regular.woff2",
     MONO_UNICODES, MONO_FEATURES),
    ("mono-ligandry-bold.woff2", NM / "jetbrains-mono" / "fonts" / "webfonts" / "JetBrainsMono-Bold.woff2",
     MONO_UNICODES, MONO_FEATURES),
]
DISPLAY_JOB = (
    "display-ligandry.woff2",
    NM / "@fontsource-variable" / "newsreader" / "files" / "newsreader-latin-standard-normal.woff2",
    DISPLAY_UNICODES,
    DISPLAY_FEATURES,
)


def pin_axes(source: Path, pins: list[str], work: Path) -> Path:
    """Pin or narrow variable axes with fontTools' instancer; returns the intermediate TTF."""
    out = work / (source.stem + ".pinned.ttf")
    subprocess.run(
        [sys.executable, "-m", "fontTools.varLib.instancer", str(source), *pins, "-o", str(out), "--no-recalc-bounds", "-q"],
        check=True,
    )
    return out


def subset(name: str, source: Path, unicodes: str, features: str, pins: list[str] | None = None) -> Path:
    if not source.is_file():
        sys.exit(f"missing source {source}: run npm install first")
    out = OUT / name
    if pins:
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            source = pin_axes(source, pins, Path(tmp))
            return _run_subset(out, source, unicodes, features)
    return _run_subset(out, source, unicodes, features)


def _run_subset(out: Path, source: Path, unicodes: str, features: str) -> Path:
    # Exactly the recipe of UX_SPEC 8.5: the unicode set, the layout features, woff2 output. Nothing else.
    cmd = [
        sys.executable, "-m", "fontTools.subset", str(source),
        f"--unicodes={unicodes}", f"--layout-features={features}", "--flavor=woff2", f"--output-file={out}",
    ]
    subprocess.run(cmd, check=True)
    return out


def cmap_of(path: Path) -> list[int]:
    from fontTools.ttLib import TTFont

    font = TTFont(str(path))
    cps = sorted(font.getBestCmap().keys())
    return cps


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    report: dict[str, dict] = {}
    for name, source, unicodes, features in [*JOBS, DISPLAY_JOB]:
        out = subset(name, source, unicodes, features, DISPLAY_PIN if name.startswith("display-") else None)
        data = out.read_bytes()
        cps = cmap_of(out)
        report[name] = {
            "source": str(source.relative_to(ROOT)),
            "bytes": len(data),
            "glyphs": len(cps),
            "sha256": hashlib.sha256(data).hexdigest(),
            "codepoints": cps,
        }
        print(f"{name}: {len(data):,} bytes, {len(cps)} code points, from {source.name}")
    (OUT / "cmap.json").write_text(json.dumps(report, indent=0))
    # Licences ship with the fonts (OFL 1.1).
    inter_lic = NM / "inter-ui" / "LICENSE.txt"
    (OUT / "LICENSE-Inter.txt").write_text(inter_lic.read_text())
    (OUT / "LICENSE-Newsreader.txt").write_text((NM / "@fontsource-variable" / "newsreader" / "LICENSE").read_text())
    jb = OUT / "LICENSE-JetBrainsMono.txt"
    if not jb.is_file():
        jb.write_text(OFL_JETBRAINS)
    print("wrote public/fonts/cmap.json and the OFL licence files")


OFL_JETBRAINS = """Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono)

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
http://scripts.sil.org/OFL

-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
"""


if __name__ == "__main__":
    main()
