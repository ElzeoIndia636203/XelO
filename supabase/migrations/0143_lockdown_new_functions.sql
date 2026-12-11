-- =====================================================================
-- 0143: Revoke default PUBLIC / anon EXECUTE on new helper & RPC functions
-- =====================================================================

REVOKE ALL ON FUNCTION public._class_attendance_effective_duration(integer, timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._class_attendance_effective_duration(integer, timestamptz, timestamptz) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_placement_insights() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_placement_insights() TO authenticated;

REVOKE ALL ON FUNCTION public.apply_to_job(uuid, jsonb, integer, text[], text[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_to_job(uuid, jsonb, integer, text[], text[], text) TO authenticated;

REVOKE ALL ON FUNCTION public.engagement_leaderboard(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.engagement_leaderboard(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.job_engagement_counts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.job_engagement_counts() TO authenticated;

REVOKE ALL ON FUNCTION public.prune_old_career_news() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.prune_old_career_news() TO service_role;

REVOKE ALL ON FUNCTION public.toggle_job_action(uuid, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.toggle_job_action(uuid, boolean, boolean) TO authenticated;

REVOKE ALL ON FUNCTION public.upsert_industry_certification(uuid, text, text, text, text, text[], text, text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_industry_certification(uuid, text, text, text, text, text[], text, text, text, boolean) TO authenticated;

REVOKE ALL ON FUNCTION public.upsert_student_cv_profile(text, text, text, text, text, text, text, text, text, integer, text, text[], jsonb, jsonb, jsonb, text[], text[], text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_student_cv_profile(text, text, text, text, text, text, text, text, text, integer, text, text[], jsonb, jsonb, jsonb, text[], text[], text[]) TO authenticated;

REVOKE ALL ON FUNCTION public.withdraw_job_application(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.withdraw_job_application(uuid) TO authenticated;
