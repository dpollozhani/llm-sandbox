---
name: prosemark
description: Annotate formulaic prose patterns (stacked nouns, nominalizations, reduced clauses, center-embedding, ", so") in a Markdown or text file. Use when asked to check, annotate or review the prose of a text. It highlights and does not rewrite.
---

# Prosemark

You review what a parser has found. You never edit the source file.
Do not use `prosemark review`. That command calls a separate model, and here you are the reviewer.

1. Run `prosemark check FILE --candidates --format json -o report.json`. Write working files to a
   temporary folder. If the command is missing, tell the user to run `pip install` in the plugin
   folder and `python -m spacy download en_core_web_sm`. Do not replace the parser with your own judgment.
2. Read `batches` in the report. It is the number of parts.
3. For each part N, run `prosemark batch FILE report.json N`, follow the instructions that it prints,
   and write your answer to `review-N.json`. Finish one part before you start the next.
4. Run `prosemark merge FILE report.json review-1.json review-2.json ... --format html -o annotated.html`.
   Use `--format text` if the user works in a terminal.
   The command stops if a verdict or a part is missing. Add what it lists and run it again.
   Do not use `--partial` unless the user asks for it.
   If it reports an ignored entry, correct the quote or the id and run it again.
5. Give the user the result and the count for each rule. Do not suggest rewrites unless asked.
