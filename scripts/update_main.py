import json
import re
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo
from urllib.parse import urlencode

import requests

BASE_URL = "https://my.ranepa.ru/schedule/"
ORG_ID = "042394bb-bc36-11e5-80e3-005056a00b6e"
GROUP_QUERY_ID = "13aa4af4-fb7c-11ed-a2e5-149ecf4cb24c"
GROUP_ID = "d7c4b946-450e-11f1-9fab-00620bc81861"
GROUP_NAME = "ЭБ-5-23-01"
HORIZON_DAYS = 60
WINDOW_DAYS = 14
ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "data" / "schedule.json"
TZ = ZoneInfo("Europe/Moscow")


def now():
    return datetime.now(TZ).isoformat(timespec="seconds")


def clean(value):
    return re.sub(r"\s+", " ", str(value or "")).strip()


def extract_days(html):
    """Extract the JSON-compatible days array embedded in the schedule component."""
    marker = re.search(r'"days"\s*:', html)
    if not marker:
        raise RuntimeError("В HTML не найден встроенный массив schedule.days")

    start = html.find("[", marker.end())
    if start < 0:
        raise RuntimeError("Не найдено начало массива schedule.days")

    depth = 0
    quote = None
    escaped = False
    for index in range(start, len(html)):
        char = html[index]
        if quote:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == quote:
                quote = None
            continue
        if char in ('"', "'"):
            quote = char
        elif char == "[":
            depth += 1
        elif char == "]":
            depth -= 1
            if depth == 0:
                raw = html[start:index + 1]
                try:
                    value = json.loads(raw)
                except json.JSONDecodeError as exc:
                    raise RuntimeError(f"Массив schedule.days не является корректным JSON: {exc}") from exc
                if not isinstance(value, list):
                    raise RuntimeError("schedule.days имеет неожиданный формат")
                return value
    raise RuntimeError("Массив schedule.days в HTML не закрыт")


def fetch_window(session, start_date):
    params = {
        "org": ORG_ID,
        "date": start_date.isoformat(),
        "type": "schedule",
        "by": "agroup",
        "f": GROUP_QUERY_ID,
    }
    url = BASE_URL + "?" + urlencode(params)
    response = session.get(url, timeout=45)
    response.raise_for_status()
    html = response.text
    if "captcha" in html.lower() or "проверка, что вы не робот" in html.lower():
        raise RuntimeError(f"Источник вернул CAPTCHA для периода от {start_date}")
    days = extract_days(html)

    parsed_dates = set()
    events = []
    for day in days:
        if not isinstance(day, dict):
            continue
        day_value = clean(day.get("datetime"))
        try:
            day_date = date.fromisoformat(day_value)
        except ValueError:
            continue
        parsed_dates.add(day_date)

        for disc in day.get("discs") or []:
            if not isinstance(disc, dict):
                continue
            groups = disc.get("groups") or {}
            if not isinstance(groups, dict) or GROUP_ID not in groups:
                continue

            start_raw = clean(disc.get("startDate"))
            end_raw = clean(disc.get("endDate"))
            try:
                start_dt = datetime.fromisoformat(start_raw)
                end_dt = datetime.fromisoformat(end_raw)
            except ValueError:
                raise RuntimeError(f"Некорректное время занятия {disc.get('Disc', '')} за {day_value}")

            events.append({
                "date": day_date.isoformat(),
                "start": start_dt.strftime("%H:%M"),
                "end": end_dt.strftime("%H:%M"),
                "subject": clean(disc.get("Disc")),
                "type": clean(disc.get("Type")),
                "teacher": clean(disc.get("Lecturer")),
                "room": clean(disc.get("Room")),
                "groups": GROUP_NAME,
            })

    expected_end = start_date + timedelta(days=WINDOW_DAYS - 1)
    in_window = {d for d in parsed_dates if start_date <= d <= expected_end}
    if start_date not in in_window or len(in_window) < 10:
        raise RuntimeError(
            f"Неполный ответ источника для {start_date}: получено {len(in_window)} дат из окна "
            f"{start_date} — {expected_end}"
        )
    if any(d < start_date or d > expected_end for d in parsed_dates):
        raise RuntimeError(f"Источник вернул даты вне запрошенного окна {start_date} — {expected_end}")
    return events, len(in_window), url


def event_key(event):
    return tuple(event.get(key, "") for key in (
        "date", "start", "end", "subject", "type", "teacher", "room"
    ))


def compare_schedules(old_events, new_events):
    old_map = {event_key(event): event for event in old_events}
    new_map = {event_key(event): event for event in new_events}
    added = len(new_map.keys() - old_map.keys())
    removed = len(old_map.keys() - new_map.keys())
    if not added and not removed:
        return None
    return {
        "kind": "изменение",
        "summary": f"Расписание изменилось: добавлено {added}, удалено {removed} занятий.",
        "date": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
    }


def main():
    today = datetime.now(TZ).date()
    horizon_end = today + timedelta(days=HORIZON_DAYS - 1)
    session = requests.Session()
    session.headers.update({
        "User-Agent": "Mozilla/5.0 (compatible; RANEPA-Schedule/2.0)",
        "Accept": "text/html,application/xhtml+xml",
    })

    all_events = {}
    window_starts = []
    cursor = today
    while cursor <= horizon_end:
        window_starts.append(cursor)
        cursor += timedelta(days=WINDOW_DAYS)

    print(f"Загрузка расписания {GROUP_NAME}: {today} — {horizon_end}")
    for window_start in window_starts:
        events, days_count, url = fetch_window(session, window_start)
        print(f"Окно {window_start}: проверено {days_count} дат, найдено занятий: {len(events)}")
        for event in events:
            if today.isoformat() <= event["date"] <= horizon_end.isoformat():
                all_events[event_key(event)] = event

    events = sorted(all_events.values(), key=lambda item: (item["date"], item["start"], item["subject"]))
    if not events:
        raise RuntimeError("За горизонт загрузки не найдено ни одного занятия; старый файл сохранён")

    old_data = {}
    if OUT.exists():
        with OUT.open("r", encoding="utf-8") as stream:
            old_data = json.load(stream)
    old_events = old_data.get("events", [])
    # Keep historical records for the selected group; replace only the forward horizon.
    historical = [
        event for event in old_events
        if event.get("date", "") < today.isoformat()
        and GROUP_NAME in clean(event.get("groups", ""))
    ]
    combined = {event_key(event): event for event in historical}
    combined.update({event_key(event): event for event in events})
    events = sorted(combined.values(), key=lambda item: (item["date"], item["start"], item["subject"]))
    change = compare_schedules(old_events, events)

    history = old_data.get("meta", {}).get("history", [])
    last_changed = old_data.get("meta", {}).get("last_changed")
    change_summary = old_data.get("meta", {}).get("change_summary")
    if change:
        history = [change] + history
        history = history[:10]
        last_changed = change["date"]
        change_summary = change["summary"]
        print(change["summary"])
    else:
        print("Изменений не обнаружено.")

    meta = {
        "source_url": BASE_URL,
        "group": GROUP_NAME,
        "last_checked": now(),
        "error": False,
        "events_count": len(events),
        "horizon_start": today.isoformat(),
        "horizon_end": horizon_end.isoformat(),
        "windows_count": len(window_starts),
        "history": history,
        "last_changed": last_changed,
        "change_summary": change_summary,
        "check_summary": f"Проверено: {len(events)} занятий на 60 дней вперёд",
    }

    OUT.parent.mkdir(parents=True, exist_ok=True)
    temp = OUT.with_suffix(".json.tmp")
    with temp.open("w", encoding="utf-8") as stream:
        json.dump({"events": events, "meta": meta}, stream, ensure_ascii=False, indent=2)
    temp.replace(OUT)
    print(f"Сохранено {len(events)} занятий в {OUT}")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"ОШИБКА обновления: {exc}", file=sys.stderr)
        sys.exit(1)
