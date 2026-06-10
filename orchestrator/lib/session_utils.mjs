export function parseClock(clockValue) {
  const [hourText, minuteText] = String(clockValue ?? '00:00').split(':');
  const hour = Number(hourText);
  const minute = Number(minuteText);
  return (Number.isFinite(hour) ? hour : 0) * 60 + (Number.isFinite(minute) ? minute : 0);
}

export function minuteOfDay(date) {
  return date.getHours() * 60 + date.getMinutes();
}

export function getSessionName(date, sessions) {
  const minute = minuteOfDay(date);
  for (const [name, range] of Object.entries(sessions)) {
    const start = parseClock(range.start);
    const end = parseClock(range.end);
    if (start <= end) {
      if (minute >= start && minute <= end) {
        return name;
      }
      continue;
    }
    if (minute >= start || minute <= end) {
      return name;
    }
  }
  return 'night';
}

export function nextSessionBoundary(date, sessions) {
  const minute = minuteOfDay(date);
  const candidates = [];
  for (const [name, range] of Object.entries(sessions)) {
    const start = parseClock(range.start);
    let delta = start - minute;
    if (delta <= 0) {
      delta += 24 * 60;
    }
    candidates.push({
      name,
      at: new Date(date.getTime() + delta * 60 * 1000),
      delta,
    });
  }
  candidates.sort((left, right) => left.delta - right.delta);
  return candidates[0] ?? null;
}
