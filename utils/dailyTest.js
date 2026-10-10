/**
 * @module utils/dailyTest
 * @fileoverview Shared helpers for a teacher's daily tests.
 */

/**
 * Where a test is in its lifecycle.
 * @param {{ is_declared: boolean, test_date: string }} test - daily_test row
 * @param {number} marksCount - number of daily_test_mark rows for the test
 * @returns {'published'|'graded'|'conducted'|'scheduled'}
 */
export function determineStatus(test, marksCount) {
  const today = new Date().toISOString().split('T')[0];
  if (test.is_declared) return 'published';
  if (marksCount > 0) return 'graded';
  if (test.test_date <= today) return 'conducted';
  return 'scheduled';
}

/**
 * Average of the marks actually entered (not pending or absent), or null.
 * @param {{ marks_obtained: number|string|null, is_absent: boolean }[]} marksArr
 * @returns {number|null}
 */
export function calculateAverage(marksArr) {
  const entered = (marksArr || []).filter(m => m.marks_obtained !== null && !m.is_absent);
  if (entered.length === 0) return null;
  const total = entered.reduce((sum, m) => sum + Number(m.marks_obtained), 0);
  return Number((total / entered.length).toFixed(2));
}
