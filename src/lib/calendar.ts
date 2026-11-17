export interface CalendarEntry {
  id: string;
  date: string;
  text: string;
  countdown: boolean;
}

export interface Countdown {
  id: string;
  title: string;
  date: string;
}

export const DIARY_PREFIX = "reading-practice.calendar.diary.";
export const COUNTDOWNS_KEY = "reading-practice.calendar.countdowns";
export const ENTRIES_KEY = "reading-practice.calendar.entries";

export function dayDifference(date: string, today: string): number {
  const toDay = (value: string) => {
    const [year, month, day] = value.split("-").map(Number);
    return Date.UTC(year, month - 1, day) / 86400000;
  };
  return Math.round(toDay(date) - toDay(today));
}

export function validCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]),
    month = Number(match[2]),
    day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return (
    day <=
    [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]
  );
}

export function loadCountdowns(): Countdown[] {
  const data: unknown = JSON.parse(
    localStorage.getItem(COUNTDOWNS_KEY) ?? "[]",
  );
  if (
    !Array.isArray(data) ||
    !data.every(
      (item) =>
        item &&
        typeof item.id === "string" &&
        typeof item.title === "string" &&
        typeof item.date === "string" &&
        validCalendarDate(item.date),
    )
  )
    throw new Error("旧倒计时数据无效");
  return data as Countdown[];
}

/** 旧版记录只读取一次；首次修改统一写入新格式，保留旧数据作为兼容备份。 */
export function loadCalendarEntries(): CalendarEntry[] {
  const saved = localStorage.getItem(ENTRIES_KEY);
  if (saved !== null) {
    const data: unknown = JSON.parse(saved);
    if (
      !Array.isArray(data) ||
      !data.every(
        (item) =>
          item &&
          typeof item.id === "string" &&
          typeof item.text === "string" &&
          typeof item.countdown === "boolean" &&
          typeof item.date === "string" &&
          validCalendarDate(item.date),
      )
    ) {
      throw new Error("日历记录格式无效");
    }
    if (
      new Set(data.map((item: CalendarEntry) => item.id)).size !== data.length
    )
      throw new Error("日历记录 ID 重复");
    return data;
  }
  const entries: CalendarEntry[] = loadCountdowns().map((item) => ({
    id: `countdown:${item.id}`,
    text: item.title,
    date: item.date,
    countdown: true,
  }));
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(DIARY_PREFIX)) continue;
    const date = key.slice(DIARY_PREFIX.length);
    const text = localStorage.getItem(key) ?? "";
    if (!validCalendarDate(date)) throw new Error("旧日记日期无效");
    if (text.trim())
      entries.push({ id: `diary:${date}`, date, text, countdown: false });
  }
  if (new Set(entries.map((entry) => entry.id)).size !== entries.length)
    throw new Error("旧日历记录 ID 重复");
  return entries;
}
