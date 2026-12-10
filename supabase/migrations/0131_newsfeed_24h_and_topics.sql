-- Add news_topics preference on student_cv_profiles and enforce 24-hour retention on career_news.

ALTER TABLE public.student_cv_profiles
  ADD COLUMN IF NOT EXISTS news_topics text[] NOT NULL DEFAULT ARRAY['programming', 'ai', 'webdev', 'devops'];

-- Prune any career_news older than 24 hours
DELETE FROM public.career_news
WHERE published_at < now() - interval '24 hours'
   OR synced_at < now() - interval '24 hours';

CREATE OR REPLACE FUNCTION public.prune_old_career_news()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted integer := 0;
BEGIN
  DELETE FROM public.career_news
  WHERE published_at < now() - interval '24 hours'
     OR synced_at < now() - interval '24 hours';
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;
