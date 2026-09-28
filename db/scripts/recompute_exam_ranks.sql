-- =====================================================================
-- One-off: recompute exam ranks already stored in exam_summary using
-- dense ranking (equal marks share a rank: 1, 1, 2).
-- Same rules as generate-results: present students ranked by
-- total/max descending, absent students continue after the last present rank.
-- Run AFTER the 2026-09-28 migration (needs exam_summary.is_absent).
-- =====================================================================

WITH ranked AS (
  SELECT
    exam_id,
    enrollment_id,
    COALESCE(is_absent, false) AS absent,
    DENSE_RANK() OVER (
      PARTITION BY exam_id, COALESCE(is_absent, false)
      ORDER BY (total_marks / NULLIF(max_marks, 0)) DESC NULLS LAST
    ) AS group_rank
  FROM public.exam_summary
),
last_present AS (
  SELECT exam_id, COALESCE(MAX(group_rank) FILTER (WHERE NOT absent), 0) AS last_rank
  FROM ranked
  GROUP BY exam_id
)
UPDATE public.exam_summary s
SET rank = CASE WHEN r.absent THEN lp.last_rank + r.group_rank ELSE r.group_rank END
FROM ranked r
JOIN last_present lp ON lp.exam_id = r.exam_id
WHERE s.exam_id = r.exam_id
  AND s.enrollment_id = r.enrollment_id;
