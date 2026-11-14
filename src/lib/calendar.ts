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

export function loadCountdowns(): Countdown[] {
  try {
    const data: unknown = JSON.parse(
      localStorage.getItem(COUNTDOWNS_KEY) ?? "[]",
    );
    return Array.isArray(data)
      ? data.filter(
          (item): item is Countdown =>
            item &&
            typeof item.id === "string" &&
            typeof item.title === "string" &&
            typeof item.date === "string" &&
            /^\d{4}-\d{2}-\d{2}$/.test(item.date),
        )
      : [];
  } catch {
    return [];
  }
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
          /^\d{4}-\d{2}-\d{2}$/.test(item.date),
      )
    ) {
      throw new Error("日历记录格式无效");
    }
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
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && text.trim())
      entries.push({ id: `diary:${date}`, date, text, countdown: false });
  }
  return entries;
}
