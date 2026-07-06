/**
 * Game time. 1 tick = 1 in-game minute of the 16-hour "active day" model:
 * 960 ticks/day, 8 days/season, 4 seasons (32 days) per year.
 */

import { SEASONS, type Season } from './domain.js';

export const TICKS_PER_HOUR = 60;
export const HOURS_PER_DAY = 16;
export const TICKS_PER_DAY = TICKS_PER_HOUR * HOURS_PER_DAY; // 960
export const DAYS_PER_SEASON = 8;
export const DAYS_PER_YEAR = DAYS_PER_SEASON * SEASONS.length; // 32
export const TICKS_PER_SEASON = TICKS_PER_DAY * DAYS_PER_SEASON;
export const TICKS_PER_YEAR = TICKS_PER_DAY * DAYS_PER_YEAR;

export interface CalendarTime {
  year: number;
  season: Season;
  dayOfSeason: number; // 1-based
  hour: number; // 0..15
  minute: number; // 0..59
}

export function calendarOf(tick: number): CalendarTime {
  const day = Math.floor(tick / TICKS_PER_DAY);
  const tickOfDay = tick % TICKS_PER_DAY;
  return {
    year: Math.floor(day / DAYS_PER_YEAR) + 1,
    season: SEASONS[Math.floor(day / DAYS_PER_SEASON) % SEASONS.length] as Season,
    dayOfSeason: (day % DAYS_PER_SEASON) + 1,
    hour: Math.floor(tickOfDay / TICKS_PER_HOUR),
    minute: tickOfDay % TICKS_PER_HOUR,
  };
}

export function formatTime(tick: number): string {
  const c = calendarOf(tick);
  const mm = c.minute.toString().padStart(2, '0');
  return `Year ${c.year}, ${c.season} ${c.dayOfSeason}, ${c.hour}:${mm}`;
}

export class GameClock {
  private currentTick = 0;

  get tick(): number {
    return this.currentTick;
  }

  /** Absolute day index since world start (day 0 = first day). */
  get day(): number {
    return Math.floor(this.currentTick / TICKS_PER_DAY);
  }

  get season(): Season {
    return calendarOf(this.currentTick).season;
  }

  get year(): number {
    return calendarOf(this.currentTick).year;
  }

  get calendar(): CalendarTime {
    return calendarOf(this.currentTick);
  }

  /** True on the first tick of a day/season/year. */
  get isDayStart(): boolean {
    return this.currentTick % TICKS_PER_DAY === 0;
  }

  get isSeasonStart(): boolean {
    return this.currentTick % TICKS_PER_SEASON === 0;
  }

  get isYearStart(): boolean {
    return this.currentTick % TICKS_PER_YEAR === 0;
  }

  /** Advance by exactly one tick. The engine owns calling this. */
  advance(): void {
    this.currentTick++;
  }

  format(): string {
    return formatTime(this.currentTick);
  }

  capture(): number {
    return this.currentTick;
  }

  restore(tick: number): void {
    this.currentTick = tick;
  }
}
