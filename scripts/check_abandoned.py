"""Leave the running app (port 8101) in the middle of real answers, then check that it still answers.

Usage: start the app, then: python scripts/check_abandoned.py
Writes reports/runs/live_abandoned.json. This checks the service; it scores nothing.
"""

from __future__ import annotations

import json
import socket
import threading
import time
import urllib.request
from typing import Any

from queryforge.runs import save_run

HOST = ("127.0.0.1", 8101)
QUESTION = "Which drivers have won a race in Monaco, with the year and the name of their constructor?"
LEAVE_AT = ("event: start", '"phase": "loading_model"', '"phase": "generating"', "event: token", "event: token")


def leave(at: str) -> float:
    """Asks, and closes the connection as soon as the reply contains `at`. Returns the seconds it stayed."""
    body = json.dumps({"database_id": "formula_1", "question": QUESTION}).encode()
    head = f"POST /api/ask HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: {len(body)}"
    began = time.monotonic()
    with socket.create_connection(HOST, timeout=90) as conn:
        conn.sendall(f"{head}\r\n\r\n".encode() + body)
        got = b""
        while at.encode() not in got and b"event: done" not in got and b"event: error" not in got:
            got += conn.recv(4096)
    return round(time.monotonic() - began, 2)


def call(path: str, body: bytes | None = None, kind: str = "application/json") -> str:
    request = urllib.request.Request(f"http://127.0.0.1:{HOST[1]}/api/{path}", body, {"Content-Type": kind})
    with urllib.request.urlopen(request, timeout=90) as reply:
        text: str = reply.read().decode()
    return text


def ask(database: str, question: str) -> dict[str, Any]:
    began = time.monotonic()
    text = call("ask", json.dumps({"database_id": database, "question": question}).encode())
    found = {}
    for block in text.split("\n\n"):
        if block.startswith("event: "):
            kind, data = block.split("\n", 1)
            found[kind[7:]] = json.loads(data[6:])
    return {
        "question": question,
        "seconds": round(time.monotonic() - began, 2),
        "sql": (found.get("sql_final") or found.get("error") or {}).get("sql"),
        "rows": found.get("result", {}).get("rows", [])[:3],
        "error": found.get("error", {}).get("message"),
        "waited_in_line": '"phase": "queued"' in text,
        "answered": "sql_final" in found or "refusal" in found,
    }


def model() -> dict[str, Any]:
    found: dict[str, Any] = json.loads(call("health"))["model"]
    return found


def main() -> None:
    left = []
    for at in LEAVE_AT:
        stayed = leave(at)
        began = time.monotonic()
        while model()["busy"] and time.monotonic() - began < 90:
            time.sleep(0.1)
        left.append({"left_at": at, "stayed_s": stayed, "model_free_again_s": round(time.monotonic() - began, 2)})
    crowd = [threading.Thread(target=leave, args=(at,)) for at in ("event: token", "queued", "queued")]
    for visitor in crowd:
        visitor.start()
    for visitor in crowd:
        visitor.join()
    answers = [ask("formula_1", "How many races were held in 2009?")]
    csv = b"--x\r\nContent-Disposition: form-data; name=\"files\"; filename=\"shops.csv\"\r\n\r\ncity,sales\nPune,10\nDelhi,7\n\r\n--x--\r\n"
    upload = json.loads(call("uploads", csv, "multipart/form-data; boundary=x"))["id"]
    answers.append(ask(upload, "Which city has the highest sales?"))
    urllib.request.urlopen(
        urllib.request.Request(f"http://127.0.0.1:{HOST[1]}/api/databases/{upload}", method="DELETE"), timeout=10
    ).close()
    after = model()
    passed = all(a["answered"] for a in answers) and not after["busy"] and after["state"] == "ready"
    results = {"passed": passed, "left": left, "left_together": len(crowd), "answers": answers, "model": after}
    save_run("live_abandoned", {"question": QUESTION}, 17, results)
    print(json.dumps(results, indent=1))
    raise SystemExit(0 if passed else 1)


if __name__ == "__main__":
    main()
