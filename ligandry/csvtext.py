"""One text cell of a CSV as a spreadsheet will read it (OWASP, CSV injection).

A molecule name, a file name, an error line or a label comes from a user's file, and a cell that starts with `=`, `+`, `-`, `@`, a tab or a
carriage return is run as a formula by Excel and LibreOffice (`=HYPERLINK(...)`, `=cmd|...`), so it gets a leading quote, which a
spreadsheet shows as nothing and a script reads as part of the text. Only text is touched: numbers never go through here, so `-8.0` stays a
number. Every CSV Ligandry writes puts its text cells through `csv_text_cell` (results.csv and the export zip's table.csv through
`results.csv_cell`; the problems list of a molecule set; the populations of a protonation analysis; the results.csv of an exported script).

This file imports nothing from Ligandry: the reproduction script of an export embeds it as it is (like the DLG parser), so the results.csv
the script writes on another computer is guarded by these same lines.
"""

CSV_FORMULA_TRIGGERS = ("=", "+", "-", "@", "\t", "\r")      # what a spreadsheet reads as the start of a formula


def csv_text_cell(text):
    """`text` with a leading quote when a spreadsheet would run it as a formula; anything that is not text is returned as it is."""
    return "'" + text if isinstance(text, str) and text.startswith(CSV_FORMULA_TRIGGERS) else text
