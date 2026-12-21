import json
import re
import sys
from datetime import date, datetime, timezone
from pathlib import Path

import requests
from bs4 import BeautifulSoup

URL = "https://spb.ranepa.ru/raspisanie/ekonomicheskaya-bezopasnost-eb-5-23-01-eb-5-23-02/"
FILE = Path("data/schedule.json")
FILE.parent.mkdir(parents=True, exist_ok=True)
TIME_RE = re.compile(r"^\s*(\d{1,2}:\d{2})\s*(?:[-–—]\s*(\d{1,2}:\d{2}))?\s*$")


def get_academic_year(month: int, today: date | None = None) -> int:
    """Return the calendar year belonging to the current September–August academic year."""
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


def parse_schedule(html: str) -> list[dict]:
    soup = BeautifulSoup(html, "html.parser")
    events = []
    for row in soup.select("table tr")[1:]:
        cells = row.find_all("td")
        if len(cells) < 6:
            continue
        day = cells[1].get_text(strip=True)
        month = cells[2].get_text(strip=True)
        raw_time = cells[3].get_text(" ", strip=True)
        if not day or not month:
            continue
        try:
            month_num = int(month)
            year = get_academic_year(month_num)
            date_iso = date(year, month_num, int(day)).isoformat()
        except (ValueError, TypeError):
            continue
        start, end = split_time(raw_time)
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


def event_key(event: dict) -> tuple:
    return event.get("date", ""), event.get("start", ""), event.get("subject", "")


def compare_schedules(old_events: list, new_events: list) -> dict | None:
    if not old_events:
        return {
            "kind": "первичная загрузка",
            "summary": f"Загружена первая версия ({len(new_events)} записей).",
            "date": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        }
    old_map = {event_key(e): e for e in old_events}
    new_map = {event_key(e): e for e in new_events}
    old_keys, new_keys = set(old_map), set(new_map)
    added, removed = len(new_keys - old_keys), len(old_keys - new_keys)
    changed_fields = ("end", "type", "teacher", "room", "groups")
    changed = sum(
        1 for key in old_keys & new_keys
        if any(old_map[key].get(field, "") != new_map[key].get(field, "") for field in changed_fields)
    )
    if not (added or removed or changed):
        return None
    parts = []
    if added:
        parts.append(f"добавлено: {added}")
    if removed:
        parts.append(f"удалено: {removed}")
    if changed:
        parts.append(f"изменено: {changed}")
    return {
        "kind": "изменение",
        "summary": "Расписание изменилось: " + ", ".join(parts) + ".",
        "date": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
    }


def atomic_write(path: Path, payload: dict) -> None:
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temp.replace(path)


def load_previous() -> dict:
    if not FILE.exists():
        return {}
    try:
        return json.loads(FILE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"Не удалось прочитать прежний файл {FILE}: {exc}") from exc


def main() -> None:
    print(f"Загрузка основного расписания: {URL}")
    try:
        response = requests.get(URL, headers={"User-Agent": "Mozilla/5.0"}, timeout=40)
        response.raise_for_status()
        events = parse_schedule(response.text)
    except Exception as exc:
        print(f"Ошибка загрузки или разбора: {exc}")
        sys.exit(1)

    if len(events) < 5:
        print(f"Защитная остановка: найдено только {len(events)} событий. Старые данные сохранены.")
        sys.exit(1)

    try:
        old_data = load_previous()
    except RuntimeError as exc:
        print(exc)
        sys.exit(1)

    old_events = old_data.get("events", [])
    change = compare_schedules(old_events, events)
    old_meta = old_data.get("meta", {})
    history = list(old_meta.get("history", old_data.get("history", [])) or [])
    now = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")

    if change:
        history.insert(0, change)
        print(change["summary"])
    else:
        print("Изменений не обнаружено.")

    meta = {
        **old_meta,
        "source_url": URL,
        "last_checked": now,
        "error": False,
        "events_count": len(events),
        "history": history[:50],
        "last_changed": change["date"] if change else old_meta.get("last_changed"),
        "change_summary": change["summary"] if change else old_meta.get("change_summary"),
        "check_summary": "Расписание обновлено" if change else "Проверка расписания — Без изменений",
    }
    atomic_write(FILE, {"events": events, "meta": meta})
    print(f"Сохранено событий: {len(events)}")


if __name__ == "__main__":
    main()
