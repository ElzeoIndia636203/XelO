import { z } from 'npm:zod@3.24.2';
import { adminClient, userClient } from '../_shared/clients.ts';
import { json, readPostJson } from '../_shared/http.ts';
import { normalizeEmail, validateInviteBatch } from '../_shared/invites.ts';

const RequestSchema = z.object({
  courseId: z.string().uuid(),
  enrollmentId: z.string().uuid().optional(),
  pendingId: z.string().uuid().optional(),
  fullName: z.string().min(1).max(160),
  rollNo: z.string().min(1).max(64),
  email: z.string().email().max(254),
  phone: z.string().max(32).nullable().optional(),
});

Deno.serve(async (req: Request) => {
  const origin = req.headers.get('origin');
  const parsedBody = await readPostJson<unknown>(req);
  if (!parsedBody.ok) return parsedBody.res;

  const authHeader = req.headers.get('authorization');
  if (!authHeader) return json({ error: 'forbidden' }, 401, origin);

  const parsed = RequestSchema.safeParse(parsedBody.data);
  if (!parsed.success) return json({ error: 'invalid_input' }, 400, origin);

  const { courseId, enrollmentId, pendingId } = parsed.data;
  if ((!enrollmentId && !pendingId) || (enrollmentId && pendingId)) {
    return json({ error: 'invalid_input' }, 400, origin);
  }

  const uClient = userClient(authHeader);
  const { data: authData, error: authErr } = await uClient.auth.getUser();
  if (authErr || !authData.user) return json({ error: 'forbidden' }, 401, origin);

  const { data: canEdit } = await uClient.rpc('is_course_faculty', { c: courseId });
  if (!canEdit) return json({ error: 'forbidden' }, 403, origin);

  const admin = adminClient();

  const { data: actor } = await admin
    .from('profiles')
    .select('id, role, active')
    .eq('id', authData.user.id)
    .maybeSingle<{ id: string; role: string; active: boolean }>();

  if (!actor || !actor.active) return json({ error: 'forbidden' }, 403, origin);

  const { data: course } = await admin
    .from('courses')
    .select('id, institution_id')
    .eq('id', courseId)
    .maybeSingle<{ id: string; institution_id: string }>();

  if (!course) return json({ error: 'not_found' }, 404, origin);

  const { data: inst } = await admin
    .from('institutions')
    .select('email_domain')
    .eq('id', course.institution_id)
    .maybeSingle<{ email_domain: string | null }>();

  const fullName = parsed.data.fullName.trim();
  const rollNo = parsed.data.rollNo.trim();
  const newEmail = normalizeEmail(parsed.data.email);
  const phoneVal =
    parsed.data.phone === undefined
      ? undefined
      : (parsed.data.phone ?? '').trim() || null;

  if (!fullName || !rollNo) {
    return json({ error: 'invalid_input' }, 400, origin);
  }

  const validation = validateInviteBatch(
    [{ email: newEmail, fullName, role: 'student' }],
    inst?.email_domain ?? null,
    actor.role,
  );
  if (!validation.ok) {
    return json({ error: validation.code }, 400, origin);
  }

  if (enrollmentId) {
    const { data: enr } = await admin
      .from('enrollments')
      .select('id, student_id')
      .eq('id', enrollmentId)
      .eq('course_id', courseId)
      .maybeSingle<{ id: string; student_id: string }>();

    if (!enr) return json({ error: 'not_found' }, 404, origin);

    const { data: prof } = await admin
      .from('profiles')
      .select('id, email')
      .eq('id', enr.student_id)
      .maybeSingle<{ id: string; email: string }>();

    if (!prof) return json({ error: 'not_found' }, 404, origin);

    const oldEmail = normalizeEmail(prof.email);
    const emailChanged = newEmail !== oldEmail;

    if (emailChanged) {
      const { data: existingProf } = await admin
        .from('profiles')
        .select('id')
        .ilike('email', newEmail)
        .neq('id', enr.student_id)
        .maybeSingle<{ id: string }>();

      if (existingProf) {
        return json({ error: 'already_exists' }, 409, origin);
      }

      const { error: authUpdateErr } = await admin.auth.admin.updateUserById(
        enr.student_id,
        { email: newEmail, email_confirm: true },
      );

      if (authUpdateErr) {
        const msg = authUpdateErr.message.toLowerCase();
        if (msg.includes('already') || msg.includes('exists') || msg.includes('duplicate')) {
          return json({ error: 'already_exists' }, 409, origin);
        }
        return json({ error: 'invalid_email' }, 400, origin);
      }
    }

    const profileUpdate: {
      full_name: string;
      roll_no: string;
      email: string;
      phone?: string | null;
    } = {
      full_name: fullName,
      roll_no: rollNo,
      email: newEmail,
    };
    if (phoneVal !== undefined) {
      profileUpdate.phone = phoneVal;
    }

    const { error: profErr } = await admin
      .from('profiles')
      .update(profileUpdate)
      .eq('id', enr.student_id);

    if (profErr) return json({ error: 'update_failed' }, 500, origin);

    await admin
      .from('invites')
      .update({ full_name: fullName, roll_no: rollNo, email: newEmail })
      .ilike('email', oldEmail);

    await admin.from('audit_log').insert({
      institution_id: course.institution_id,
      actor_id: actor.id,
      action: 'faculty_update_course_student',
      object_type: 'profile',
      object_id: enr.student_id,
      detail: {
        course_id: courseId,
        full_name: fullName,
        roll_no: rollNo,
        email_changed: emailChanged,
        old_email: emailChanged ? oldEmail : undefined,
        new_email: emailChanged ? newEmail : undefined,
      },
    });

    return json({ ok: true, emailChanged }, 200, origin);
  }

  // Pending enrollment
  const { data: pend } = await admin
    .from('pending_enrollments')
    .select('id, email')
    .eq('id', pendingId!)
    .eq('course_id', courseId)
    .maybeSingle<{ id: string; email: string }>();

  if (!pend) return json({ error: 'not_found' }, 404, origin);

  const oldEmail = normalizeEmail(pend.email);
  const emailChanged = newEmail !== oldEmail;

  if (emailChanged) {
    const { data: dupPend } = await admin
      .from('pending_enrollments')
      .select('id')
      .eq('course_id', courseId)
      .ilike('email', newEmail)
      .neq('id', pend.id)
      .maybeSingle<{ id: string }>();

    if (dupPend) return json({ error: 'already_exists' }, 409, origin);
  }

  const { error: pendErr } = await admin
    .from('pending_enrollments')
    .update({ full_name: fullName, roll_no: rollNo, email: newEmail })
    .eq('id', pend.id);

  if (pendErr) return json({ error: 'update_failed' }, 500, origin);

  await admin
    .from('invites')
    .update({ full_name: fullName, roll_no: rollNo, email: newEmail })
    .ilike('email', oldEmail);

  await admin.from('audit_log').insert({
    institution_id: course.institution_id,
    actor_id: actor.id,
    action: 'faculty_update_course_student',
    object_type: 'pending_enrollment',
    object_id: pend.id,
    detail: {
      course_id: courseId,
      full_name: fullName,
      roll_no: rollNo,
      email_changed: emailChanged,
      old_email: emailChanged ? oldEmail : undefined,
      new_email: emailChanged ? newEmail : undefined,
    },
  });

  return json({ ok: true, emailChanged }, 200, origin);
});
