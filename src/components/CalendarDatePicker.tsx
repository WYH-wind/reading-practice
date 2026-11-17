import { useEffect, useRef, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];
const pad = (value: number) => String(value).padStart(2, "0");

interface Props {
  value: string;
  today: string;
  onSelect: (date: string) => boolean | Promise<boolean>;
}

export default function CalendarDatePicker({ value, today, onSelect }: Props) {
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState(() => Number(value.slice(0, 4)));
  const [month, setMonth] = useState(() => Number(value.slice(5, 7)) - 1);
  const [yearText, setYearText] = useState(() => value.slice(0, 4));
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function dismiss(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  function toggle() {
    if (!open) {
      const [selectedYear, selectedMonth] = value.split("-").map(Number);
      setYear(selectedYear);
      setYearText(String(selectedYear));
      setMonth(selectedMonth - 1);
    }
    setOpen(!open);
  }
  function shiftMonth(delta: number) {
    const nextMonth = month + delta;
    const nextYear = year + (nextMonth < 0 ? -1 : nextMonth > 11 ? 1 : 0);
    if (nextYear < 1 || nextYear > 9999) return;
    setYear(nextYear);
    setYearText(String(nextYear));
    setMonth((nextMonth + 12) % 12);
  }
  function commitYear() {
    const nextYear = Number(yearText);
    if (/^\d{1,4}$/.test(yearText) && nextYear >= 1 && nextYear <= 9999) {
      setYear(nextYear);
      setYearText(String(nextYear));
    } else setYearText(String(year));
  }
  async function choose(date: string) {
    if (await onSelect(date)) {
      setOpen(false);
      trigger.current?.focus();
    }
  }
  const first = new Date(0);
  first.setFullYear(year, month, 1);
  const lead = (first.getDay() + 6) % 7;
  const last = new Date(0);
  last.setFullYear(year, month + 1, 0);
  const dates = Array.from({ length: last.getDate() }, (_, i) => i + 1);
  const label = `${value.slice(0, 4)} 年 ${Number(value.slice(5, 7))} 月 ${Number(value.slice(8, 10))} 日`;

  return (
    <div className="cal-date-picker" ref={root}>
      <button
        ref={trigger}
        type="button"
        className="cal-date-trigger"
        aria-label={`筛选记录日期，${label}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={toggle}
      >
        <CalendarDays size={16} aria-hidden="true" />
        <span>{label}</span>
      </button>
      {open && (
        <div
          className="cal-date-popover"
          role="dialog"
          aria-label="选择记录日期"
        >
          <div className="cal-date-popover-head">
            <button
              type="button"
              className="cal-date-nav"
              aria-label="上个月"
              onClick={() => shiftMonth(-1)}
            >
              <ChevronLeft size={16} />
            </button>
            <div className="cal-date-month-controls">
              <input
                aria-label="年份"
                inputMode="numeric"
                value={yearText}
                onChange={(e) => setYearText(e.target.value)}
                onBlur={commitYear}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commitYear();
                  }
                }}
              />
              <span>年</span>
              <select
                aria-label="月份"
                value={month}
                onChange={(e) => setMonth(Number(e.target.value))}
              >
                {Array.from({ length: 12 }, (_, i) => (
                  <option key={i} value={i}>
                    {i + 1} 月
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              className="cal-date-nav"
              aria-label="下个月"
              onClick={() => shiftMonth(1)}
            >
              <ChevronRight size={16} />
            </button>
          </div>
          <div className="cal-date-grid">
            {WEEKDAYS.map((day) => (
              <span className="cal-date-weekday" key={day}>
                {day}
              </span>
            ))}
            {Array.from({ length: lead }, (_, i) => (
              <span key={`blank-${i}`} />
            ))}
            {dates.map((day) => {
              const date = `${String(year).padStart(4, "0")}-${pad(month + 1)}-${pad(day)}`;
              return (
                <button
                  key={date}
                  type="button"
                  className={
                    "cal-date-day" +
                    (date === value ? " is-selected" : "") +
                    (date === today ? " is-today" : "")
                  }
                  aria-label={date + (date === today ? "，今天" : "")}
                  aria-pressed={date === value}
                  onClick={() => choose(date)}
                >
                  {day}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            className="cal-date-today"
            onClick={() => choose(today)}
          >
            回到今天
          </button>
        </div>
      )}
    </div>
  );
}
