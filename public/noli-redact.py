#!/usr/bin/env python3
"""NOLI ME DELERE Redact: run OpenAI Privacy Filter on your own computer.

    pip install git+https://github.com/openai/privacy-filter.git
    python noli-redact.py scan.json spans.json

scan.json is the file downloaded from the Replay panel. It holds your text in the clear: keep it
on this computer and delete it afterwards. spans.json, written here, holds only labels and
character offsets bound to the SHA-256 of scan.json. It never holds text.

The first run downloads the model weights (to ~/.opf/privacy_filter unless OPF_CHECKPOINT is set).
After that it works offline. Nothing in this file contacts the NOLI ME DELERE site.
A span list is a suggestion to review. No detector finds everything.
"""
import hashlib
import json
import sys

LABELS = frozenset(
    (
        "account_number",
        "private_address",
        "private_email",
        "private_person",
        "private_phone",
        "private_url",
        "private_date",
        "secret",
    )
)
MAX_BYTES = 8_000_000
MAX_ITEMS = 12000


class Stop(Exception):
    """An error whose text is ours and safe to print."""


def read_scan(raw):
    """Strictly read the exact bytes of a scan file. Returns (items, sha256 hex of the bytes)."""
    if len(raw) > MAX_BYTES:
        raise Stop("The scan file is too large.")
    try:
        scan = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise Stop("The scan file is not valid JSON.") from None
    if not isinstance(scan, dict) or set(scan) != {"version", "kind", "items"}:
        raise Stop("Not a scan file. Download scan.json again from Replay.")
    if scan["version"] != 1 or scan["kind"] != "noli-redact-scan" or not isinstance(scan["items"], list):
        raise Stop("Not a version 1 scan file.")
    if not 0 < len(scan["items"]) <= MAX_ITEMS:
        raise Stop("The scan file holds no text, or too much.")
    seen = set()
    for item in scan["items"]:
        if (
            not isinstance(item, dict)
            or set(item) != {"ref", "text"}
            or not isinstance(item["ref"], str)
            or not isinstance(item["text"], str)
            or item["ref"] in seen
        ):
            raise Stop("Every scan item must be exactly {ref, text} with a unique ref.")
        seen.add(item["ref"])
    return scan["items"], hashlib.sha256(raw).hexdigest()


def spans_for(text, detect):
    """Labels and offsets for one text. Offsets are Python character (code point) indexes."""
    rows = []
    for span in detect(text):
        label, start, end = str(span.label), int(span.start), int(span.end)
        if label not in LABELS:
            raise Stop("The model returned a label outside the eight Privacy Filter categories.")
        if not 0 <= start < end <= len(text):
            raise Stop("The model returned a span outside its text.")
        rows.append({"label": label, "start": start, "end": end})
    rows.sort(key=lambda r: r["start"])
    for before, after in zip(rows, rows[1:]):
        if after["start"] < before["end"]:
            raise Stop("The model returned overlapping spans.")
    return rows


def build(items, digest, detect):
    """The spans file: offsets only. Text never goes into it."""
    return {
        "version": 1,
        "kind": "noli-redact-spans",
        "scanHash": digest,
        "engine": "openai-privacy-filter",
        "unit": "codepoint",
        "items": [{"ref": item["ref"], "spans": spans_for(item["text"], detect)} for item in items],
    }


def main(argv):
    if len(argv) != 3 or argv[1] == argv[2]:
        raise Stop("Usage: python noli-redact.py scan.json spans.json")
    with open(argv[1], "rb") as handle:
        items, digest = read_scan(handle.read(MAX_BYTES + 1))
    try:
        out = open(argv[2], "x", encoding="utf-8")
    except OSError:
        raise Stop("The spans path already exists or cannot be written. Choose a new file name.") from None
    done = False
    try:
        try:
            from opf import OPF
        except ImportError:
            raise Stop("Install it first: pip install git+https://github.com/openai/privacy-filter.git") from None
        print("Loading OpenAI Privacy Filter on the CPU. The first run downloads the weights.", file=sys.stderr)
        model = OPF(device="cpu", output_mode="typed")
        result = build(items, digest, lambda text: model.redact(text).detected_spans)
        json.dump(result, out)
        out.write("\n")
        done = True
        total = sum(len(item["spans"]) for item in result["items"])
        print(f"{total} spans in {len(items)} text values written. Load spans.json in Replay, then delete scan.json.")
    finally:
        out.close()
        if not done:
            import os

            os.unlink(argv[2])


if __name__ == "__main__":
    try:
        main(sys.argv)
    except Stop as stop:
        print(stop, file=sys.stderr)
        sys.exit(1)
    except Exception:  # model or system errors can quote your text, so they are not echoed
        print("Stopped. Nothing was written. Check that the Privacy Filter is installed and can load.", file=sys.stderr)
        sys.exit(1)
