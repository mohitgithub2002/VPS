/**
 * @module utils/date
 * @fileoverview Date helpers pinned to the school's timezone (IST).
 * The server runs in UTC, so `new Date().toISOString()` is "yesterday"
 * in India until 05:30 IST.
 */

const SCHOOL_TIMEZONE = 'Asia/Kolkata';

/**
 * Today's date in IST as YYYY-MM-DD.
 * @returns {string}
 */
export function todayIST() {
  // en-CA formats dates as YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', { timeZone: SCHOOL_TIMEZONE }).format(new Date());
}

/**
 * True when the value is a real calendar date in YYYY-MM-DD form.
 * @param {string} value
 * @returns {boolean}
 */
export function isISODate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
