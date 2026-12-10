-- Job recruiting_status (actively_recruiting | trending | expired),
-- 30-day retention enforcement, and Super Admin job-wise insights RPC.

ALTER TABLE public.placement_jobs
  ADD COLUMN IF NOT EXISTS recruiting_status text NOT NULL DEFAULT 'actively_recruiting'
  CHECK (recruiting_status IN ('actively_recruiting', 'trending', 'expired'));

-- Mark jobs older than 30 days as expired, and delete unreferenced ones older than 30 days
DELETE FROM public.placement_jobs p
WHERE p.posted_at < now() - interval '30 days'
  AND NOT EXISTS (SELECT 1 FROM public.job_applications a WHERE a.job_id = p.id)
  AND NOT EXISTS (SELECT 1 FROM public.student_job_actions s WHERE s.job_id = p.id);

UPDATE public.placement_jobs
SET active = false,
    recruiting_status = 'expired'
WHERE posted_at < now() - interval '30 days'
  AND (active = true OR recruiting_status <> 'expired');

CREATE OR REPLACE FUNCTION public.admin_placement_insights()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_summary jsonb;
  v_jobs jsonb;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT jsonb_build_object(
    'total_active_jobs', (SELECT count(*) FROM public.placement_jobs WHERE active = true AND posted_at >= now() - interval '30 days'),
    'india_jobs', (SELECT count(*) FROM public.placement_jobs WHERE active = true AND posted_at >= now() - interval '30 days' AND country = 'India'),
    'trending_jobs', (SELECT count(*) FROM public.placement_jobs WHERE active = true AND recruiting_status = 'trending'),
    'total_likes', (SELECT count(*) FROM public.student_job_actions WHERE liked = true),
    'total_saves', (SELECT count(*) FROM public.student_job_actions WHERE saved = true),
    'total_applications', (SELECT count(*) FROM public.job_applications WHERE status <> 'withdrawn')
  ) INTO v_summary;

  SELECT COALESCE(jsonb_agg(row_obj ORDER BY (row_obj->>'applications_count')::int DESC, (row_obj->>'likes_count')::int DESC, row_obj->>'posted_at' DESC), '[]'::jsonb)
  INTO v_jobs
  FROM (
    SELECT jsonb_build_object(
      'job_id', j.id,
      'title', j.title,
      'company', j.company,
      'source', j.source,
      'country', j.country,
      'recruiting_status', j.recruiting_status,
      'posted_at', j.posted_at,
      'apply_url', j.apply_url,
      'likes_count', (SELECT count(*) FROM public.student_job_actions s WHERE s.job_id = j.id AND s.liked = true),
      'saves_count', (SELECT count(*) FROM public.student_job_actions s WHERE s.job_id = j.id AND s.saved = true),
      'applications_count', (SELECT count(*) FROM public.job_applications a WHERE a.job_id = j.id AND a.status <> 'withdrawn'),
      'liked_by', COALESCE((
        SELECT jsonb_agg(jsonb_build_object('name', p.full_name, 'email', p.email, 'updated_at', s.updated_at) ORDER BY s.updated_at DESC)
        FROM public.student_job_actions s
        JOIN public.profiles p ON p.id = s.student_id
        WHERE s.job_id = j.id AND s.liked = true
      ), '[]'::jsonb),
      'applied_by', COALESCE((
        SELECT jsonb_agg(jsonb_build_object('name', p.full_name, 'email', p.email, 'status', a.status, 'match_score', a.match_score, 'applied_at', a.applied_at) ORDER BY a.applied_at DESC)
        FROM public.job_applications a
        JOIN public.profiles p ON p.id = a.student_id
        WHERE a.job_id = j.id AND a.status <> 'withdrawn'
      ), '[]'::jsonb)
    ) AS row_obj
    FROM public.placement_jobs j
    WHERE j.posted_at >= now() - interval '30 days'
       OR EXISTS (SELECT 1 FROM public.job_applications a WHERE a.job_id = j.id)
       OR EXISTS (SELECT 1 FROM public.student_job_actions s WHERE s.job_id = j.id)
    ORDER BY j.posted_at DESC
    LIMIT 100
  ) sub;

  RETURN jsonb_build_object('summary', v_summary, 'jobs', v_jobs);
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_placement_insights() TO authenticated;
