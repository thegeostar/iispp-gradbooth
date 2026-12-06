"""CUPS printer discovery and printing via lpstat and lp."""

from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path

from config import PAPER_SIZES


def list_printers() -> list[dict[str, object]]:
    """Return CUPS printers detected via lpstat."""
    lpstat_bin = shutil.which("lpstat")
    if not lpstat_bin:
        return []

    try:
        proc = subprocess.run(
            [lpstat_bin, "-p", "-d"],
            capture_output=True,
            text=True,
            timeout=4,
            check=False,
        )
    except (subprocess.TimeoutExpired, OSError):
        return []

    output = proc.stdout or ""
    default_name = ""
    default_match = re.search(r"system default destination:\s*(\S+)", output)
    if default_match:
        default_name = default_match.group(1).strip()

    parsed: dict[str, dict[str, object]] = {}
    current_printer: str | None = None
    for raw_line in output.splitlines():
        line = raw_line.strip()
        if line.startswith("printer "):
            parts = line.split(None, 2)
            if len(parts) >= 2:
                name = parts[1].strip()
                rest = parts[2] if len(parts) > 2 else ""
                lowered = rest.lower()
                if "disabled" in lowered:
                    status = "disabled"
                    detail = f"CUPS queue disabled (run: cupsenable {name})"
                elif "now printing" in lowered:
                    status = "printing"
                    detail = rest
                elif "is idle" in lowered:
                    status = "ready"
                    detail = "CUPS printer ready"
                else:
                    status = "unknown"
                    detail = rest or "Detected by CUPS"

                parsed[name] = {
                    "name": name,
                    "label": name.replace("_", " "),
                    "status": status,
                    "is_default": name == default_name,
                    "detail": detail,
                }
                current_printer = name
        elif current_printer and raw_line.startswith("\t"):
            if parsed[current_printer]["status"] != "disabled" and line:
                parsed[current_printer]["detail"] = line

    return list(parsed.values())


def print_file(
    file_path: Path,
    printer_name: str,
    copies: int = 1,
    paper_size: str = "4x6",
) -> dict[str, object]:
    """Print file_path to the specified CUPS printer using lp."""
    if not printer_name or not printer_name.strip():
        return {
            "ok": False,
            "status": "failed",
            "cups_job_id": "",
            "error": "No printer selected. Configure or enable a CUPS printer first.",
        }

    if not file_path.is_file():
        return {
            "ok": False,
            "status": "failed",
            "cups_job_id": "",
            "error": f"Print file not found: {file_path}",
        }

    try:
        safe_copies = max(1, min(10, int(copies)))
    except (TypeError, ValueError):
        safe_copies = 1

    cups_media, _ = PAPER_SIZES.get(paper_size, PAPER_SIZES["4x6"])

    lp_bin = shutil.which("lp")
    if not lp_bin:
        return {
            "ok": False,
            "status": "failed",
            "cups_job_id": "",
            "error": "CUPS 'lp' command is not installed on this system.",
        }

    try:
        proc = subprocess.run(
            [
                lp_bin,
                "-d",
                printer_name.strip(),
                "-n",
                str(safe_copies),
                "-o",
                "fit-to-page",
                "-o",
                f"media={cups_media}",
                str(file_path),
            ],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return {
            "ok": False,
            "status": "failed",
            "cups_job_id": "",
            "error": "Print command timed out.",
        }
    except OSError as exc:
        return {
            "ok": False,
            "status": "failed",
            "cups_job_id": "",
            "error": f"Could not execute lp: {exc}",
        }

    if proc.returncode != 0:
        err = (proc.stderr or proc.stdout or "Failed to queue print job").strip()
        return {
            "ok": False,
            "status": "failed",
            "cups_job_id": "",
            "error": err,
        }

    stdout = proc.stdout or ""
    job_match = re.search(r"request id is\s+(\S+)", stdout)
    job_id = job_match.group(1) if job_match else stdout.strip()
    return {
        "ok": True,
        "status": "sent",
        "cups_job_id": job_id,
        "error": "",
    }
