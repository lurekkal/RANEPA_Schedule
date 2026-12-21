import json
import re
import sys
from datetime import date, datetime, timezone
from pathlib import Path

import requests
from bs4 import BeautifulSoup

URL = "https://spb.ranepa.ru/raspisanie/eb-5-23-01-02/"
FILE = Path("data/session.json")
FILE.parent.mkdir(parents=True, exist_ok=True)
TIME_RE = re.compile(r"^\s*(\d{1,2}:\d{2})\s*(?:[-–—]\s*(\d{1,2}:\d{2}))?\s*$")


def get_academic_year(month: int, today: date | None = None) -> int:
    if not 1 <= month <= 12:
        raise ValueError(f"Некорректный номер месяца: {month}")
    today = today or date.today()
    academic_start = today.year if today.month >= 9 else today.year - 1
    return academic_start if month >= 9 else academic_start + 1


def split_time(value: str) -> tuple[str, str]:
    value = re.sub(r"\s+", "", value or "")
    match = TIME_RE.match(value)
    if not match:
        return value, ""
    return match.group(1), match.group(2) or ""


def parse_session(html: str) -> list[dict]:
    soup = BeautifulSoup(html, "html.parser")
    events = []
    for row in soup.select("table tr")[1:]:
        cells = row.find_all("td")
        if len(cells) < 6:
            continue
        day = cells[1].get_text(strip=True)
        month = cells[2].get_text(strip=True)
        if not day or not month:
            continue
        try:
            month_num = int(month)
            date_iso = date(get_academic_year(month_num), month_num, int(day)).isoformat()
        except (ValueError, TypeError):
            continue
        start, end = split_time(cells[3].get_text(" ", strip=True))
        event = {
            "date": date_iso,
            "start": start,
            "end": end,
            "subject": cells[6].get_text(" ", strip=True) if len(cells) > 6 else "",
            "type": cells[5].get_text(" ", strip=True) if len(cells) > 5 else "",
            "teacher": " ".join(
                cells[i].get_text(" ", strip=True) for i in (7, 8) if len(cells) > i
            ).strip(),
            "room": cells[9].get_text(" ", strip=True) if len(cells) > 9 else "",
            "groups": cells[4].get_text(" ", strip=True) if len(cells) > 4 else "",
        }
        if event["subject"]:
            events.append(event)
    return events


def atomic_write(path: Path, payload: dict) -> None:
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temp.replace(path)


def main() -> None:
    print(f"Загрузка расписания сессии: {URL}")
    try:
        response = requests.get(URL, headers={"User-Agent": "Mozilla/5.0"}, timeout=40)
        response.raise_for_status()
        events = parse_session(response.text)
    except Exception as exc:
        print(f"Ошибка загрузки или разбора сессии: {exc}")
        sys.exit(1)

    if not events:
        print("Новых событий сессии не найдено. Старые данные сохранены; обновление основного расписания продолжится.")
        return

    previous = {}
    if FILE.exists():
        try:
            previous = json.loads(FILE.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            print(f"Не удалось прочитать прежний файл {FILE}: {exc}")
            sys.exit(1)

    old_meta = previous.get("meta", {})
    meta = {
        **old_meta,
        "source_url": URL,
        "last_checked": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "error": False,
        "events_count": len(events),
    }
    atomic_write(FILE, {"events": events, "meta": meta})
    print(f"Сохранено событий сессии: {len(events)}")


if __name__ == "__main__":
    main()
