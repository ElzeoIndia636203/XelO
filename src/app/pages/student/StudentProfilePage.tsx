import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Banner, Card, Chip, ErrorNote, Loading, PageHead } from '../../../components/ui';
import { errorMessage } from '../../../lib/errors';
import { useLoad } from '../../../lib/hooks';
import { normalizeSkillList } from '../../../lib/logic/placement';
import { useSession } from '../../../lib/session';
import { rpc, supabase } from '../../../lib/supabase';
import type { CvExperienceEntry, CvProjectEntry, StudentCvProfile } from '../../../lib/types';
import { StudentShell } from './StudentShell';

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
          />
        ) : null}
      </div>
    </StudentShell>
  );
}

function StudentProfileForm({
  initial,
  courses,
}: {
  initial: StudentCvProfile | null;
  courses: Array<{ code: string; title: string; allowed_langs: string[] }>;
}) {
  const [headline, setHeadline] = useState(initial?.headline ?? '');
  const [summary, setSummary] = useState(initial?.summary ?? '');
  const [phone, setPhone] = useState(initial?.phone ?? '');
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
  const [certsText, setCertsText] = useState((initial?.certifications_earned ?? []).join('\n'));
  const [projects, setProjects] = useState<CvProjectEntry[]>(
    Array.isArray(initial?.projects) ? initial.projects : [],
  );
  const [experience, setExperience] = useState<CvExperienceEntry[]>(
    Array.isArray(initial?.experience) ? initial.experience : [],
  );
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSaveMsg(null);
    try {
      const normalizedSkills = normalizeSkillList(splitCsv(skillsText));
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
        p_cgpa: cgpa.trim(),
        p_skills: normalizedSkills,
        p_projects: projects.filter((p) => p.title.trim()),
        p_experience: experience.filter((x) => x.role.trim() || x.company.trim()),
        p_education: [],
        p_achievements: achievementsText
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
        p_certifications_earned: certsText
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
        p_preferred_roles: splitCsv(rolesText),
      });
      setSaveMsg({ ok: true, text: 'CV profile saved. Your skill meter and tailored CVs are updated.' });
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
          <Card title="Identity & Contact">
            <div className="grid-2" style={{ gap: 12 }}>
              <div>
                <label className="field-label">Headline</label>
                <input
                  className="field"
                  value={headline}
                  onChange={(e) => setHeadline(e.target.value)}
                  placeholder="e.g. Final-Year CSE · Full-Stack & Cloud"
                />
              </div>
              <div>
                <label className="field-label">Preferred Roles (comma-separated)</label>
                <input
                  className="field"
                  value={rolesText}
                  onChange={(e) => setRolesText(e.target.value)}
                  placeholder="Backend Developer, Cloud Engineer, SDE Intern"
                />
              </div>
              <div>
                <label className="field-label">Phone</label>
                <input
                  className="field"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+91 98..."
                />
              </div>
              <div>
                <label className="field-label">Location</label>
                <input
                  className="field"
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  placeholder="Pune, India"
                />
              </div>
              <div>
                <label className="field-label">LinkedIn URL</label>
                <input
                  className="field"
                  value={linkedinUrl}
                  onChange={(e) => setLinkedinUrl(e.target.value)}
                  placeholder="https://linkedin.com/in/..."
                />
              </div>
              <div>
                <label className="field-label">GitHub URL</label>
                <input
                  className="field"
                  value={githubUrl}
                  onChange={(e) => setGithubUrl(e.target.value)}
                  placeholder="https://github.com/..."
                />
              </div>
              <div>
                <label className="field-label">Portfolio URL</label>
                <input
                  className="field"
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
                rows={3}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                placeholder="2–3 crisp lines about your engineering focus, labs, and projects."
              />
            </div>
          </Card>

          <Card title="Education & Skills">
            <div className="grid-2" style={{ gap: 12 }}>
              <div>
                <label className="field-label">Degree</label>
                <input
                  className="field"
                  value={degree}
                  onChange={(e) => setDegree(e.target.value)}
                  placeholder="B.Tech"
                />
              </div>
              <div>
                <label className="field-label">Branch / Specialization</label>
                <input
                  className="field"
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                  placeholder="Computer Science & Engineering"
                />
              </div>
              <div>
                <label className="field-label">Graduation Year</label>
                <input
                  className="field"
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
                value={skillsText}
                onChange={(e) => setSkillsText(e.target.value)}
                placeholder="Python, Java, C++, React, TypeScript, SQL, PostgreSQL, Docker, AWS, Git"
              />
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

          <Card title="Certifications & Achievements">
            <div className="grid-2" style={{ gap: 12 }}>
              <div>
                <label className="field-label">Earned Certifications (one per line)</label>
                <textarea
                  className="field"
                  rows={3}
                  value={certsText}
                  onChange={(e) => setCertsText(e.target.value)}
                  placeholder="AWS Certified Cloud Practitioner&#10;Oracle Java Associate"
                />
              </div>
              <div>
                <label className="field-label">Achievements / Hackathons (one per line)</label>
                <textarea
                  className="field"
                  rows={3}
                  value={achievementsText}
                  onChange={(e) => setAchievementsText(e.target.value)}
                  placeholder="Smart India Hackathon Finalist 2026"
                />
              </div>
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
