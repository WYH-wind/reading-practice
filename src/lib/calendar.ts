export interface Countdown {
  id: string;
  title: string;
  date: string;
}

export const DIARY_PREFIX = "reading-practice.calendar.diary.";
export const COUNTDOWNS_KEY = "reading-practice.calendar.countdowns";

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
