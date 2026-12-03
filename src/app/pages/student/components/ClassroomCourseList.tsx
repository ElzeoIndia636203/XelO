import { Card, Chip } from '../../../../components/ui';
import type { Batch, Course, Profile } from '../../../../lib/types';

export function ClassroomCourseList({
  courses,
  batches,
  enrollments,
  facultyProfiles,
  onSelectCourse,
}: {
  courses: Course[];
  batches: Batch[];
  enrollments: Array<{ course_id: string; batch_id: string }>;
  facultyProfiles: Array<Pick<Profile, 'id' | 'full_name' | 'email'>>;
  onSelectCourse: (courseId: string) => void;
}) {
  return (
    <div className="st-stack-md">
      {courses.map((c) => {
        const enr = enrollments.find((e) => e.course_id === c.id);
        const bat = enr ? batches.find((b) => b.id === enr.batch_id) ?? null : null;
        const fac = facultyProfiles.find((p) => p.id === c.faculty_id) ?? null;
        return (
          <Card
            key={c.id}
            title={`${c.code} · ${c.title}`}
            actions={bat ? <Chip tone="neutral">{bat.name}</Chip> : undefined}
          >
            <div className="st-row-between">
              <div className="st-muted-sm">
                {fac ? `Faculty: ${fac.full_name || fac.email}` : 'Faculty assigned'}
                {bat?.slot ? ` · ${bat.slot}` : ''}
                {bat?.room ? ` · ${bat.room}` : ''}
              </div>
              <button
                type="button"
                className="btn btn-primary field-sm"
                onClick={() => onSelectCourse(c.id)}
              >
                Open classroom
              </button>
            </div>
          </Card>
        );
      })}
    </div>
  );
}
