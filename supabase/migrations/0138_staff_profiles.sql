-- 0138_staff_profiles.sql
-- Academic & Bio-data profiles for Faculty, HOD, and Academic Leadership (1:1 with profiles.id).

CREATE TABLE IF NOT EXISTS public.staff_profiles (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  institution_id uuid NOT NULL REFERENCES public.institutions(id) ON DELETE CASCADE,
  designation text NOT NULL DEFAULT '',
  employee_code text NOT NULL DEFAULT '',
  headline text NOT NULL DEFAULT '',
  bio text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  whatsapp_no text NOT NULL DEFAULT '',
  office_room text NOT NULL DEFAULT '',
  office_hours text NOT NULL DEFAULT '',
  highest_qualification text NOT NULL DEFAULT '',
  experience_years integer,
  specializations text[] NOT NULL DEFAULT '{}',
  research_interests text[] NOT NULL DEFAULT '{}',
  qualifications jsonb NOT NULL DEFAULT '[]'::jsonb,
  publications jsonb NOT NULL DEFAULT '[]'::jsonb,
  awards text[] NOT NULL DEFAULT '{}',
  languages jsonb NOT NULL DEFAULT '[]'::jsonb,
  linkedin_url text NOT NULL DEFAULT '',
  google_scholar_url text NOT NULL DEFAULT '',
  orcid_url text NOT NULL DEFAULT '',
  github_url text NOT NULL DEFAULT '',
  website_url text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.staff_profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS staff_profiles_select ON public.staff_profiles;
CREATE POLICY staff_profiles_select ON public.staff_profiles
  FOR SELECT TO authenticated
  USING (
    user_id = public.me()
    OR public.is_super_admin()
    OR institution_id = public.my_institution()
  );

DROP POLICY IF EXISTS staff_profiles_insert ON public.staff_profiles;
CREATE POLICY staff_profiles_insert ON public.staff_profiles
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = public.me()
    AND institution_id = public.my_institution()
    AND public.my_role() IN ('faculty', 'hod', 'dean', 'coe', 'vc', 'super_admin')
  );

DROP POLICY IF EXISTS staff_profiles_update ON public.staff_profiles;
CREATE POLICY staff_profiles_update ON public.staff_profiles
  FOR UPDATE TO authenticated
  USING (
    user_id = public.me()
    AND public.my_role() IN ('faculty', 'hod', 'dean', 'coe', 'vc', 'super_admin')
  )
  WITH CHECK (
    user_id = public.me()
    AND institution_id = public.my_institution()
    AND public.my_role() IN ('faculty', 'hod', 'dean', 'coe', 'vc', 'super_admin')
  );
