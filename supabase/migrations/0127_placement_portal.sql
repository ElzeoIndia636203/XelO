-- 0127_placement_portal.sql
-- Placement portal: student CV profiles, hourly synced public jobs, job applications,
-- and FLYY4-aligned industry certifications.

-- 1. Student CV Profiles (1:1 with profiles.id)
CREATE TABLE IF NOT EXISTS public.student_cv_profiles (
  student_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  institution_id uuid NOT NULL REFERENCES public.institutions(id) ON DELETE CASCADE,
  headline text NOT NULL DEFAULT '',
  summary text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  location text NOT NULL DEFAULT '',
  linkedin_url text NOT NULL DEFAULT '',
  github_url text NOT NULL DEFAULT '',
  portfolio_url text NOT NULL DEFAULT '',
  degree text NOT NULL DEFAULT 'B.Tech',
  branch text NOT NULL DEFAULT '',
  graduation_year integer,
  cgpa text NOT NULL DEFAULT '',
  skills text[] NOT NULL DEFAULT '{}',
  projects jsonb NOT NULL DEFAULT '[]'::jsonb,
  experience jsonb NOT NULL DEFAULT '[]'::jsonb,
  education jsonb NOT NULL DEFAULT '[]'::jsonb,
  achievements text[] NOT NULL DEFAULT '{}',
  certifications_earned text[] NOT NULL DEFAULT '{}',
  preferred_roles text[] NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.student_cv_profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS cv_profiles_select ON public.student_cv_profiles;
CREATE POLICY cv_profiles_select ON public.student_cv_profiles
  FOR SELECT TO authenticated
  USING (
    student_id = public.me()
    OR public.is_super_admin()
    OR (
      institution_id = public.my_institution()
      AND public.my_role() IN ('faculty', 'hod', 'dean', 'coe', 'vc')
    )
  );

DROP POLICY IF EXISTS cv_profiles_insert ON public.student_cv_profiles;
CREATE POLICY cv_profiles_insert ON public.student_cv_profiles
  FOR INSERT TO authenticated
  WITH CHECK (
    student_id = public.me()
    AND institution_id = public.my_institution()
    AND public.my_role() = 'student'
  );

DROP POLICY IF EXISTS cv_profiles_update ON public.student_cv_profiles;
CREATE POLICY cv_profiles_update ON public.student_cv_profiles
  FOR UPDATE TO authenticated
  USING (student_id = public.me() AND public.my_role() = 'student')
  WITH CHECK (student_id = public.me() AND public.my_role() = 'student');

-- 2. Placement Jobs (hourly synced from public job APIs + optional manual posts)
CREATE TABLE IF NOT EXISTS public.placement_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  external_id text NOT NULL,
  source text NOT NULL CHECK (source IN ('remotive', 'arbeitnow', 'themuse', 'manual')),
  title text NOT NULL,
  company text NOT NULL,
  location text NOT NULL DEFAULT 'Remote',
  remote_type text NOT NULL DEFAULT 'remote' CHECK (remote_type IN ('remote', 'hybrid', 'onsite')),
  job_type text NOT NULL DEFAULT 'full_time',
  field text NOT NULL DEFAULT 'Software Engineering',
  experience_level text NOT NULL DEFAULT 'entry',
  salary_text text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  required_skills text[] NOT NULL DEFAULT '{}',
  apply_url text NOT NULL DEFAULT '',
  posted_at timestamptz NOT NULL DEFAULT now(),
  synced_at timestamptz NOT NULL DEFAULT now(),
  active boolean NOT NULL DEFAULT true,
  UNIQUE (source, external_id)
);

CREATE INDEX IF NOT EXISTS idx_placement_jobs_active_posted
  ON public.placement_jobs (active, posted_at DESC);

ALTER TABLE public.placement_jobs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS placement_jobs_select ON public.placement_jobs;
CREATE POLICY placement_jobs_select ON public.placement_jobs
  FOR SELECT TO authenticated
  USING (active = true OR public.is_super_admin());

DROP POLICY IF EXISTS placement_jobs_admin_write ON public.placement_jobs;
CREATE POLICY placement_jobs_admin_write ON public.placement_jobs
  FOR ALL TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

-- 3. Job Applications (with tailored CV snapshot & skill match score)
CREATE TABLE IF NOT EXISTS public.job_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES public.institutions(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  job_id uuid NOT NULL REFERENCES public.placement_jobs(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'applied'
    CHECK (status IN ('applied', 'shortlisted', 'interview', 'offer', 'rejected', 'withdrawn')),
  tailored_cv_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  match_score integer NOT NULL DEFAULT 0 CHECK (match_score BETWEEN 0 AND 100),
  matched_skills text[] NOT NULL DEFAULT '{}',
  missing_skills text[] NOT NULL DEFAULT '{}',
  notes text NOT NULL DEFAULT '',
  applied_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (student_id, job_id)
);

CREATE INDEX IF NOT EXISTS idx_job_applications_student
  ON public.job_applications (student_id, applied_at DESC);

ALTER TABLE public.job_applications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS job_applications_select ON public.job_applications;
CREATE POLICY job_applications_select ON public.job_applications
  FOR SELECT TO authenticated
  USING (
    student_id = public.me()
    OR public.is_super_admin()
    OR (
      institution_id = public.my_institution()
      AND public.my_role() IN ('faculty', 'hod', 'dean', 'coe', 'vc')
    )
  );

-- Direct client inserts/updates blocked; use RPCs below.

-- 4. Industry Certifications (FLYY4-aligned catalog, editable by Super Admin)
CREATE TABLE IF NOT EXISTS public.industry_certifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL,
  title text NOT NULL,
  track text NOT NULL,
  level text NOT NULL DEFAULT 'associate' CHECK (level IN ('foundational', 'associate', 'professional')),
  skills text[] NOT NULL DEFAULT '{}',
  flyy4_url text NOT NULL DEFAULT 'https://flyy4.com',
  duration_hint text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, title)
);

ALTER TABLE public.industry_certifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS industry_certs_select ON public.industry_certifications;
CREATE POLICY industry_certs_select ON public.industry_certifications
  FOR SELECT TO authenticated
  USING (active = true OR public.is_super_admin());

DROP POLICY IF EXISTS industry_certs_admin_write ON public.industry_certifications;
CREATE POLICY industry_certs_admin_write ON public.industry_certifications
  FOR ALL TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

-- Seed FLYY4-aligned industry certifications
INSERT INTO public.industry_certifications
  (provider, title, track, level, skills, flyy4_url, duration_hint, description)
VALUES
  ('AWS', 'AWS Certified Cloud Practitioner', 'Cloud & DevOps', 'foundational',
   ARRAY['aws', 'cloud', 'iam', 'ec2', 's3', 'linux'], 'https://flyy4.com', '4–6 weeks',
   'Core AWS cloud architecture, security, and deployment fundamentals.'),
  ('AWS', 'AWS Certified Developer – Associate', 'Cloud & DevOps', 'associate',
   ARRAY['aws', 'lambda', 'api gateway', 'dynamodb', 'docker', 'ci/cd', 'python', 'node.js'], 'https://flyy4.com', '8 weeks',
   'Building, deploying, and debugging cloud-native applications on AWS.'),
  ('Microsoft', 'Microsoft Certified: Azure Fundamentals (AZ-900)', 'Cloud & DevOps', 'foundational',
   ARRAY['azure', 'cloud', 'networking', 'security', 'sql'], 'https://flyy4.com', '3–4 weeks',
   'Cloud concepts, Azure services, governance, and cost management.'),
  ('Google Cloud', 'Google Cloud Associate Cloud Engineer', 'Cloud & DevOps', 'associate',
   ARRAY['gcp', 'kubernetes', 'docker', 'linux', 'terraform', 'cloud'], 'https://flyy4.com', '6–8 weeks',
   'Deploying applications, monitoring operations, and managing enterprise solutions on GCP.'),
  ('Cisco', 'Cisco Certified Network Associate (CCNA)', 'Networking & Security', 'associate',
   ARRAY['networking', 'tcp/ip', 'linux', 'security', 'routing'], 'https://flyy4.com', '10 weeks',
   'IP connectivity, network access, security fundamentals, and automation.'),
  ('CompTIA', 'CompTIA Security+', 'Cybersecurity', 'associate',
   ARRAY['cybersecurity', 'security', 'linux', 'networking', 'owasp'], 'https://flyy4.com', '8 weeks',
   'Core cybersecurity skills: threat analysis, risk management, and secure architecture.'),
  ('Oracle', 'Oracle Certified Associate: Java Programmer', 'Backend Engineering', 'associate',
   ARRAY['java', 'oop', 'sql', 'data structures', 'spring boot'], 'https://flyy4.com', '6–8 weeks',
   'Object-oriented Java development, collections, streams, and JVM fundamentals.'),
  ('Python Institute', 'PCAP: Certified Associate in Python Programming', 'Software & AI', 'associate',
   ARRAY['python', 'oop', 'data structures', 'algorithms', 'git'], 'https://flyy4.com', '5–6 weeks',
   'Core Python programming, modules, exceptions, OOP, and problem solving.'),
  ('CNCF', 'Certified Kubernetes Application Developer (CKAD)', 'Cloud & DevOps', 'professional',
   ARRAY['kubernetes', 'docker', 'ci/cd', 'linux', 'microservices'], 'https://flyy4.com', '8 weeks',
   'Designing, building, and deploying cloud-native apps on Kubernetes.'),
  ('Meta / Coursera', 'Meta Front-End Developer Professional Certificate', 'Full-Stack Web', 'associate',
   ARRAY['react', 'typescript', 'javascript', 'html', 'css', 'git'], 'https://flyy4.com', '8 weeks',
   'Modern React, responsive UI, accessibility, and frontend testing.'),
  ('PostgreSQL / Linux', 'PostgreSQL & SQL Performance Specialist', 'Data & Backend', 'associate',
   ARRAY['postgresql', 'sql', 'database', 'rest api', 'node.js'], 'https://flyy4.com', '4 weeks',
   'Relational schema design, indexing, query optimization, and backend integration.'),
  ('Red Hat', 'Red Hat Certified System Administrator (RHCSA)', 'Systems & DevOps', 'associate',
   ARRAY['linux', 'bash', 'c', 'c++', 'networking', 'docker'], 'https://flyy4.com', '8 weeks',
   'Enterprise Linux administration, shell scripting, storage, and container basics.')
ON CONFLICT (provider, title) DO NOTHING;

-- 5. Server-validated RPCs
CREATE OR REPLACE FUNCTION public.upsert_student_cv_profile(
  p_headline text DEFAULT '',
  p_summary text DEFAULT '',
  p_phone text DEFAULT '',
  p_location text DEFAULT '',
  p_linkedin_url text DEFAULT '',
  p_github_url text DEFAULT '',
  p_portfolio_url text DEFAULT '',
  p_degree text DEFAULT 'B.Tech',
  p_branch text DEFAULT '',
  p_graduation_year integer DEFAULT NULL,
  p_cgpa text DEFAULT '',
  p_skills text[] DEFAULT '{}',
  p_projects jsonb DEFAULT '[]'::jsonb,
  p_experience jsonb DEFAULT '[]'::jsonb,
  p_education jsonb DEFAULT '[]'::jsonb,
  p_achievements text[] DEFAULT '{}',
  p_certifications_earned text[] DEFAULT '{}',
  p_preferred_roles text[] DEFAULT '{}'
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := public.me();
  v_inst uuid := public.my_institution();
BEGIN
  IF v_uid IS NULL OR v_inst IS NULL OR public.my_role() <> 'student' THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  INSERT INTO public.student_cv_profiles (
    student_id, institution_id, headline, summary, phone, location,
    linkedin_url, github_url, portfolio_url, degree, branch, graduation_year, cgpa,
    skills, projects, experience, education, achievements, certifications_earned,
    preferred_roles, updated_at
  )
  VALUES (
    v_uid, v_inst, coalesce(p_headline, ''), coalesce(p_summary, ''),
    coalesce(p_phone, ''), coalesce(p_location, ''),
    coalesce(p_linkedin_url, ''), coalesce(p_github_url, ''), coalesce(p_portfolio_url, ''),
    coalesce(nullif(trim(p_degree), ''), 'B.Tech'), coalesce(p_branch, ''),
    p_graduation_year, coalesce(p_cgpa, ''),
    coalesce(p_skills, '{}'), coalesce(p_projects, '[]'::jsonb),
    coalesce(p_experience, '[]'::jsonb), coalesce(p_education, '[]'::jsonb),
    coalesce(p_achievements, '{}'), coalesce(p_certifications_earned, '{}'),
    coalesce(p_preferred_roles, '{}'), now()
  )
  ON CONFLICT (student_id) DO UPDATE SET
    headline = EXCLUDED.headline,
    summary = EXCLUDED.summary,
    phone = EXCLUDED.phone,
    location = EXCLUDED.location,
    linkedin_url = EXCLUDED.linkedin_url,
    github_url = EXCLUDED.github_url,
    portfolio_url = EXCLUDED.portfolio_url,
    degree = EXCLUDED.degree,
    branch = EXCLUDED.branch,
    graduation_year = EXCLUDED.graduation_year,
    cgpa = EXCLUDED.cgpa,
    skills = EXCLUDED.skills,
    projects = EXCLUDED.projects,
    experience = EXCLUDED.experience,
    education = EXCLUDED.education,
    achievements = EXCLUDED.achievements,
    certifications_earned = EXCLUDED.certifications_earned,
    preferred_roles = EXCLUDED.preferred_roles,
    updated_at = now();

  PERFORM public.audit(
    'student_cv_profile_updated',
    'student_cv_profile',
    v_uid::text,
    jsonb_build_object('skills_count', coalesce(array_length(p_skills, 1), 0)),
    v_inst
  );

  RETURN v_uid;
END;
$$;

CREATE OR REPLACE FUNCTION public.apply_to_job(
  p_job_id uuid,
  p_tailored_cv jsonb DEFAULT '{}'::jsonb,
  p_match_score integer DEFAULT 0,
  p_matched_skills text[] DEFAULT '{}',
  p_missing_skills text[] DEFAULT '{}',
  p_notes text DEFAULT ''
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := public.me();
  v_inst uuid := public.my_institution();
  v_job_active boolean;
  v_app_id uuid;
  v_score integer := greatest(0, least(100, coalesce(p_match_score, 0)));
BEGIN
  IF v_uid IS NULL OR v_inst IS NULL OR public.my_role() <> 'student' THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT active INTO v_job_active
  FROM public.placement_jobs
  WHERE id = p_job_id;

  IF v_job_active IS NOT TRUE THEN
    RAISE EXCEPTION 'job_not_found';
  END IF;

  INSERT INTO public.job_applications (
    institution_id, student_id, job_id, status,
    tailored_cv_snapshot, match_score, matched_skills, missing_skills, notes,
    applied_at, updated_at
  )
  VALUES (
    v_inst, v_uid, p_job_id, 'applied',
    coalesce(p_tailored_cv, '{}'::jsonb), v_score,
    coalesce(p_matched_skills, '{}'), coalesce(p_missing_skills, '{}'),
    coalesce(p_notes, ''), now(), now()
  )
  ON CONFLICT (student_id, job_id) DO UPDATE SET
    status = 'applied',
    tailored_cv_snapshot = EXCLUDED.tailored_cv_snapshot,
    match_score = EXCLUDED.match_score,
    matched_skills = EXCLUDED.matched_skills,
    missing_skills = EXCLUDED.missing_skills,
    notes = EXCLUDED.notes,
    updated_at = now()
  RETURNING id INTO v_app_id;

  PERFORM public.audit(
    'job_applied',
    'job_application',
    v_app_id::text,
    jsonb_build_object('job_id', p_job_id, 'match_score', v_score),
    v_inst
  );

  RETURN v_app_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.withdraw_job_application(p_application_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := public.me();
  v_inst uuid := public.my_institution();
  v_owner uuid;
BEGIN
  IF v_uid IS NULL OR public.my_role() <> 'student' THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT student_id INTO v_owner
  FROM public.job_applications
  WHERE id = p_application_id;

  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF v_owner <> v_uid THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  UPDATE public.job_applications
  SET status = 'withdrawn', updated_at = now()
  WHERE id = p_application_id;

  PERFORM public.audit(
    'job_application_withdrawn',
    'job_application',
    p_application_id::text,
    '{}'::jsonb,
    v_inst
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.upsert_industry_certification(
  p_id uuid DEFAULT NULL,
  p_provider text DEFAULT '',
  p_title text DEFAULT '',
  p_track text DEFAULT '',
  p_level text DEFAULT 'associate',
  p_skills text[] DEFAULT '{}',
  p_flyy4_url text DEFAULT 'https://flyy4.com',
  p_duration_hint text DEFAULT '',
  p_description text DEFAULT '',
  p_active boolean DEFAULT true
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := public.me();
  v_id uuid;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF trim(coalesce(p_provider, '')) = '' OR trim(coalesce(p_title, '')) = '' THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  IF p_id IS NOT NULL THEN
    UPDATE public.industry_certifications SET
      provider = trim(p_provider),
      title = trim(p_title),
      track = coalesce(nullif(trim(p_track), ''), 'General'),
      level = CASE WHEN p_level IN ('foundational', 'associate', 'professional') THEN p_level ELSE 'associate' END,
      skills = coalesce(p_skills, '{}'),
      flyy4_url = coalesce(nullif(trim(p_flyy4_url), ''), 'https://flyy4.com'),
      duration_hint = coalesce(p_duration_hint, ''),
      description = coalesce(p_description, ''),
      active = coalesce(p_active, true)
    WHERE id = p_id
    RETURNING id INTO v_id;

    IF v_id IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
  ELSE
    INSERT INTO public.industry_certifications (
      provider, title, track, level, skills, flyy4_url, duration_hint, description, active
    )
    VALUES (
      trim(p_provider), trim(p_title),
      coalesce(nullif(trim(p_track), ''), 'General'),
      CASE WHEN p_level IN ('foundational', 'associate', 'professional') THEN p_level ELSE 'associate' END,
      coalesce(p_skills, '{}'),
      coalesce(nullif(trim(p_flyy4_url), ''), 'https://flyy4.com'),
      coalesce(p_duration_hint, ''),
      coalesce(p_description, ''),
      coalesce(p_active, true)
    )
    RETURNING id INTO v_id;
  END IF;

  PERFORM public.audit(
    'industry_certification_upserted',
    'industry_certification',
    v_id::text,
    jsonb_build_object('provider', p_provider, 'title', p_title),
    public.my_institution()
  );

  RETURN v_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.upsert_student_cv_profile(
  text, text, text, text, text, text, text, text, text, integer, text,
  text[], jsonb, jsonb, jsonb, text[], text[], text[]
) FROM anon;
GRANT EXECUTE ON FUNCTION public.upsert_student_cv_profile(
  text, text, text, text, text, text, text, text, text, integer, text,
  text[], jsonb, jsonb, jsonb, text[], text[], text[]
) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.apply_to_job(uuid, jsonb, integer, text[], text[], text) FROM anon;
GRANT EXECUTE ON FUNCTION public.apply_to_job(uuid, jsonb, integer, text[], text[], text) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.withdraw_job_application(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.withdraw_job_application(uuid) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.upsert_industry_certification(
  uuid, text, text, text, text, text[], text, text, text, boolean
) FROM anon;
GRANT EXECUTE ON FUNCTION public.upsert_industry_certification(
  uuid, text, text, text, text, text[], text, text, text, boolean
) TO authenticated;

-- 6. Hourly pg_cron schedule for sync-jobs (skipped gracefully if pg_cron/pg_net absent, e.g., PGlite)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
    PERFORM cron.unschedule('xeio-sync-jobs-hourly')
    WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'xeio-sync-jobs-hourly');

    PERFORM cron.schedule(
      'xeio-sync-jobs-hourly',
      '0 * * * *',
      $cron$
      SELECT net.http_post(
        url := current_setting('app.settings.supabase_url', true) || '/functions/v1/sync-jobs',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-cron-secret', coalesce(current_setting('app.settings.cron_secret', true), '')
        ),
        body := '{"source":"cron"}'::jsonb
      );
      $cron$
    );
  END IF;
EXCEPTION
  WHEN OTHERS THEN
    NULL;
END;
$$;
