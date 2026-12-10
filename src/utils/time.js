const TS_REGEX = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\+06:00$/;
const DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

function isValidCalendarDate(y, m, d) {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function isValidTimestamp(ts) {
  if (typeof ts !== 'string') return false;
  const match = TS_REGEX.exec(ts);
  if (!match) return false;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const hh = Number(match[4]);
  const mm = Number(match[5]);
  const ss = Number(match[6]);
  if (!isValidCalendarDate(y, m, d)) return false;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || ss < 0 || ss > 59) return false;
  return true;
}

export function isValidDateStr(dateStr) {
  if (typeof dateStr !== 'string') return false;
  const match = DATE_REGEX.exec(dateStr);
  if (!match) return false;
  return isValidCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]));
}

export function parseTimestampMs(ts) {
  return Date.parse(ts);
}

export function getDhakaHour(ts) {
  return Number(ts.slice(11, 13));
}

export function getDhakaHourBucket(ts) {
  // "YYYY-MM-DDTHH" in Dhaka (+06:00)
  return ts.slice(0, 13);
}

export function getDhakaDateStr(ts) {
  return ts.slice(0, 10);
}

export function calendarDaysDiff(firstSeenDateStr, eventTs) {
  const fMatch = DATE_REGEX.exec(firstSeenDateStr);
  const eDate = getDhakaDateStr(eventTs);
  const eMatch = DATE_REGEX.exec(eDate);
  if (!fMatch || !eMatch) return null;
  const fUtc = Date.UTC(Number(fMatch[1]), Number(fMatch[2]) - 1, Number(fMatch[3]));
  const eUtc = Date.UTC(Number(eMatch[1]), Number(eMatch[2]) - 1, Number(eMatch[3]));
  return Math.round((eUtc - fUtc) / 86400000);
}

