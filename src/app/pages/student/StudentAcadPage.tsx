import { Link } from 'react-router-dom';
import { Card, PageHead } from '../../../components/ui';
import { useSession } from '../../../lib/session';
import { StudentShell } from './StudentShell';

export function StudentAcadPage() {
  const { profile } = useSession();

  const sections = [
    {
      title: 'Courses & Classroom',
      desc: 'Course timelines, class tasks, announcements, and shared resources.',
      to: '/student/classroom',
      cta: 'Open Courses',
    },
    {
      title: "Today's Lab",
      desc: 'Launch active lab sessions, pre/post tests, and the coding workbench.',
      to: '/student/lab',
      cta: 'Open Lab',
    },
    {
      title: 'Practice Sets',
      desc: 'Ungraded coding practice problems to sharpen your skills.',
      to: '/student/practice',
      cta: 'Open Practice',
    },
    {
      title: 'Lab File & Reports',
      desc: 'Printable verified lab records with QR verification.',
      to: '/student/lab-file',
      cta: 'Open Lab File',
    },
    {
      title: 'End-Sem Practicals',
      desc: 'Scheduled end-semester practical exams, secure check, and results.',
      to: '/student/endsem',
      cta: 'Open End-sem',
    },
    {
      title: 'Classroom Engagements',
      desc: 'Live Kahoot quizzes, flashcards, match columns, brainstorming & media.',
      to: '/student/engagements',
      cta: 'Open Engagements',
    },
    {
      title: 'Assignments & Assessments',
      desc: 'Upload PDF submissions and view per-question evaluated marks & feedback.',
      to: '/student/assignments',
      cta: 'Open Assignments',
    },
  ];

  return (
    <StudentShell activeTab="acad">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <PageHead
          kicker={`ACADEMICS · ${profile?.roll_no || profile?.email || ''}`}
          title="Acad Hub"
          lead="All your courses, labs, practice sets, lab files, and end-sem practicals in one place."
        />
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
            gap: 14,
          }}
        >
          {sections.map((s) => (
            <Card key={s.to} title={s.title}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ fontSize: 13, color: 'var(--muted)', lineHeight: 1.5 }}>{s.desc}</div>
                <div>
                  <Link className="btn btn-primary field-sm" to={s.to}>
                    {s.cta}
                  </Link>
                </div>
              </div>
            </Card>
          ))}
        </div>
      </div>
    </StudentShell>
  );
}
