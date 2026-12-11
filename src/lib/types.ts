import type { UserRole } from './logic/routing';

export type PlanTier = 'pro' | 'elite';
export type SubscriptionStatus = 'sent' | 'approved' | 'rejected';

export interface Institution {
  id: string;
  name: string;
  email_domain: string;
  plan: PlanTier | null;
  plan_start: string | null;
  plan_end: string | null;
  min_attendance_pct: number;
  attainment_threshold_pct: number;
  level_1_pct: number;
  level_2_pct: number;
  level_3_pct: number;
  internal_weight: number;
  endsem_weight: number;
  created_at: string;
}

export interface School {
  id: string;
  institution_id: string;
  name: string;
  dean_id: string | null;
}

export interface Department {
  id: string;
  institution_id: string;
  school_id: string;
  code: string;
  name: string;
  hod_id: string | null;
}

export interface Profile {
  id: string;
  institution_id: string | null;
  email: string;
  full_name: string;
  role: UserRole;
  roles?: UserRole[];
  school_id: string | null;
  department_id: string | null;
  hod_department_id?: string | null;
  dean_school_id?: string | null;
  roll_no: string | null;
  phone?: string | null;
  whatsapp_opt_in?: boolean;
  active: boolean;
  plan_override: PlanTier | null;
  calendar_token: string;
  created_at: string;
}

export interface Invite {
  id: string;
  email: string;
  institution_id: string | null;
  role: UserRole;
  full_name: string;
  school_id: string | null;
  department_id: string | null;
  hod_department_id?: string | null;
  dean_school_id?: string | null;
  roll_no: string | null;
  created_at: string;
  accepted_at: string | null;
}

export interface Plan {
  tier: PlanTier;
  total_cap: number;
  daily_cap: number;
}

export interface SubscriptionRequest {
  id: string;
  institution_id: string;
  requested_by: string | null;
  scope_label: string;
  plan: PlanTier;
  start_date: string;
  months: 3 | 6 | 12;
  status: SubscriptionStatus;
  decided_by: string | null;
  decided_at: string | null;
  created_at: string;
}

export interface AiUsageReportRow {
  user_id: string;
  full_name: string;
  email: string;
  institution_id: string;
  institution_name: string;
  tier: PlanTier | null;
  plan_end: string | null;
  total_cap: number;
  daily_cap: number;
  total_used: number;
  today_used: number;
  plan_active: boolean;
}

export interface AuditFeedRow {
  id: string;
  at: string;
  action: string;
  object_type: string;
  object_id: string | null;
  actor_name: string;
  actor_role: UserRole | null;
  actor_email: string | null;
  institution_id?: string | null;
  institution_name?: string | null;
  detail: Record<string, unknown>;
}

export type PlanApprovalStatus = 'draft' | 'sent' | 'approved' | 'declined';
export type SessionStatus = 'none' | 'draft' | 'active' | 'conducted';

export interface RubricWeights {
  att: number;
  pre: number;
  post: number;
  vis: number;
  hid: number;
  viva: number;
}

export type StudentSyllabusLevel = 'ug_basic' | 'ug_advanced' | 'pg_advanced';

export interface SyllabusUnit {
  unit: number;
  co: string;
  title: string;
  topics: string[];
  hours: number;
}

export interface CourseSyllabus {
  syllabus_title: string;
  student_level: StudentSyllabusLevel;
  level_summary: string;
  units: SyllabusUnit[];
  updated_at?: string;
}

export interface CoInternalRubricItem {
  co_id: string;
  co_code: string;
  exam_name: string;
  marks: number;
}

export interface CourseMarkingScheme {
  internal_marks: number;
  co_rubric: CoInternalRubricItem[];
  model_marks: number;
  lab_internals_marks: number;
  endsem_test_marks: number;
  endsem_viva_marks: number;
}

export interface FaScheduleWindow {
  fa_index: number;
  fa_label: string;
  co_id: string;
  co_code: string;
  after_session: number;
  window_start: string;
  window_end: string;
  allowed_dates: string[];
  scheduled_date: string;
  marks: number;
}

export interface SessionPlanSchedule {
  sessions_per_co?: number;
  fa_windows?: FaScheduleWindow[];
  model_date?: string;
  endsem_date?: string;
}

export interface Course {
  id: string;
  institution_id: string;
  department_id: string;
  faculty_id: string;
  code: string;
  title: string;
  ltpc: string;
  programme: string;
  semester: string;
  section: string;
  academic_year: string;
  course_category?: 'regular' | 'backpaper' | 'value_added';
  plan_status: PlanApprovalStatus;
  plan_remark: string | null;
  rubric: RubricWeights;
  marking_scheme?: CourseMarkingScheme | null;
  session_plan_schedule?: SessionPlanSchedule | null;
  session_plan_status?: PlanApprovalStatus;
  session_plan_remark?: string | null;
  allowed_langs: string[];
  attainment_target: number;
  final_status: string;
  syllabus?: CourseSyllabus | null;
  created_at: string;
}

export interface CourseOutcome {
  id: string;
  course_id: string;
  institution_id: string;
  code: string;
  statement: string;
  btl: number;
  unit: number;
}

export interface CoPoMapRow {
  id: string;
  course_id: string;
  institution_id: string;
  co_id: string;
  po_code: string;
  level: number;
}

export interface Batch {
  id: string;
  course_id: string;
  institution_id: string;
  name: string;
  class_code: string;
  slot: string;
  room: string;
  staff: string;
  created_at: string;
}

export interface Enrollment {
  id: string;
  course_id: string;
  batch_id: string;
  institution_id: string;
  student_id: string;
  created_at: string;
}

export interface PendingEnrollment {
  id: string;
  course_id: string;
  batch_id: string;
  institution_id: string;
  email: string;
  roll_no: string;
  full_name: string;
  created_at: string;
}

export interface SessionRow {
  id: string;
  course_id: string;
  institution_id: string;
  n: number;
  topic: string;
  co_id: string | null;
  btl: number;
  scheduled_date: string | null;
  status: SessionStatus;
  hod_override_event?: string | null;
  pre_open: string | null;
  pre_close: string | null;
  post_close: string | null;
  created_at: string;
}

export interface HolidayRow {
  id: string;
  institution_id: string;
  day: string;
  label: string;
}

export interface AiUsageSummary {
  tier: PlanTier | null;
  plan_start: string | null;
  plan_end: string | null;
  total_cap: number;
  daily_cap: number;
  total_used: number;
  today_used: number;
  plan_active: boolean;
}

export type QuestionDifficulty = 'easy' | 'medium' | 'hard';
export type QuestionStatus = 'candidate' | 'approved' | 'rejected';
export type QuestionSource = 'ai' | 'faculty';
export type BankType = 'pre' | 'post';

export interface QuestionRow {
  id: string;
  institution_id: string;
  course_id: string;
  kind: 'lab' | 'endsem' | 'task';
  session_id: string | null;
  assessment_id: string | null;
  co_code: string;
  difficulty: QuestionDifficulty;
  title: string;
  statement: string;
  input_spec: string;
  output_spec: string;
  constraints: string;
  starter_code: Record<string, string>;
  status: QuestionStatus;
  source: QuestionSource;
  valid: boolean | null;
  validation_note: string | null;
  created_by: string | null;
  created_at: string;
}

export interface TestCaseRow {
  id: string;
  institution_id: string;
  question_id: string;
  ord: number;
  input: string;
  expected: string;
  hidden: boolean;
  marks: number;
}

export interface ReferenceSolutionRow {
  id: string;
  institution_id: string;
  question_id: string;
  lang: string;
  code: string;
}

export interface SessionQuestionRow {
  id: string;
  institution_id: string;
  session_id: string;
  slot: 1 | 2;
  question_id: string;
}

export interface BankItemRow {
  id: string;
  institution_id: string;
  session_id: string;
  bank: BankType;
  level: QuestionDifficulty;
  stem: string;
  options: string[];
  answer: number;
  approved: boolean;
  created_at: string;
}

export interface SubmissionRow {
  id: string;
  institution_id: string;
  course_id: string;
  session_id: string | null;
  session_run_id: string | null;
  exam_paper_id: string | null;
  student_id: string;
  question_id: string;
  context: 'lab' | 'exam';
  mode: 'run' | 'submit';
  lang: string;
  code: string;
  visible_passed: number;
  visible_total: number;
  hidden_passed: number;
  hidden_total: number;
  marks: number;
  verdict: string;
  runtime_ms: number;
  memory_kb: number;
  created_at: string;
}

export type AttendanceState = 'present' | 'late' | 'absent';

export interface SessionRunRow {
  id: string;
  institution_id: string;
  session_id: string;
  batch_id: string;
  started_at: string | null;
  ended_at: string | null;
  attendance_done: boolean;
  post_close: string | null;
  remark: string;
  created_at: string;
}

export interface AttendanceRow {
  id: string;
  institution_id: string;
  session_run_id: string | null;
  assessment_id: string | null;
  student_id: string;
  state: AttendanceState;
  marked_by: string | null;
  at: string;
}

export interface TestAttemptRow {
  id: string;
  institution_id: string;
  session_id: string;
  student_id: string;
  bank: BankType;
  item_ids: string[];
  answers: Record<string, number>;
  score: number | null;
  started_at: string;
  submitted_at: string | null;
}

export interface DraftRow {
  id: string;
  institution_id: string;
  student_id: string;
  question_id: string;
  context: 'lab' | 'exam';
  lang: string;
  code: string;
  updated_at: string;
}

export interface VivaRow {
  id: string;
  institution_id: string;
  session_id: string | null;
  assessment_id: string | null;
  student_id: string;
  marks: number;
  examiner_id: string;
  updated_at: string;
}

export interface CourseFlagRow {
  id: string;
  institution_id: string;
  course_id: string;
  student_id: string;
  kind: 'slow' | 'fast';
  note: string;
  created_by: string | null;
  created_at: string;
}

export interface NotificationRow {
  id: string;
  institution_id: string;
  user_id: string;
  kind: string;
  title: string;
  body: string;
  link: string;
  read_at: string | null;
  created_at: string;
}

export type ClassItemKind = 'task' | 'resource' | 'announcement';
export type ClassTaskType = 'quiz' | 'fill' | 'predict' | 'debug' | 'assignment' | 'poll';

export interface ClassItemRow {
  id: string;
  institution_id: string;
  course_id: string;
  week: number;
  kind: ClassItemKind;
  task_type: ClassTaskType | null;
  title: string;
  body: string;
  payload: {
    code?: string;
    options?: string[];
  };
  due_at: string | null;
  url: string | null;
  file_path: string | null;
  created_by: string | null;
  created_at: string;
}

export interface ClassAnswerKeyRow {
  item_id: string;
  institution_id: string;
  answer: {
    expected?: string;
    accept?: string[];
  };
}

export interface ClassResponseRow {
  id: string;
  institution_id: string;
  item_id: string;
  student_id: string;
  answer: {
    value?: string;
  };
  score: number | null;
  submitted_at: string;
}

export interface CourseNotesRow {
  id: string;
  institution_id: string;
  course_id: string;
  bos_suggestions: string;
  internal_summary: string;
  overall_summary: string;
  updated_by: string | null;
  updated_at: string;
}

export interface CourseSnapshotRow {
  id: string;
  institution_id: string;
  course_id: string;
  students: number;
  internal_mean: number;
  below_40: number;
  co_internal: Record<string, number>;
  co_overall: Record<string, number>;
  overall_pct: number;
  computed_at: string;
}

export interface VerifyLabFileResult {
  found: boolean;
  reason?: 'revoked' | 'expired';
  institution_name?: string;
  course_code?: string;
  course_title?: string;
  academic_year?: string;
  semester?: string;
  student_name?: string;
  roll_no?: string;
  attendance_pct?: number;
  internal_out_of_100?: number;
  final_status?: string;
  verification_code?: string;
}

export interface CvProjectEntry {
  title: string;
  tech_stack: string[];
  description: string;
  link?: string;
}

export interface CvExperienceEntry {
  role: string;
  company: string;
  duration: string;
  highlights: string;
}

export interface CvEducationEntry {
  level?: '10th' | '12th' | 'diploma' | 'sem_cgpa' | 'language';
  institution: string;
  board_group?: string;
  specialization?: string;
  marks_obtained?: string;
  total_marks?: string;
  completed_year?: string;
  semester?: number;
  cgpa?: string;
  fixed?: boolean;
  language?: string;
  read?: boolean;
  write?: boolean;
  speak?: boolean;
  degree: string;
  year: string;
  score: string;
}

export interface StudentCvProfile {
  student_id: string;
  institution_id: string;
  headline: string;
  summary: string;
  phone: string;
  location: string;
  linkedin_url: string;
  github_url: string;
  portfolio_url: string;
  degree: string;
  branch: string;
  graduation_year: number | null;
  cgpa: string;
  skills: string[];
  projects: CvProjectEntry[];
  experience: CvExperienceEntry[];
  education: CvEducationEntry[];
  achievements: string[];
  certifications_earned: string[];
  preferred_roles: string[];
  news_topics?: string[];
  updated_at: string;
}

export interface PlacementJob {
  id: string;
  external_id: string;
  source:
    | 'remotive'
    | 'arbeitnow'
    | 'themuse'
    | 'greenhouse'
    | 'lever'
    | 'jobicy'
    | 'himalayas'
    | 'adzuna'
    | 'jooble'
    | 'jsearch'
    | 'company_career'
    | 'manual';
  title: string;
  company: string;
  location: string;
  country?: string;
  remote_type: 'remote' | 'hybrid' | 'onsite';
  job_type: string;
  field: string;
  experience_level: string;
  salary_text: string;
  description: string;
  required_skills: string[];
  apply_url: string;
  posted_at: string;
  synced_at: string;
  active: boolean;
  recruiting_status?: 'actively_recruiting' | 'trending' | 'expired';
  apply_deadline?: string | null;
}

export type JobApplicationStatus =
  | 'applied'
  | 'shortlisted'
  | 'interview'
  | 'offer'
  | 'rejected'
  | 'withdrawn';

export interface JobApplication {
  id: string;
  institution_id: string;
  student_id: string;
  job_id: string;
  status: JobApplicationStatus;
  tailored_cv_snapshot: Record<string, unknown>;
  match_score: number;
  matched_skills: string[];
  missing_skills: string[];
  notes: string;
  applied_at: string;
  updated_at: string;
}

export interface IndustryCertification {
  id: string;
  provider: string;
  title: string;
  track: string;
  level: 'foundational' | 'associate' | 'professional';
  skills: string[];
  flyy4_url: string;
  duration_hint: string;
  description: string;
  active: boolean;
  created_at: string;
}

export interface StudentJobAction {
  student_id: string;
  job_id: string;
  institution_id: string;
  liked: boolean;
  saved: boolean;
  updated_at: string;
}

export interface CareerNewsItem {
  id: string;
  external_id: string;
  title: string;
  summary: string;
  source: string;
  topic: string;
  url: string;
  published_at: string;
  synced_at: string;
  active: boolean;
}

export interface AdminPlacementJobInsight {
  job_id: string;
  title: string;
  company: string;
  source: string;
  country: string;
  recruiting_status: 'actively_recruiting' | 'trending' | 'expired';
  posted_at: string;
  apply_url: string;
  likes_count: number;
  saves_count: number;
  applications_count: number;
  liked_by: Array<{ name: string; email: string; updated_at: string }>;
  applied_by: Array<{
    name: string;
    email: string;
    status: JobApplicationStatus;
    match_score: number;
    applied_at: string;
  }>;
}

export interface AdminPlacementInsights {
  summary: {
    total_active_jobs: number;
    india_jobs: number;
    trending_jobs: number;
    total_likes: number;
    total_saves: number;
    total_applications: number;
  };
  jobs: AdminPlacementJobInsight[];
}

export interface CompanyCareerSource {
  id: string;
  company_name: string;
  careers_url: string;
  provider: 'auto' | 'greenhouse' | 'lever' | 'ashby' | 'generic';
  board_slug: string;
  country: string;
  active: boolean;
  last_synced_at: string | null;
  last_job_count: number;
  last_error: string;
  created_at: string;
}

export type EngagementKind =
  | 'kahoot_quiz'
  | 'flashcards'
  | 'match_columns'
  | 'wordcloud'
  | 'youtube'
  | 'ppt'
  | 'pdf';

export type EngagementStatus = 'draft' | 'live' | 'completed' | 'closed';

export interface KahootQuestionItem {
  prompt: string;
  options: string[];
  correct_index: number;
  timer_seconds?: number;
}

export interface FlashcardItem {
  front: string;
  back: string;
}

export interface MatchPairItem {
  left: string;
  right: string;
}

export interface EngagementActivity {
  id: string;
  course_id: string;
  created_by: string;
  title: string;
  kind: EngagementKind;
  status: EngagementStatus;
  current_question_index: number;
  question_started_at: string | null;
  timer_seconds: number;
  content: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface EngagementResponse {
  id: string;
  activity_id: string;
  course_id: string;
  student_id: string;
  question_index: number;
  answer_json: Record<string, unknown>;
  is_correct: boolean | null;
  points: number;
  created_at: string;
}

export interface EngagementLeaderboardRow {
  student_id: string;
  full_name: string;
  roll_no: string;
  total_points: number;
  correct_count: number;
}

export interface PdfAssignmentQuestion {
  id: string;
  prompt: string;
  max_marks: number;
}

export interface PdfAnnotationStroke {
  id: string;
  page: number;
  type: 'pen' | 'highlight' | 'note';
  color: string;
  width?: number;
  points?: Array<[number, number]>;
  x?: number;
  y?: number;
  text?: string;
}

export interface PdfAssignment {
  id: string;
  course_id: string;
  created_by: string;
  title: string;
  kind: 'assignment' | 'class_test' | 'assessment';
  instructions: string;
  due_at: string | null;
  allow_late_submission?: boolean;
  question_file_path?: string;
  question_file_name?: string;
  class_test_active?: boolean;
  class_test_activated_at?: string | null;
  scores_released?: boolean;
  graded: boolean;
  co_code: string | null;
  questions: PdfAssignmentQuestion[];
  total_marks: number;
  active: boolean;
  created_at: string;
}

export interface PdfAssignmentSubmission {
  id: string;
  assignment_id: string;
  course_id: string;
  student_id: string;
  storage_path: string;
  file_name: string;
  extracted_text: string;
  question_marks: Record<string, number>;
  total_awarded: number | null;
  feedback: string;
  evaluated_at: string | null;
  evaluated_by: string | null;
  ai_score: number | null;
  plag_score: number | null;
  plag_report: Record<string, unknown>;
  is_late?: boolean;
  annotations?: PdfAnnotationStroke[];
  submitted_at: string;
}

export interface StaffQualificationEntry {
  degree: string;
  specialization: string;
  institution: string;
  year: string;
}

export interface StaffPublicationEntry {
  title: string;
  venue: string;
  year: string;
  url: string;
}

export interface StaffLanguageEntry {
  language: string;
  read: boolean;
  write: boolean;
  speak: boolean;
}

export interface StaffTimetablePeriod {
  periodNo: number;
  label: string;
  startTime: string;
  endTime: string;
}

export interface StaffTimetableEntry {
  subject: string;
  roomOrBatch: string;
  kind: 'lab' | 'lecture' | 'tutorial' | 'mentoring' | 'free';
}

export interface StaffProfile {
  user_id: string;
  institution_id: string;
  full_name?: string;
  joining_date?: string | null;
  official_email?: string;
  official_email_verified?: boolean;
  official_email_verified_at?: string | null;
  phone_verified?: boolean;
  phone_verified_at?: string | null;
  department_id?: string | null;
  department_name?: string;
  dean_name?: string;
  hod_name?: string;
  period_count?: number;
  timetable_periods?: StaffTimetablePeriod[];
  timetable_entries?: Record<string, StaffTimetableEntry>;
  designation: string;
  employee_code: string;
  headline: string;
  bio: string;
  phone: string;
  whatsapp_no: string;
  office_room: string;
  office_hours: string;
  highest_qualification: string;
  experience_years: number | null;
  specializations: string[];
  research_interests: string[];
  qualifications: StaffQualificationEntry[];
  publications: StaffPublicationEntry[];
  awards: string[];
  languages: StaffLanguageEntry[];
  linkedin_url: string;
  google_scholar_url: string;
  orcid_url: string;
  github_url: string;
  website_url: string;
  updated_at: string;
}

export interface ClassAttendanceSessionRow {
  id: string;
  institution_id: string;
  course_id: string;
  session_id: string;
  batch_id: string;
  planned_duration_seconds: number;
  started_at: string | null;
  ended_at: string | null;
  status: 'draft' | 'live' | 'ended' | 'confirmed';
  confirmed_at: string | null;
  confirmed_by: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ClassAttendanceEntryRow {
  id: string;
  class_session_id: string;
  institution_id: string;
  course_id: string;
  session_id: string;
  batch_id: string;
  student_id: string;
  active_seconds: number;
  auto_state: AttendanceState;
  manual_override_state: AttendanceState | null;
  manual_override_reason: string;
  final_state: AttendanceState;
  source: 'portal' | 'engagement' | 'lab' | 'manual';
  first_seen_at: string | null;
  last_heartbeat_at: string | null;
  overridden_by: string | null;
  overridden_at: string | null;
  updated_at: string;
}




