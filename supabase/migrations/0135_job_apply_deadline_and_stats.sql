-- Add optional apply_deadline on placement_jobs and an aggregate-only
-- engagement counts RPC so students see "X candidates applied already".

ALTER TABLE public.placement_jobs
  ADD COLUMN IF NOT EXISTS apply_deadline timestamptz;

CREATE OR REPLACE FUNCTION public.job_engagement_counts()
RETURNS TABLE (
  job_id uuid,
  applied_count bigint,
  liked_count bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    j.id AS job_id,
    (SELECT count(*) FROM public.job_applications a WHERE a.job_id = j.id AND a.status <> 'withdrawn') AS applied_count,
    (SELECT count(*) FROM public.student_job_actions s WHERE s.job_id = j.id AND s.liked = true) AS liked_count
  FROM public.placement_jobs j
  WHERE j.posted_at >= now() - interval '30 days';
$$;

GRANT EXECUTE ON FUNCTION public.job_engagement_counts() TO authenticated;
