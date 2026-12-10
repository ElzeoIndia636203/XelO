import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Banner, Card, Chip, ErrorNote, Loading, PageHead } from '../../../components/ui';
import { errorMessage } from '../../../lib/errors';
import { useLoad } from '../../../lib/hooks';
import {
  computeOverallCgpaFromSems,
  normalizeSkillList,
  parseEarnedCerts,
  serializeEarnedCert,
  type EarnedCertItem,
} from '../../../lib/logic/placement';
import { useSession } from '../../../lib/session';
import { fn, rpc, supabase } from '../../../lib/supabase';
import type {
  CvEducationEntry,
  CvExperienceEntry,
  CvProjectEntry,
  StudentCvProfile,
} from '../../../lib/types';
import { StudentShell } from './StudentShell';

const LANGUAGE_OPTIONS = [
  'English',
  'Hindi',
  'Marathi',
  'Tamil',
  'Telugu',
  'Kannada',
  'Malayalam',
  'Bengali',
  'Gujarati',
  'Punjabi',
  'German',
  'French',
  'Spanish',
  'Japanese',
  'Mandarin Chinese',
  'Korean',
  'Arabic',
  'Portuguese',
  'Russian',
  'Italian',
  'Other',
] as const;

const twoColGrid = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))',
  gap: 12,
} as const;

const fullField = {
  width: '100%',
  minWidth: 0,
  boxSizing: 'border-box',
} as const;

function splitCsv(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function StudentProfilePage() {
  const { profile } = useSession();
  const { data, loading, error } = useLoad(async () => {
    const [{ data: cv }, { data: enr }] = await Promise.all([
      supabase
        .from('student_cv_profiles')
        .select('*')
        .eq('student_id', profile?.id ?? '')
        .maybeSingle(),
      supabase
        .from('enrollments')
        .select('course:courses(code, title, allowed_langs)')
        .eq('student_id', profile?.id ?? ''),
    ]);
    return {
      cv: (cv as StudentCvProfile | null) ?? null,
      courses: (enr ?? [])
        .map((r) => (r as unknown as { course: { code: string; title: string; allowed_langs: string[] } | null }).course)
        .filter((c): c is { code: string; title: string; allowed_langs: string[] } => Boolean(c)),
    };
  }, [profile?.id]);

  return (
    <StudentShell activeTab="profile">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <PageHead
          kicker="STUDENT CV PROFILE"
          title="Resume & Career Profile"
          lead="Complete your details once to generate job-tailored CVs and live JD skill scores."
          actions={
            <Link className="btn btn-primary" to="/student/placements">
              Browse Placements
            </Link>
          }
        />

        {error ? <ErrorNote message={error} /> : null}
        {loading && !data ? <Loading /> : null}

        {data ? (
          <StudentProfileForm
            key={data.cv?.updated_at ?? 'new'}
            initial={data.cv}
            courses={data.courses}
            onboardedEmail={profile?.email ?? ''}
            onboardedPhone={profile?.phone ?? ''}
          />
        ) : null}
      </div>
    </StudentShell>
  );
}

function StudentProfileForm({
  initial,
  courses,
  onboardedEmail,
  onboardedPhone,
}: {
  initial: StudentCvProfile | null;
  courses: Array<{ code: string; title: string; allowed_langs: string[] }>;
  onboardedEmail: string;
  onboardedPhone: string;
}) {
  const [headline, setHeadline] = useState(initial?.headline ?? '');
  const [summary, setSummary] = useState(initial?.summary ?? '');
  const [phone, setPhone] = useState(initial?.phone || onboardedPhone || '');
  const [location, setLocation] = useState(initial?.location ?? '');
  const [linkedinUrl, setLinkedinUrl] = useState(initial?.linkedin_url ?? '');
  const [githubUrl, setGithubUrl] = useState(initial?.github_url ?? '');
  const [portfolioUrl, setPortfolioUrl] = useState(initial?.portfolio_url ?? '');
  const [degree, setDegree] = useState(initial?.degree || 'B.Tech');
  const [branch, setBranch] = useState(initial?.branch ?? '');
  const [graduationYear, setGraduationYear] = useState(
    initial?.graduation_year ? String(initial.graduation_year) : '',
  );
  const [cgpa, setCgpa] = useState(initial?.cgpa ?? '');
  const [skillsText, setSkillsText] = useState((initial?.skills ?? []).join(', '));
  const [rolesText, setRolesText] = useState((initial?.preferred_roles ?? []).join(', '));
  const [achievementsText, setAchievementsText] = useState((initial?.achievements ?? []).join('\n'));
  const [earnedCerts, setEarnedCerts] = useState<EarnedCertItem[]>(() =>
    parseEarnedCerts(initial?.certifications_earned ?? []),
  );
  const initialEdu = Array.isArray(initial?.education) ? initial.education : [];
  const findEdu = (lvl: '10th' | '12th' | 'diploma') =>
    initialEdu.find((e) => e.level === lvl);

  const [edu10, setEdu10] = useState(() => {
    const e = findEdu('10th');
    return {
      institution: e?.institution ?? '',
      board_group: e?.board_group ?? '',
      specialization: e?.specialization ?? '',
      marks_obtained: e?.marks_obtained ?? '',
      total_marks: e?.total_marks ?? '',
      completed_year: e?.completed_year ?? '',
    };
  });
  const [edu12, setEdu12] = useState(() => {
    const e = findEdu('12th');
    return {
      institution: e?.institution ?? '',
      board_group: e?.board_group ?? '',
      specialization: e?.specialization ?? '',
      marks_obtained: e?.marks_obtained ?? '',
      total_marks: e?.total_marks ?? '',
      completed_year: e?.completed_year ?? '',
    };
  });
  const [hasDiploma, setHasDiploma] = useState(() => Boolean(findEdu('diploma')));
  const [eduDiploma, setEduDiploma] = useState(() => {
    const e = findEdu('diploma');
    return {
      institution: e?.institution ?? '',
      board_group: e?.board_group ?? '',
      specialization: e?.specialization ?? '',
      marks_obtained: e?.marks_obtained ?? '',
      total_marks: e?.total_marks ?? '',
      completed_year: e?.completed_year ?? '',
    };
  });
  const [semCgpas, setSemCgpas] = useState<Array<{ semester: number; cgpa: string; fixed: boolean }>>(() =>
    Array.from({ length: 8 }, (_, idx) => {
      const sem = idx + 1;
      const found = initialEdu.find((e) => e.level === 'sem_cgpa' && e.semester === sem);
      const val = found?.cgpa ?? '';
      return {
        semester: sem,
        cgpa: val,
        fixed: Boolean(found?.fixed && val.trim()),
      };
    }),
  );

  const [languages, setLanguages] = useState<
    Array<{ language: string; customLanguage: string; read: boolean; write: boolean; speak: boolean }>
  >(() => {
    const saved = initialEdu
      .filter((e) => e.level === 'language' && e.language)
      .map((e) => {
        const lang = e.language ?? 'English';
        const preset = LANGUAGE_OPTIONS.includes(lang as (typeof LANGUAGE_OPTIONS)[number]) && lang !== 'Other';
        return {
          language: preset ? lang : 'Other',
          customLanguage: preset ? '' : lang,
          read: Boolean(e.read),
          write: Boolean(e.write),
          speak: Boolean(e.speak),
        };
      });
    return saved.length > 0
      ? saved
      : [
          { language: 'English', customLanguage: '', read: true, write: true, speak: true },
          { language: 'Hindi', customLanguage: '', read: true, write: true, speak: true },
        ];
  });

  const [projects, setProjects] = useState<CvProjectEntry[]>(
    Array.isArray(initial?.projects) ? initial.projects : [],
  );
  const [experience, setExperience] = useState<CvExperienceEntry[]>(
    Array.isArray(initial?.experience) ? initial.experience : [],
  );
  const [saving, setSaving] = useState(false);
  const [validatingCertIdx, setValidatingCertIdx] = useState<number | null>(null);
  const [saveMsg, setSaveMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function validateAndFetchCert(idx: number) {
    const target = earnedCerts[idx];
    if (!target || !/^https?:\/\/\S+/i.test(target.url.trim())) return;
    setValidatingCertIdx(idx);
    try {
      const res = await fn<{
        valid: boolean;
        title?: string;
        issuer?: string;
        issued_date?: string;
        final_url?: string;
        verified_at?: string;
      }>('validate-certificate', { url: target.url.trim() });

      setEarnedCerts((prev) =>
        prev.map((c, i) => {
          if (i !== idx) return c;
          return {
            ...c,
            url: res.final_url || c.url,
            title: c.title.trim() || res.title || c.title,
            issuer: c.issuer.trim() || res.issuer || c.issuer,
            issued_date: c.issued_date?.trim() || res.issued_date || '',
            verified: Boolean(res.valid),
            verified_at: res.verified_at || new Date().toISOString(),
          };
        }),
      );
      if (!res.valid) {
        setSaveMsg({
          ok: false,
          text: `Could not verify certificate URL "${target.url.trim()}". Please check that the link is public and reachable.`,
        });
      }
    } catch {
      // Keep manual fields editable if validation service is temporarily unreachable
    } finally {
      setValidatingCertIdx(null);
    }
  }

  const computedSemAvg = computeOverallCgpaFromSems(semCgpas);
  const fixedSemsCount = semCgpas.filter((s) => s.fixed && s.cgpa.trim()).length;

  function fixSem(semNum: number) {
    setSemCgpas((prev) => {
      const next = prev.map((s) =>
        s.semester === semNum && s.cgpa.trim() ? { ...s, fixed: true } : s,
      );
      const avg = computeOverallCgpaFromSems(next);
      if (avg) setCgpa(avg);
      return next;
    });
  }

  function unlockSem(semNum: number) {
    setSemCgpas((prev) => prev.map((s) => (s.semester === semNum ? { ...s, fixed: false } : s)));
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSaveMsg(null);
    try {
      const activeCerts = earnedCerts.filter((c) => c.title.trim() || c.url.trim());
      const validatedCerts: EarnedCertItem[] = [];
      for (const c of activeCerts) {
        if (!/^https?:\/\/\S+/i.test(c.url.trim())) {
          setSaveMsg({
            ok: false,
            text: `Verifiable certificate URL (https://...) is mandatory${c.title.trim() ? ` for "${c.title.trim()}"` : ''}.`,
          });
          setSaving(false);
          return;
        }
        let current = { ...c };
        if (!current.verified) {
          try {
            const vRes = await fn<{
              valid: boolean;
              title?: string;
              issuer?: string;
              issued_date?: string;
              final_url?: string;
              verified_at?: string;
            }>('validate-certificate', { url: current.url.trim() });
            current = {
              ...current,
              url: vRes.final_url || current.url,
              title: current.title.trim() || vRes.title || current.title,
              issuer: current.issuer.trim() || vRes.issuer || current.issuer,
              issued_date: current.issued_date?.trim() || vRes.issued_date || '',
              verified: Boolean(vRes.valid),
              verified_at: vRes.verified_at || new Date().toISOString(),
            };
          } catch {
            // Keep existing values if validator is unreachable
          }
        }
        if (!current.title.trim()) {
          setSaveMsg({ ok: false, text: 'Each certification needs a title (could not auto-fetch from URL).' });
          setSaving(false);
          return;
        }
        validatedCerts.push(current);
      }
      setEarnedCerts(validatedCerts);

      const normalizedSkills = normalizeSkillList(splitCsv(skillsText));
      const fixedSems = semCgpas.map((s) =>
        s.cgpa.trim() ? { ...s, fixed: true } : s,
      );
      setSemCgpas(fixedSems);
      const autoCgpa = computeOverallCgpaFromSems(fixedSems);
      const finalCgpa = autoCgpa || cgpa.trim();
      if (autoCgpa) setCgpa(autoCgpa);

      const educationEntries: CvEducationEntry[] = [];
      if (edu10.institution.trim() || edu10.marks_obtained.trim()) {
        educationEntries.push({
          level: '10th',
          institution: edu10.institution.trim(),
          board_group: edu10.board_group.trim(),
          specialization: edu10.specialization.trim(),
          marks_obtained: edu10.marks_obtained.trim(),
          total_marks: edu10.total_marks.trim(),
          completed_year: edu10.completed_year.trim(),
          degree: '10th (SSC)',
          year: edu10.completed_year.trim(),
          score: edu10.total_marks.trim()
            ? `${edu10.marks_obtained.trim()}/${edu10.total_marks.trim()}`
            : edu10.marks_obtained.trim(),
        });
      }
      if (edu12.institution.trim() || edu12.marks_obtained.trim()) {
        educationEntries.push({
          level: '12th',
          institution: edu12.institution.trim(),
          board_group: edu12.board_group.trim(),
          specialization: edu12.specialization.trim(),
          marks_obtained: edu12.marks_obtained.trim(),
          total_marks: edu12.total_marks.trim(),
          completed_year: edu12.completed_year.trim(),
          degree: '12th (HSC)',
          year: edu12.completed_year.trim(),
          score: edu12.total_marks.trim()
            ? `${edu12.marks_obtained.trim()}/${edu12.total_marks.trim()}`
            : edu12.marks_obtained.trim(),
        });
      }
      if (hasDiploma && (eduDiploma.institution.trim() || eduDiploma.marks_obtained.trim())) {
        educationEntries.push({
          level: 'diploma',
          institution: eduDiploma.institution.trim(),
          board_group: eduDiploma.board_group.trim(),
          specialization: eduDiploma.specialization.trim(),
          marks_obtained: eduDiploma.marks_obtained.trim(),
          total_marks: eduDiploma.total_marks.trim(),
          completed_year: eduDiploma.completed_year.trim(),
          degree: 'Diploma',
          year: eduDiploma.completed_year.trim(),
          score: eduDiploma.total_marks.trim()
            ? `${eduDiploma.marks_obtained.trim()}/${eduDiploma.total_marks.trim()}`
            : eduDiploma.marks_obtained.trim(),
        });
      }
      for (const s of fixedSems) {
        if (s.cgpa.trim()) {
          educationEntries.push({
            level: 'sem_cgpa',
            institution: '',
            semester: s.semester,
            cgpa: s.cgpa.trim(),
            fixed: true,
            degree: `Sem ${s.semester}`,
            year: '',
            score: s.cgpa.trim(),
          });
        }
      }
      for (const langRow of languages) {
        const name = (langRow.language === 'Other' ? langRow.customLanguage : langRow.language).trim();
        if (!name) continue;
        educationEntries.push({
          level: 'language',
          institution: '',
          language: name,
          read: langRow.read,
          write: langRow.write,
          speak: langRow.speak,
          degree: 'Language',
          year: '',
          score: [langRow.read ? 'Read' : '', langRow.write ? 'Write' : '', langRow.speak ? 'Speak' : '']
            .filter(Boolean)
            .join('/'),
        });
      }

      await rpc('upsert_student_cv_profile', {
        p_headline: headline.trim(),
        p_summary: summary.trim(),
        p_phone: phone.trim(),
        p_location: location.trim(),
        p_linkedin_url: linkedinUrl.trim(),
        p_github_url: githubUrl.trim(),
        p_portfolio_url: portfolioUrl.trim(),
        p_degree: degree.trim() || 'B.Tech',
        p_branch: branch.trim(),
        p_graduation_year: graduationYear.trim() ? Number(graduationYear) : null,
        p_cgpa: finalCgpa,
        p_skills: normalizedSkills,
        p_projects: projects.filter((p) => p.title.trim()),
        p_experience: experience.filter((x) => x.role.trim() || x.company.trim()),
        p_education: educationEntries,
        p_achievements: achievementsText
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
        p_certifications_earned: validatedCerts
          .filter((c) => c.title.trim() && c.url.trim())
          .map(serializeEarnedCert),
        p_preferred_roles: splitCsv(rolesText),
      });
      setSaveMsg({ ok: true, text: 'CV profile saved. Semesters with CGPA are fixed and skill scores updated.' });
    } catch (err) {
      setSaveMsg({ ok: false, text: errorMessage(err) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
        {saveMsg ? <Banner tone={saveMsg.ok ? 'ok' : 'err'}>{saveMsg.text}</Banner> : null}

        {courses.length > 0 ? (
          <Card title="Verified XeIO Lab Courses">
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {courses.map((c) => (
                <Chip key={c.code} tone="good">
                  {c.code} · {c.title}
                </Chip>
              ))}
            </div>
          </Card>
        ) : null}

        <form onSubmit={(e) => void handleSave(e)} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <Card
            title="Onboarded Contact (Auto-filled)"
            actions={
              onboardedPhone ? (
                <button
                  type="button"
                  className="btn field-sm"
                  onClick={() => setPhone(onboardedPhone)}
                >
                  Use onboarded WhatsApp
                </button>
              ) : null
            }
          >
            <div style={twoColGrid}>
              <div>
                <label className="field-label">Onboarded Email (auto-filled)</label>
                <input
                  className="field"
                  style={fullField}
                  value={onboardedEmail}
                  readOnly
                  disabled
                />
              </div>
              <div>
                <label className="field-label">Onboarded WhatsApp / Phone (auto-filled)</label>
                <input
                  className="field"
                  style={fullField}
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+91 98..."
                />
              </div>
            </div>
          </Card>

          <Card title="Identity & Links">
            <div style={twoColGrid}>
              <div>
                <label className="field-label">Headline</label>
                <input
                  className="field"
                  style={fullField}
                  value={headline}
                  onChange={(e) => setHeadline(e.target.value)}
                  placeholder="e.g. Final-Year CSE · Full-Stack & Cloud"
                />
              </div>
              <div>
                <label className="field-label">Preferred Roles (comma-separated)</label>
                <input
                  className="field"
                  style={fullField}
                  value={rolesText}
                  onChange={(e) => setRolesText(e.target.value)}
                  placeholder="Backend Developer, Cloud Engineer, SDE Intern"
                />
              </div>
              <div>
                <label className="field-label">Location</label>
                <input
                  className="field"
                  style={fullField}
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  placeholder="Pune, India"
                />
              </div>
              <div>
                <label className="field-label">LinkedIn URL</label>
                <input
                  className="field"
                  style={fullField}
                  value={linkedinUrl}
                  onChange={(e) => setLinkedinUrl(e.target.value)}
                  placeholder="https://linkedin.com/in/..."
                />
              </div>
              <div>
                <label className="field-label">GitHub URL</label>
                <input
                  className="field"
                  style={fullField}
                  value={githubUrl}
                  onChange={(e) => setGithubUrl(e.target.value)}
                  placeholder="https://github.com/..."
                />
              </div>
              <div>
                <label className="field-label">Portfolio URL</label>
                <input
                  className="field"
                  style={fullField}
                  value={portfolioUrl}
                  onChange={(e) => setPortfolioUrl(e.target.value)}
                  placeholder="https://..."
                />
              </div>
            </div>
            <div style={{ marginTop: 12 }}>
              <label className="field-label">Professional Summary</label>
              <textarea
                className="field"
                style={fullField}
                rows={3}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                placeholder="2–3 crisp lines about your engineering focus, labs, and projects."
              />
            </div>
          </Card>

          <Card title="Education & Skills">
            <div style={twoColGrid}>
              <div>
                <label className="field-label">Degree</label>
                <input
                  className="field"
                  style={fullField}
                  value={degree}
                  onChange={(e) => setDegree(e.target.value)}
                  placeholder="B.Tech"
                />
              </div>
              <div>
                <label className="field-label">Branch / Specialization</label>
                <input
                  className="field"
                  style={fullField}
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                  placeholder="Computer Science & Engineering"
                />
              </div>
              <div>
                <label className="field-label">Graduation Year</label>
                <input
                  className="field"
                  style={fullField}
                  type="number"
                  value={graduationYear}
                  onChange={(e) => setGraduationYear(e.target.value)}
                  placeholder="2027"
                />
              </div>
              <div>
                <label className="field-label">CGPA / Percentage</label>
                <input
                  className="field"
                  style={fullField}
                  value={cgpa}
                  onChange={(e) => setCgpa(e.target.value)}
                  placeholder="8.8 / 10"
                />
              </div>
            </div>
            <div style={{ marginTop: 12 }}>
              <label className="field-label">Technical Skills (comma-separated)</label>
              <input
                className="field"
                style={fullField}
                value={skillsText}
                onChange={(e) => setSkillsText(e.target.value)}
                placeholder="Python, Java, C++, React, TypeScript, SQL, PostgreSQL, Docker, AWS, Git"
              />
            </div>

            <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--border-soft)', display: 'flex', flexDirection: 'column', gap: 14 }}>
              <strong style={{ fontSize: 13 }}>10th (SSC) Details</strong>
              <div style={twoColGrid}>
                <input
                  className="field"
                  style={fullField}
                  placeholder="10th School name"
                  value={edu10.institution}
                  onChange={(e) => setEdu10((p) => ({ ...p, institution: e.target.value }))}
                />
                <input
                  className="field"
                  style={fullField}
                  placeholder="Board / Group (e.g. CBSE, SSC)"
                  value={edu10.board_group}
                  onChange={(e) => setEdu10((p) => ({ ...p, board_group: e.target.value }))}
                />
                <input
                  className="field"
                  style={fullField}
                  placeholder="Specialization (e.g. General / Science)"
                  value={edu10.specialization}
                  onChange={(e) => setEdu10((p) => ({ ...p, specialization: e.target.value }))}
                />
                <div style={{ display: 'flex', gap: 8, minWidth: 0 }}>
                  <input
                    className="field"
                    style={{ flex: 1, minWidth: 0, boxSizing: 'border-box' }}
                    placeholder="Marks obtained"
                    value={edu10.marks_obtained}
                    onChange={(e) => setEdu10((p) => ({ ...p, marks_obtained: e.target.value }))}
                  />
                  <input
                    className="field"
                    style={{ flex: 1, minWidth: 0, boxSizing: 'border-box' }}
                    placeholder="Out of (e.g. 500)"
                    value={edu10.total_marks}
                    onChange={(e) => setEdu10((p) => ({ ...p, total_marks: e.target.value }))}
                  />
                  <input
                    className="field"
                    style={{ width: 88, minWidth: 0, boxSizing: 'border-box' }}
                    placeholder="Year"
                    value={edu10.completed_year}
                    onChange={(e) => setEdu10((p) => ({ ...p, completed_year: e.target.value }))}
                  />
                </div>
              </div>

              <strong style={{ fontSize: 13 }}>12th (HSC) Details</strong>
              <div style={twoColGrid}>
                <input
                  className="field"
                  style={fullField}
                  placeholder="12th School / Junior College"
                  value={edu12.institution}
                  onChange={(e) => setEdu12((p) => ({ ...p, institution: e.target.value }))}
                />
                <input
                  className="field"
                  style={fullField}
                  placeholder="Board / Group (e.g. State Board, Science)"
                  value={edu12.board_group}
                  onChange={(e) => setEdu12((p) => ({ ...p, board_group: e.target.value }))}
                />
                <input
                  className="field"
                  style={fullField}
                  placeholder="Specialization (e.g. PCM, Computer Science)"
                  value={edu12.specialization}
                  onChange={(e) => setEdu12((p) => ({ ...p, specialization: e.target.value }))}
                />
                <div style={{ display: 'flex', gap: 8, minWidth: 0 }}>
                  <input
                    className="field"
                    style={{ flex: 1, minWidth: 0, boxSizing: 'border-box' }}
                    placeholder="Marks obtained"
                    value={edu12.marks_obtained}
                    onChange={(e) => setEdu12((p) => ({ ...p, marks_obtained: e.target.value }))}
                  />
                  <input
                    className="field"
                    style={{ flex: 1, minWidth: 0, boxSizing: 'border-box' }}
                    placeholder="Out of (e.g. 600)"
                    value={edu12.total_marks}
                    onChange={(e) => setEdu12((p) => ({ ...p, total_marks: e.target.value }))}
                  />
                  <input
                    className="field"
                    style={{ width: 88, minWidth: 0, boxSizing: 'border-box' }}
                    placeholder="Year"
                    value={edu12.completed_year}
                    onChange={(e) => setEdu12((p) => ({ ...p, completed_year: e.target.value }))}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  id="include-diploma"
                  type="checkbox"
                  checked={hasDiploma}
                  onChange={(e) => setHasDiploma(e.target.checked)}
                />
                <label htmlFor="include-diploma" style={{ fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
                  Include Diploma (Optional)
                </label>
              </div>
              {hasDiploma ? (
                <div style={twoColGrid}>
                  <input
                    className="field"
                    style={fullField}
                    placeholder="Diploma Institute / Polytechnic"
                    value={eduDiploma.institution}
                    onChange={(e) => setEduDiploma((p) => ({ ...p, institution: e.target.value }))}
                  />
                  <input
                    className="field"
                    style={fullField}
                    placeholder="Board / Group (e.g. MSBTE)"
                    value={eduDiploma.board_group}
                    onChange={(e) => setEduDiploma((p) => ({ ...p, board_group: e.target.value }))}
                  />
                  <input
                    className="field"
                    style={fullField}
                    placeholder="Specialization (e.g. Computer Engineering)"
                    value={eduDiploma.specialization}
                    onChange={(e) => setEduDiploma((p) => ({ ...p, specialization: e.target.value }))}
                  />
                  <div style={{ display: 'flex', gap: 8, minWidth: 0 }}>
                    <input
                      className="field"
                      style={{ flex: 1, minWidth: 0, boxSizing: 'border-box' }}
                      placeholder="Marks obtained"
                      value={eduDiploma.marks_obtained}
                      onChange={(e) => setEduDiploma((p) => ({ ...p, marks_obtained: e.target.value }))}
                    />
                    <input
                      className="field"
                      style={{ flex: 1, minWidth: 0, boxSizing: 'border-box' }}
                      placeholder="Out of"
                      value={eduDiploma.total_marks}
                      onChange={(e) => setEduDiploma((p) => ({ ...p, total_marks: e.target.value }))}
                    />
                    <input
                      className="field"
                      style={{ width: 88, minWidth: 0, boxSizing: 'border-box' }}
                      placeholder="Year"
                      value={eduDiploma.completed_year}
                      onChange={(e) => setEduDiploma((p) => ({ ...p, completed_year: e.target.value }))}
                    />
                  </div>
                </div>
              ) : null}

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
                <strong style={{ fontSize: 13 }}>Year-wise / Semester-wise CGPA (Sem 1–8)</strong>
                <span className="mono" style={{ fontSize: 12, color: 'var(--muted)' }}>
                  {fixedSemsCount}/8 sems fixed{computedSemAvg ? ` · Avg ${computedSemAvg}` : ''}
                </span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 8 }}>
                {semCgpas.map((s) => (
                  <div
                    key={s.semester}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '6px 10px',
                      borderRadius: 6,
                      border: '1px solid var(--border-soft)',
                      background: s.fixed ? 'var(--surface-alt)' : 'transparent',
                    }}
                  >
                    <span className="mono" style={{ fontSize: 12, fontWeight: 600, minWidth: 52 }}>
                      Sem {s.semester}
                    </span>
                    <input
                      className="field"
                      style={{ flex: 1, height: 32 }}
                      type="number"
                      step="0.01"
                      min="0"
                      max="10"
                      disabled={s.fixed}
                      placeholder="CGPA (0–10)"
                      value={s.cgpa}
                      onChange={(e) =>
                        setSemCgpas((prev) =>
                          prev.map((row) =>
                            row.semester === s.semester ? { ...row, cgpa: e.target.value } : row,
                          ),
                        )
                      }
                    />
                    {s.fixed ? (
                      <>
                        <Chip tone="good">Fixed</Chip>
                        <button
                          type="button"
                          className="btn field-sm"
                          onClick={() => unlockSem(s.semester)}
                        >
                          Edit
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn field-sm"
                        disabled={!s.cgpa.trim()}
                        onClick={() => fixSem(s.semester)}
                      >
                        Fix Sem
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </Card>

          <Card
            title="Projects"
            actions={
              <button
                type="button"
                className="btn field-sm"
                onClick={() =>
                  setProjects((prev) => [
                    ...prev,
                    { title: '', tech_stack: [], description: '', link: '' },
                  ])
                }
              >
                + Add project
              </button>
            }
          >
            {projects.length === 0 ? (
              <div style={{ fontSize: 13, color: 'var(--muted)' }}>No projects added yet.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {projects.map((proj, idx) => (
                  <div
                    key={idx}
                    style={{
                      padding: 12,
                      border: '1px solid var(--border-soft)',
                      borderRadius: 6,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div className="grid-2" style={{ gap: 8 }}>
                      <input
                        className="field"
                        placeholder="Project title"
                        value={proj.title}
                        onChange={(e) =>
                          setProjects((prev) =>
                            prev.map((p, i) => (i === idx ? { ...p, title: e.target.value } : p)),
                          )
                        }
                      />
                      <input
                        className="field"
                        placeholder="Tech stack (comma-separated)"
                        value={proj.tech_stack.join(', ')}
                        onChange={(e) =>
                          setProjects((prev) =>
                            prev.map((p, i) =>
                              i === idx ? { ...p, tech_stack: splitCsv(e.target.value) } : p,
                            ),
                          )
                        }
                      />
                    </div>
                    <textarea
                      className="field"
                      rows={2}
                      placeholder="What you built and measurable impact..."
                      value={proj.description}
                      onChange={(e) =>
                        setProjects((prev) =>
                          prev.map((p, i) => (i === idx ? { ...p, description: e.target.value } : p)),
                        )
                      }
                    />
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <input
                        className="field"
                        style={{ flex: 1 }}
                        placeholder="Repo / Demo URL (optional)"
                        value={proj.link ?? ''}
                        onChange={(e) =>
                          setProjects((prev) =>
                            prev.map((p, i) => (i === idx ? { ...p, link: e.target.value } : p)),
                          )
                        }
                      />
                      <button
                        type="button"
                        className="btn field-sm"
                        onClick={() => setProjects((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card
            title="Internships & Experience"
            actions={
              <button
                type="button"
                className="btn field-sm"
                onClick={() =>
                  setExperience((prev) => [
                    ...prev,
                    { role: '', company: '', duration: '', highlights: '' },
                  ])
                }
              >
                + Add experience
              </button>
            }
          >
            {experience.length === 0 ? (
              <div style={{ fontSize: 13, color: 'var(--muted)' }}>No internships or experience added yet.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {experience.map((exp, idx) => (
                  <div
                    key={idx}
                    style={{
                      padding: 12,
                      border: '1px solid var(--border-soft)',
                      borderRadius: 6,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div className="grid-2" style={{ gap: 8 }}>
                      <input
                        className="field"
                        placeholder="Role (e.g. Software Intern)"
                        value={exp.role}
                        onChange={(e) =>
                          setExperience((prev) =>
                            prev.map((x, i) => (i === idx ? { ...x, role: e.target.value } : x)),
                          )
                        }
                      />
                      <input
                        className="field"
                        placeholder="Company"
                        value={exp.company}
                        onChange={(e) =>
                          setExperience((prev) =>
                            prev.map((x, i) => (i === idx ? { ...x, company: e.target.value } : x)),
                          )
                        }
                      />
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input
                        className="field"
                        style={{ flex: 1 }}
                        placeholder="Duration (e.g. May 2026 – Jul 2026)"
                        value={exp.duration}
                        onChange={(e) =>
                          setExperience((prev) =>
                            prev.map((x, i) => (i === idx ? { ...x, duration: e.target.value } : x)),
                          )
                        }
                      />
                      <button
                        type="button"
                        className="btn field-sm"
                        onClick={() => setExperience((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        Remove
                      </button>
                    </div>
                    <textarea
                      className="field"
                      rows={2}
                      placeholder="Key deliverables and technologies used..."
                      value={exp.highlights}
                      onChange={(e) =>
                        setExperience((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, highlights: e.target.value } : x)),
                        )
                      }
                    />
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card
            title="Earned Certifications (Verifiable Link Mandatory)"
            actions={
              <button
                type="button"
                className="btn field-sm"
                onClick={() =>
                  setEarnedCerts((prev) => [...prev, { title: '', issuer: '', url: '' }])
                }
              >
                + Add certification
              </button>
            }
          >
            {earnedCerts.length === 0 ? (
              <div style={{ fontSize: 13, color: 'var(--muted)' }}>
                No certifications added yet. Click + Add certification to include a verified credential.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {earnedCerts.map((cert, idx) => (
                  <div
                    key={idx}
                    style={{
                      padding: 10,
                      border: '1px solid var(--border-soft)',
                      borderRadius: 6,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <span className="mono" style={{ fontSize: 12, color: 'var(--muted)' }}>
                        Certificate #{idx + 1}
                        {cert.issued_date ? ` · Issued ${cert.issued_date}` : ''}
                      </span>
                      {cert.verified ? (
                        <Chip tone="good">Verified</Chip>
                      ) : cert.verified_at ? (
                        <Chip tone="warn">Unverified URL</Chip>
                      ) : null}
                    </div>
                    <div className="grid-2" style={{ gap: 8 }}>
                      <input
                        className="field"
                        required
                        placeholder="Certification title (auto-fetched or enter)"
                        value={cert.title}
                        onChange={(e) =>
                          setEarnedCerts((prev) =>
                            prev.map((c, i) => (i === idx ? { ...c, title: e.target.value } : c)),
                          )
                        }
                      />
                      <div style={{ display: 'flex', gap: 8 }}>
                        <input
                          className="field"
                          style={{ flex: 1 }}
                          placeholder="Issuer (auto-fetched or enter)"
                          value={cert.issuer}
                          onChange={(e) =>
                            setEarnedCerts((prev) =>
                              prev.map((c, i) => (i === idx ? { ...c, issuer: e.target.value } : c)),
                            )
                          }
                        />
                        <input
                          className="field"
                          style={{ width: 170 }}
                          placeholder="Issued (YYYY-MM-DD)"
                          value={cert.issued_date ?? ''}
                          onChange={(e) =>
                            setEarnedCerts((prev) =>
                              prev.map((c, i) => (i === idx ? { ...c, issued_date: e.target.value } : c)),
                            )
                          }
                        />
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                      <input
                        className="field"
                        style={{ flex: 1, minWidth: 220 }}
                        type="url"
                        required
                        placeholder="Mandatory verifiable certificate URL (https://...)"
                        value={cert.url}
                        onChange={(e) =>
                          setEarnedCerts((prev) =>
                            prev.map((c, i) =>
                              i === idx ? { ...c, url: e.target.value, verified: false } : c,
                            ),
                          )
                        }
                        onBlur={() => void validateAndFetchCert(idx)}
                      />
                      <button
                        type="button"
                        className="btn field-sm"
                        disabled={validatingCertIdx === idx || !/^https?:\/\/\S+/i.test(cert.url.trim())}
                        onClick={() => void validateAndFetchCert(idx)}
                      >
                        {validatingCertIdx === idx ? 'Validating…' : 'Validate & Fetch'}
                      </button>
                      <button
                        type="button"
                        className="btn field-sm"
                        onClick={() => setEarnedCerts((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card
            title="Languages Known"
            actions={
              <button
                type="button"
                className="btn field-sm"
                onClick={() =>
                  setLanguages((prev) => [
                    ...prev,
                    { language: 'English', customLanguage: '', read: true, write: true, speak: true },
                  ])
                }
              >
                + Add language
              </button>
            }
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {languages.map((row, idx) => (
                <div
                  key={idx}
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: 10,
                    padding: '8px 10px',
                    borderRadius: 6,
                    border: '1px solid var(--border-soft)',
                  }}
                >
                  <select
                    className="field"
                    style={{ minWidth: 140 }}
                    value={row.language}
                    onChange={(e) =>
                      setLanguages((prev) =>
                        prev.map((l, i) => (i === idx ? { ...l, language: e.target.value } : l)),
                      )
                    }
                  >
                    {LANGUAGE_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                  {row.language === 'Other' ? (
                    <input
                      className="field"
                      style={{ minWidth: 130 }}
                      placeholder="Language name"
                      value={row.customLanguage}
                      onChange={(e) =>
                        setLanguages((prev) =>
                          prev.map((l, i) => (i === idx ? { ...l, customLanguage: e.target.value } : l)),
                        )
                      }
                    />
                  ) : null}
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 13 }}>
                    <input
                      type="checkbox"
                      checked={row.read}
                      onChange={(e) =>
                        setLanguages((prev) =>
                          prev.map((l, i) => (i === idx ? { ...l, read: e.target.checked } : l)),
                        )
                      }
                    />
                    Read
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 13 }}>
                    <input
                      type="checkbox"
                      checked={row.write}
                      onChange={(e) =>
                        setLanguages((prev) =>
                          prev.map((l, i) => (i === idx ? { ...l, write: e.target.checked } : l)),
                        )
                      }
                    />
                    Write
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 13 }}>
                    <input
                      type="checkbox"
                      checked={row.speak}
                      onChange={(e) =>
                        setLanguages((prev) =>
                          prev.map((l, i) => (i === idx ? { ...l, speak: e.target.checked } : l)),
                        )
                      }
                    />
                    Speak
                  </label>
                  <button
                    type="button"
                    className="btn field-sm"
                    style={{ marginLeft: 'auto' }}
                    onClick={() => setLanguages((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          </Card>

          <Card title="Achievements & Hackathons">
            <div>
              <label className="field-label">Achievements / Hackathons (one per line)</label>
              <textarea
                className="field"
                style={{ width: '100%' }}
                rows={3}
                value={achievementsText}
                onChange={(e) => setAchievementsText(e.target.value)}
                placeholder="Smart India Hackathon Finalist 2026"
              />
            </div>
          </Card>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving…' : 'Save CV Profile'}
            </button>
          </div>
        </form>
    </>
  );
}
