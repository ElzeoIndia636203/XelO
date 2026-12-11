import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Banner, Card, Chip, ErrorNote, Loading, PageHead } from '../../components/ui';
import { errorMessage } from '../../lib/errors';
import { useLoad } from '../../lib/hooks';
import { useSession } from '../../lib/session';
import { fetchAll, supabase } from '../../lib/supabase';
import type {
  Course,
  Department,
  StaffLanguageEntry,
  StaffProfile,
  StaffPublicationEntry,
  StaffQualificationEntry,
} from '../../lib/types';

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

const DESIGNATION_OPTIONS = [
  'Professor & Head of Department',
  'Professor',
  'Associate Professor',
  'Assistant Professor',
  'Senior Lecturer',
  'Adjunct Faculty',
  'Lab Instructor',
] as const;

const twoColGrid = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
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

function localProfileKey(userId: string): string {
  return `xeio.staff_profile.${userId}`;
}

function readLocalStaffProfile(userId: string): StaffProfile | null {
  try {
    const raw = window.localStorage.getItem(localProfileKey(userId));
    return raw ? (JSON.parse(raw) as StaffProfile) : null;
  } catch {
    return null;
  }
}

export function StaffProfilePanel({
  portalLabel,
  courseBaseRoute = '/faculty/c',
}: {
  portalLabel: string;
  courseBaseRoute?: string;
}) {
  const { profile, institution } = useSession();

  const { data, loading, error, reload } = useLoad(async () => {
    const uid = profile?.id ?? '';
    const [{ data: sp, error: spErr }, courses, departments] = await Promise.all([
      supabase
        .from('staff_profiles')
        .select('*')
        .eq('user_id', uid)
        .maybeSingle(),
      fetchAll<Course>((from, to) =>
        supabase
          .from('courses')
          .select('*')
          .eq('faculty_id', uid)
          .order('created_at', { ascending: false })
          .range(from, to),
      ).catch(() => [] as Course[]),
      fetchAll<Department>((from, to) =>
        supabase.from('departments').select('*').order('name').range(from, to),
      ).catch(() => [] as Department[]),
    ]);
    const tableMissing =
      Boolean(spErr) &&
      (spErr?.code === 'PGRST205' ||
        spErr?.code === '42P01' ||
        /schema cache|does not exist|not found/i.test(spErr?.message ?? ''));
    if (spErr && !tableMissing) throw spErr;
    const dept =
      departments.find(
        (d) => d.id === (profile?.hod_department_id ?? profile?.department_id),
      ) ?? null;
    return {
      staffProfile: ((sp as StaffProfile | null) ?? (uid ? readLocalStaffProfile(uid) : null)),
      tableMissing,
      courses,
      dept,
    };
  }, [profile?.id, profile?.department_id, profile?.hod_department_id]);

  if (loading && !data) return <Loading label="Loading academic profile…" />;
  if (error) return <ErrorNote message={error} />;

  return (
    <StaffProfileEditor
      key={`${profile?.id ?? 'anon'}-${data?.staffProfile?.updated_at ?? 'new'}`}
      portalLabel={portalLabel}
      institutionName={institution?.name ?? 'University'}
      deptName={data?.dept?.name ?? 'Department'}
      courses={data?.courses ?? []}
      courseBaseRoute={courseBaseRoute}
      initial={data?.staffProfile ?? null}
      tableMissing={data?.tableMissing ?? false}
      onSaved={reload}
    />
  );
}

function StaffProfileEditor({
  portalLabel,
  institutionName,
  deptName,
  courses,
  courseBaseRoute,
  initial,
  tableMissing,
  onSaved,
}: {
  portalLabel: string;
  institutionName: string;
  deptName: string;
  courses: Course[];
  courseBaseRoute: string;
  initial: StaffProfile | null;
  tableMissing: boolean;
  onSaved: () => void;
}) {
  const { profile } = useSession();
  const isHod = profile?.role === 'hod';

  const [previewMode, setPreviewMode] = useState(false);
  const [designation, setDesignation] = useState(
    initial?.designation || (isHod ? 'Professor & Head of Department' : 'Assistant Professor'),
  );
  const [employeeCode, setEmployeeCode] = useState(initial?.employee_code ?? '');
  const [headline, setHeadline] = useState(initial?.headline ?? '');
  const [bio, setBio] = useState(initial?.bio ?? '');
  const [phone, setPhone] = useState(initial?.phone ?? '');
  const [whatsappNo, setWhatsappNo] = useState(initial?.whatsapp_no ?? '');
  const [officeRoom, setOfficeRoom] = useState(initial?.office_room ?? '');
  const [officeHours, setOfficeHours] = useState(initial?.office_hours ?? '');
  const [highestQualification, setHighestQualification] = useState(initial?.highest_qualification ?? '');
  const [experienceYears, setExperienceYears] = useState(
    initial?.experience_years !== null && initial?.experience_years !== undefined
      ? String(initial.experience_years)
      : '',
  );
  const [specializationsText, setSpecializationsText] = useState((initial?.specializations ?? []).join(', '));
  const [researchText, setResearchText] = useState((initial?.research_interests ?? []).join(', '));
  const [awardsText, setAwardsText] = useState((initial?.awards ?? []).join(', '));

  const [linkedinUrl, setLinkedinUrl] = useState(initial?.linkedin_url ?? '');
  const [scholarUrl, setScholarUrl] = useState(initial?.google_scholar_url ?? '');
  const [orcidUrl, setOrcidUrl] = useState(initial?.orcid_url ?? '');
  const [githubUrl, setGithubUrl] = useState(initial?.github_url ?? '');
  const [websiteUrl, setWebsiteUrl] = useState(initial?.website_url ?? '');

  const [qualifications, setQualifications] = useState<StaffQualificationEntry[]>(
    initial?.qualifications?.length
      ? initial.qualifications
      : [{ degree: 'Ph.D.', specialization: '', institution: '', year: '' }],
  );
  const [publications, setPublications] = useState<StaffPublicationEntry[]>(
    initial?.publications ?? [],
  );
  const [languages, setLanguages] = useState<StaffLanguageEntry[]>(
    initial?.languages?.length
      ? initial.languages
      : [{ language: 'English', read: true, write: true, speak: true }],
  );

  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);

  const specializations = splitCsv(specializationsText);
  const researchInterests = splitCsv(researchText);
  const awards = splitCsv(awardsText);

  const filledScore = [
    designation.trim(),
    highestQualification.trim(),
    headline.trim(),
    bio.trim(),
    phone.trim(),
    officeRoom.trim(),
    specializations.length > 0 ? '1' : '',
    qualifications.some((q) => q.institution.trim()) ? '1' : '',
    languages.some((l) => l.language.trim()) ? '1' : '',
  ].filter(Boolean).length;
  const completeness = Math.round((filledScore / 9) * 100);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!profile?.id || !profile.institution_id) return;
    setSaving(true);
    setMsg(null);
    try {
      const payload = {
        user_id: profile.id,
        institution_id: profile.institution_id,
        designation: designation.trim(),
        employee_code: employeeCode.trim(),
        headline: headline.trim(),
        bio: bio.trim(),
        phone: phone.trim(),
        whatsapp_no: whatsappNo.trim(),
        office_room: officeRoom.trim(),
        office_hours: officeHours.trim(),
        highest_qualification: highestQualification.trim(),
        experience_years: experienceYears.trim() ? Number(experienceYears) : null,
        specializations,
        research_interests: researchInterests,
        qualifications: qualifications.filter((q) => q.degree.trim() || q.institution.trim()),
        publications: publications.filter((p) => p.title.trim() || p.venue.trim()),
        awards,
        languages: languages.filter((l) => l.language.trim()),
        linkedin_url: linkedinUrl.trim(),
        google_scholar_url: scholarUrl.trim(),
        orcid_url: orcidUrl.trim(),
        github_url: githubUrl.trim(),
        website_url: websiteUrl.trim(),
        updated_at: new Date().toISOString(),
      };
      const { error: upErr } = await supabase
        .from('staff_profiles')
        .upsert(payload, { onConflict: 'user_id' });
      if (upErr) {
        const isMissing =
          upErr.code === 'PGRST205' ||
          upErr.code === '42P01' ||
          /schema cache|does not exist|not found/i.test(upErr.message);
        if (isMissing) {
          window.localStorage.setItem(localProfileKey(profile.id), JSON.stringify(payload));
          setMsg({
            text: 'Saved locally in this browser (apply Supabase migration 0138_staff_profiles.sql to sync across devices).',
            ok: true,
          });
          onSaved();
          return;
        }
        throw upErr;
      }
      window.localStorage.setItem(localProfileKey(profile.id), JSON.stringify(payload));
      setMsg({ text: 'Academic profile saved.', ok: true });
      onSaved();
    } catch (err) {
      setMsg({ text: errorMessage(err), ok: false });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <PageHead
        kicker={`${portalLabel} · ACADEMIC PROFILE`}
        title={profile?.full_name || 'Faculty Profile'}
        lead={`${designation} · ${deptName} · ${institutionName}`}
        actions={
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button
              type="button"
              className={`btn ${previewMode ? 'btn-primary' : ''}`}
              onClick={() => setPreviewMode((p) => !p)}
            >
              {previewMode ? 'Back to Edit' : 'Preview Academic CV'}
            </button>
            {previewMode && (
              <button
                type="button"
                className="btn btn-teal no-print"
                onClick={() => window.print()}
              >
                Print / Save PDF
              </button>
            )}
          </div>
        }
      />

      {tableMissing && !msg && (
        <Banner tone="info">
          Database migration <code>0138_staff_profiles.sql</code> is not applied on Supabase yet — edits are safely saved locally in your browser until synced.
        </Banner>
      )}
      {msg && <Banner tone={msg.ok ? 'ok' : 'err'}>{msg.text}</Banner>}

      {/* Account Identity & Completeness Summary */}
      <Card
        title="Institutional Identity"
        actions={<Chip tone={completeness >= 75 ? 'good' : 'warn'}>{completeness}% complete</Chip>}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <strong style={{ fontSize: 16 }}>{profile?.full_name}</strong>
              <Chip tone="good">{profile?.role?.toUpperCase()}</Chip>
              {employeeCode && <Chip tone="neutral">ID: {employeeCode}</Chip>}
            </div>
            <div className="mono" style={{ fontSize: 12, color: 'var(--muted)' }}>
              Onboarded Email: {profile?.email} · Dept: {deptName}
            </div>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>
              Courses Handled: <strong>{courses.length}</strong>
              {courses.length > 0 && ` (${courses.slice(0, 4).map((c) => c.code).join(', ')}${courses.length > 4 ? '…' : ''})`}
            </div>
          </div>
          <div style={{ minWidth: 200, flex: '0 1 240px' }}>
            <div className="mono" style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 4 }}>
              Profile completeness: {completeness}%
            </div>
            <div className="st-progress-track">
              <div className="st-progress-fill" style={{ width: `${completeness}%` }} />
            </div>
          </div>
        </div>
      </Card>

      {previewMode ? (
        <Card title="Printable Academic Profile & Faculty Bio-Data (NBA / NAAC)">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16, lineHeight: 1.5 }}>
            <div style={{ borderBottom: '1px solid var(--border)', paddingBottom: 12 }}>
              <h2 style={{ margin: 0, fontSize: 22 }}>{profile?.full_name}</h2>
              <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--teal)', marginTop: 2 }}>
                {designation} · {deptName} · {institutionName}
              </div>
              {headline && <div style={{ fontSize: 13, marginTop: 4 }}>{headline}</div>}
              <div className="mono" style={{ fontSize: 12, color: 'var(--muted)', marginTop: 6 }}>
                Email: {profile?.email}
                {phone ? ` · Phone: ${phone}` : ''}
                {officeRoom ? ` · Cabin: ${officeRoom}` : ''}
                {officeHours ? ` · Office Hours: ${officeHours}` : ''}
              </div>
              {(linkedinUrl || scholarUrl || orcidUrl || githubUrl || websiteUrl) && (
                <div className="mono" style={{ fontSize: 11, marginTop: 4, display: 'flex', flexWrap: 'wrap', gap: 12 }}>
                  {linkedinUrl && <span>LinkedIn: {linkedinUrl}</span>}
                  {scholarUrl && <span>Scholar: {scholarUrl}</span>}
                  {orcidUrl && <span>ORCID: {orcidUrl}</span>}
                  {githubUrl && <span>GitHub: {githubUrl}</span>}
                  {websiteUrl && <span>Web: {websiteUrl}</span>}
                </div>
              )}
            </div>

            {bio && (
              <div>
                <h3 style={{ margin: '0 0 4px', fontSize: 14 }}>Academic Summary</h3>
                <p style={{ margin: 0, fontSize: 13 }}>{bio}</p>
              </div>
            )}

            <div style={twoColGrid}>
              <div>
                <h3 style={{ margin: '0 0 6px', fontSize: 14 }}>Experience & Qualification</h3>
                <div style={{ fontSize: 13 }}>
                  <div><strong>Highest Qualification:</strong> {highestQualification || '—'}</div>
                  <div><strong>Experience:</strong> {experienceYears ? `${experienceYears} years` : '—'}</div>
                  <div><strong>Employee Code:</strong> {employeeCode || '—'}</div>
                </div>
              </div>
              <div>
                <h3 style={{ margin: '0 0 6px', fontSize: 14 }}>Areas of Specialization</h3>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {specializations.length === 0 ? (
                    <span style={{ fontSize: 12, color: 'var(--muted)' }}>None added</span>
                  ) : (
                    specializations.map((s) => <Chip key={s} tone="neutral">{s}</Chip>)
                  )}
                </div>
              </div>
            </div>

            {qualifications.some((q) => q.degree.trim() || q.institution.trim()) && (
              <div>
                <h3 style={{ margin: '0 0 6px', fontSize: 14 }}>Academic Qualifications</h3>
                <table>
                  <thead>
                    <tr>
                      <th>Degree</th>
                      <th>Specialization</th>
                      <th>University / Institute</th>
                      <th>Year</th>
                    </tr>
                  </thead>
                  <tbody>
                    {qualifications
                      .filter((q) => q.degree.trim() || q.institution.trim())
                      .map((q, idx) => (
                        <tr key={idx}>
                          <td><strong>{q.degree}</strong></td>
                          <td>{q.specialization || '—'}</td>
                          <td>{q.institution || '—'}</td>
                          <td className="mono">{q.year || '—'}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}

            {publications.length > 0 && (
              <div>
                <h3 style={{ margin: '0 0 6px', fontSize: 14 }}>Publications & Patents</h3>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
                  {publications.map((p, i) => (
                    <li key={i} style={{ marginBottom: 4 }}>
                      <strong>{p.title}</strong> — {p.venue} ({p.year || '—'})
                      {p.url ? ` · ${p.url}` : ''}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {courses.length > 0 && (
              <div>
                <h3 style={{ margin: '0 0 6px', fontSize: 14 }}>Assigned Lab Courses</h3>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {courses.map((c) => (
                    <Link key={c.id} className="btn field-sm" to={`${courseBaseRoute}/${c.id}/setup`}>
                      {c.code} · {c.title}
                    </Link>
                  ))}
                </div>
              </div>
            )}

            {languages.length > 0 && (
              <div>
                <h3 style={{ margin: '0 0 6px', fontSize: 14 }}>Languages Known</h3>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {languages.map((l, i) => (
                    <Chip key={i} tone="neutral">
                      {l.language}: {[l.read && 'Read', l.write && 'Write', l.speak && 'Speak'].filter(Boolean).join('/')}
                    </Chip>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Card>
      ) : (
        <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <Card title="Basic Academic & Contact Details">
            <div style={twoColGrid}>
              <div>
                <label className="field-label">Designation</label>
                <select
                  className="field"
                  style={fullField}
                  value={designation}
                  onChange={(e) => setDesignation(e.target.value)}
                >
                  {DESIGNATION_OPTIONS.map((d) => (
                    <option key={d} value={d}>{d}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="field-label">Employee / Faculty ID</label>
                <input
                  className="field mono"
                  style={fullField}
                  placeholder="e.g. FAC-CSE-042"
                  value={employeeCode}
                  onChange={(e) => setEmployeeCode(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">Highest Qualification</label>
                <input
                  className="field"
                  style={fullField}
                  placeholder="e.g. Ph.D. (Computer Science)"
                  value={highestQualification}
                  onChange={(e) => setHighestQualification(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">Experience (Years)</label>
                <input
                  type="number"
                  min={0}
                  max={60}
                  className="field"
                  style={fullField}
                  placeholder="e.g. 8"
                  value={experienceYears}
                  onChange={(e) => setExperienceYears(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">Onboarded Email (Read-only)</label>
                <input
                  className="field mono"
                  style={fullField}
                  value={profile?.email ?? ''}
                  readOnly
                />
              </div>
              <div>
                <label className="field-label">Phone Number</label>
                <input
                  className="field"
                  style={fullField}
                  placeholder="+91 98XXXXXXXX"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">WhatsApp Number</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    className="field"
                    style={{ ...fullField, flex: 1 }}
                    placeholder="+91 98XXXXXXXX"
                    value={whatsappNo}
                    onChange={(e) => setWhatsappNo(e.target.value)}
                  />
                  {phone && !whatsappNo && (
                    <button
                      type="button"
                      className="btn field-sm"
                      onClick={() => setWhatsappNo(phone)}
                    >
                      Same as Phone
                    </button>
                  )}
                </div>
              </div>
              <div>
                <label className="field-label">Office Cabin / Lab Room</label>
                <input
                  className="field"
                  style={fullField}
                  placeholder="e.g. Block A · Room 304"
                  value={officeRoom}
                  onChange={(e) => setOfficeRoom(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">Student Consultation Hours</label>
                <input
                  className="field"
                  style={fullField}
                  placeholder="e.g. Mon & Wed 3:00 PM – 4:30 PM"
                  value={officeHours}
                  onChange={(e) => setOfficeHours(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">Profile Headline</label>
                <input
                  className="field"
                  style={fullField}
                  placeholder="e.g. Systems Programming & Distributed Computing Educator"
                  value={headline}
                  onChange={(e) => setHeadline(e.target.value)}
                />
              </div>
            </div>

            <div style={{ marginTop: 12 }}>
              <label className="field-label">Academic Bio & Teaching Philosophy</label>
              <textarea
                rows={3}
                className="field"
                style={fullField}
                placeholder="Brief background, courses taught, and lab mentorship focus…"
                value={bio}
                onChange={(e) => setBio(e.target.value)}
              />
            </div>
          </Card>

          <Card title="Specializations, Research & Academic Links">
            <div style={twoColGrid}>
              <div>
                <label className="field-label">Teaching Specializations (comma-separated)</label>
                <input
                  className="field"
                  style={fullField}
                  placeholder="Data Structures, OS, C++, Compiler Design"
                  value={specializationsText}
                  onChange={(e) => setSpecializationsText(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">Research Interests (comma-separated)</label>
                <input
                  className="field"
                  style={fullField}
                  placeholder="Cloud Security, Edge AI, Distributed Systems"
                  value={researchText}
                  onChange={(e) => setResearchText(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">LinkedIn URL</label>
                <input
                  className="field"
                  style={fullField}
                  placeholder="https://linkedin.com/in/..."
                  value={linkedinUrl}
                  onChange={(e) => setLinkedinUrl(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">Google Scholar URL</label>
                <input
                  className="field"
                  style={fullField}
                  placeholder="https://scholar.google.com/citations?user=..."
                  value={scholarUrl}
                  onChange={(e) => setScholarUrl(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">ORCID ID / URL</label>
                <input
                  className="field"
                  style={fullField}
                  placeholder="https://orcid.org/0000-0000-0000-0000"
                  value={orcidUrl}
                  onChange={(e) => setOrcidUrl(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">GitHub / Lab Website</label>
                <input
                  className="field"
                  style={fullField}
                  placeholder="https://github.com/..."
                  value={githubUrl}
                  onChange={(e) => setGithubUrl(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">Personal / Faculty Webpage</label>
                <input
                  className="field"
                  style={fullField}
                  placeholder="https://..."
                  value={websiteUrl}
                  onChange={(e) => setWebsiteUrl(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label">Awards & Recognitions (comma-separated)</label>
                <input
                  className="field"
                  style={fullField}
                  placeholder="Best Paper IEEE 2024, NBA Mentor Award"
                  value={awardsText}
                  onChange={(e) => setAwardsText(e.target.value)}
                />
              </div>
            </div>
          </Card>

          <Card
            title="Academic Qualifications"
            actions={
              <button
                type="button"
                className="btn field-sm"
                onClick={() =>
                  setQualifications((q) => [
                    ...q,
                    { degree: '', specialization: '', institution: '', year: '' },
                  ])
                }
              >
                + Add Degree
              </button>
            }
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {qualifications.map((q, idx) => (
                <div
                  key={idx}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
                    gap: 8,
                    alignItems: 'center',
                    padding: 10,
                    borderRadius: 10,
                    border: '1px solid var(--border-soft)',
                    background: 'var(--surface-alt)',
                  }}
                >
                  <input
                    className="field field-sm"
                    placeholder="Degree (e.g. Ph.D.)"
                    value={q.degree}
                    onChange={(e) =>
                      setQualifications((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, degree: e.target.value } : row)),
                      )
                    }
                  />
                  <input
                    className="field field-sm"
                    placeholder="Specialization"
                    value={q.specialization}
                    onChange={(e) =>
                      setQualifications((prev) =>
                        prev.map((row, i) =>
                          i === idx ? { ...row, specialization: e.target.value } : row,
                        ),
                      )
                    }
                  />
                  <input
                    className="field field-sm"
                    placeholder="University / Institute"
                    value={q.institution}
                    onChange={(e) =>
                      setQualifications((prev) =>
                        prev.map((row, i) =>
                          i === idx ? { ...row, institution: e.target.value } : row,
                        ),
                      )
                    }
                  />
                  <input
                    className="field field-sm mono"
                    placeholder="Year"
                    value={q.year}
                    onChange={(e) =>
                      setQualifications((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, year: e.target.value } : row)),
                      )
                    }
                  />
                  <button
                    type="button"
                    className="btn btn-ghost field-sm"
                    style={{ color: 'var(--bad)' }}
                    onClick={() =>
                      setQualifications((prev) => prev.filter((_, i) => i !== idx))
                    }
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          </Card>

          <Card
            title="Publications, Patents & Invited Talks"
            actions={
              <button
                type="button"
                className="btn field-sm"
                onClick={() =>
                  setPublications((p) => [...p, { title: '', venue: '', year: '', url: '' }])
                }
              >
                + Add Publication
              </button>
            }
          >
            {publications.length === 0 ? (
              <div style={{ fontSize: 13, color: 'var(--muted)' }}>
                No publications added yet. Click "+ Add Publication" to record journals, conferences, or patents.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {publications.map((pub, idx) => (
                  <div
                    key={idx}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                      gap: 8,
                      alignItems: 'center',
                      padding: 10,
                      borderRadius: 10,
                      border: '1px solid var(--border-soft)',
                      background: 'var(--surface-alt)',
                    }}
                  >
                    <input
                      className="field field-sm"
                      placeholder="Paper / Patent Title"
                      value={pub.title}
                      onChange={(e) =>
                        setPublications((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, title: e.target.value } : row)),
                        )
                      }
                    />
                    <input
                      className="field field-sm"
                      placeholder="Journal / Conference"
                      value={pub.venue}
                      onChange={(e) =>
                        setPublications((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, venue: e.target.value } : row)),
                        )
                      }
                    />
                    <input
                      className="field field-sm mono"
                      placeholder="Year"
                      value={pub.year}
                      onChange={(e) =>
                        setPublications((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, year: e.target.value } : row)),
                        )
                      }
                    />
                    <input
                      className="field field-sm"
                      placeholder="DOI / Verification URL"
                      value={pub.url}
                      onChange={(e) =>
                        setPublications((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, url: e.target.value } : row)),
                        )
                      }
                    />
                    <button
                      type="button"
                      className="btn btn-ghost field-sm"
                      style={{ color: 'var(--bad)' }}
                      onClick={() =>
                        setPublications((prev) => prev.filter((_, i) => i !== idx))
                      }
                    >
                      Remove
                    </button>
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
                    { language: 'Hindi', read: true, write: false, speak: true },
                  ])
                }
              >
                + Add Language
              </button>
            }
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {languages.map((lang, idx) => (
                <div
                  key={idx}
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 12,
                    alignItems: 'center',
                    padding: '8px 10px',
                    borderRadius: 10,
                    border: '1px solid var(--border)',
                    background: 'var(--surface-alt)',
                  }}
                >
                  <select
                    className="field field-sm"
                    style={{ minWidth: 160 }}
                    value={lang.language}
                    onChange={(e) =>
                      setLanguages((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, language: e.target.value } : r)),
                      )
                    }
                  >
                    {LANGUAGE_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>{opt}</option>
                    ))}
                  </select>
                  {(['read', 'write', 'speak'] as const).map((cap) => (
                    <label
                      key={cap}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 13, cursor: 'pointer' }}
                    >
                      <input
                        type="checkbox"
                        checked={lang[cap]}
                        onChange={(e) =>
                          setLanguages((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, [cap]: e.target.checked } : r)),
                          )
                        }
                      />
                      <span style={{ textTransform: 'capitalize' }}>{cap}</span>
                    </label>
                  ))}
                  {languages.length > 1 && (
                    <button
                      type="button"
                      className="btn btn-ghost field-sm"
                      style={{ color: 'var(--bad)', marginLeft: 'auto' }}
                      onClick={() => setLanguages((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      Remove
                    </button>
                  )}
                </div>
              ))}
            </div>
          </Card>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving Profile…' : 'Save Academic Profile'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
