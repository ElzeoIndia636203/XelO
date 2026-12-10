import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { JoinCodeCard } from '../../src/app/pages/student/components/JoinCodeCard';
import { TodayActionCard } from '../../src/app/pages/student/components/TodayActionCard';
import { CourseSummaryCard } from '../../src/app/pages/student/components/CourseSummaryCard';
import { ClassroomCourseList } from '../../src/app/pages/student/components/ClassroomCourseList';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('Phase 7 extracted student components', () => {
  it('renders JoinCodeCard with class and live test tabs', () => {
    const html = renderToStaticMarkup(
      createElement(JoinCodeCard, {
        joinTab: 'class',
        onTabChange: () => {},
        classCode: 'CS7Q4K',
        onClassCodeChange: () => {},
        liveTestCode: '',
        onLiveTestCodeChange: () => {},
        busyJoin: false,
        busyLiveTestJoin: false,
        onSubmitClass: () => {},
        onSubmitLiveTest: () => {},
      }),
    );
    expect(html).toContain('Class code');
    expect(html).toContain('Live test code');
    expect(html).toContain('Request join');
  });

  it('renders TodayActionCard for active lab session', () => {
    const html = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(TodayActionCard, {
          liveReadyTest: undefined,
          todaySession: {
            id: 's1',
            course_id: 'c1',
            n: 3,
            topic: 'Pointers',
            status: 'active',
            scheduled_date: '2026-12-03',
          },
          todayCourse: {
            id: 'c1',
            code: 'CSL-101',
            title: 'C Lab',
            rubric: { att: 10, pre: 5, post: 5, vis: 10, hid: 10, viva: 10 },
            semester: '1',
            section: 'A',
            academic_year: '2026-27',
            final_status: 'none',
          },
          todayBatch: { id: 'b1', course_id: 'c1', name: 'Batch A', slot: 'Mon 10:00', room: 'Lab 1' },
          nextDeadline: null,
          launchingTestId: null,
          onEnterTest: () => {},
        }),
      ),
    );
    expect(html).toContain('Up Next and Live Now');
    expect(html).toContain('CSL-101');
    expect(html).toContain('Pointers');
  });

  it('renders CourseSummaryCard with low-attendance warning and rubric button', () => {
    const html = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(CourseSummaryCard, {
          course: {
            id: 'c1',
            code: 'CSL-101',
            title: 'C Lab',
            rubric: { att: 10, pre: 5, post: 5, vis: 10, hid: 10, viva: 10 },
            semester: '1',
            section: 'A',
            academic_year: '2026-27',
            final_status: 'none',
          },
          batchName: 'Batch A',
          batchMeta: 'Mon 10:00 · Lab 1',
          internalScore: 84,
          attScore: 60,
          minAttPct: 75,
          activeSessionCount: 5,
          nextSessionId: 's1',
          singleCourse: true,
          onOpenRubric: () => {},
        }),
      ),
    );
    expect(html).toContain('84/100');
    expect(html).toContain('Low attendance');
    expect(html).toContain('How is this calculated?');
  });

  it('renders ClassroomCourseList with course details', () => {
    const html = renderToStaticMarkup(
      createElement(ClassroomCourseList, {
        courses: [
          {
            id: 'c1',
            institution_id: 'i1',
            department_id: 'd1',
            faculty_id: 'f1',
            code: 'CSL-101',
            title: 'C Lab',
            ltpc: '0-0-2-1',
            programme: 'B.Tech',
            semester: '1',
            section: 'A',
            academic_year: '2026-27',
            rubric: { att: 10, pre: 5, post: 5, vis: 10, hid: 10, viva: 10 },
            plan_status: 'approved',
            plan_remark: '',
            allowed_langs: ['c'],
            attainment_target: 60,
            final_status: 'none',
            created_at: '2026-01-01',
          },
        ],
        batches: [
          {
            id: 'b1',
            course_id: 'c1',
            institution_id: 'i1',
            name: 'Batch A',
            class_code: 'ABC123',
            slot: 'Mon 10:00',
            room: 'Lab 1',
            staff: 'TA',
            created_at: '2026-01-01',
          },
        ],
        enrollments: [{ course_id: 'c1', batch_id: 'b1' }],
        facultyProfiles: [{ id: 'f1', full_name: 'Prof. Sharma', email: 'sharma@sanjivani.edu.in' }],
        onSelectCourse: () => {},
      }),
    );
    expect(html).toContain('CSL-101');
    expect(html).toContain('Prof. Sharma');
    expect(html).toContain('Open classroom');
  });

  it('keeps @media print light overrides in src/styles/student.css', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/student.css'), 'utf8');
    expect(css).toContain('.student-theme-dark');
    expect(css).toContain('prefers-color-scheme: dark');
    expect(css).toContain('@media print');
    expect(css).toContain('--paper: #ffffff !important');
  });
});
