/**
 * @module utils/ranking
 * @fileoverview Rank helpers for exam and test results.
 */

/**
 * Dense ranking: equal scores share a rank and the next rank is not skipped
 * (scores 80, 80, 70 → ranks 1, 1, 2).
 *
 * @param {Array} sortedItems - items already sorted best-first
 * @param {(item:any) => number} getScore
 * @param {number} [startRank=1] - rank given to the first item
 * @returns {number[]} rank for each item, in the same order
 */
export function denseRanks(sortedItems, getScore, startRank = 1) {
  let rank = startRank - 1;
  let prevScore;
  return sortedItems.map((item, index) => {
    const score = getScore(item);
    if (index === 0 || score !== prevScore) {
      rank += 1;
      prevScore = score;
    }
    return rank;
  });
}
