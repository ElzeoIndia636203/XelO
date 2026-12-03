import { z } from 'npm:zod@3.24.2';
import { adminClient, userClient } from '../_shared/clients.ts';
import { json, readJsonBody, withHandler } from '../_shared/http.ts';
import { normalizeEmail, validateInviteBatch } from '../_shared/invites.ts';
import { validateStudentEditPermissions } from '../_shared/studentEdit.ts';

const RequestSchema = z.object({
  courseId: z.string().uuid(),
  enrollmentId: z.string().uuid().optional(),
  pendingId: z.string().uuid().optional(),
  fullName: z.string().min(1).max(160),
  rollNo: z.string().min(1).max(64),
  email: z.string().email().max(254),
  phone: z.string().max(32).nullable().optional(),
});

const KNOWN_RPC_ERRORS = new Map<string, number>([
  ['forbidden', 403],
  ['activated_student_email_forbidden', 403],
  ['activated_student_phone_forbidden', 403],
  ['not_found', 404],
  ['already_exists', 409],
  ['phone_already_in_use', 409],
  ['invalid_input', 400],
]);

function mapRpcError(message: string | undefined): { code: string; status: number } {
  const lower = (message ?? '').toLowerCase();
  for (const [code, status] of KNOWN_RPC_ERRORS) {
    if (lower.includes(code)) return { code, status };
  }
  return { code: 'update_failed', status: 500 };
}

Deno.serve(withHandler(async (req: Request, { origin }) => {
  const parsedBody = await readJsonBody<unknown>(req, 64 * 1024);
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

  const admin = adminClient();

  const { data: actor } = await admin
    .from('profiles')
    .select('id, role, roles, active')
    .eq('id', authData.user.id)
    .maybeSingle<{ id: string; role: string; roles: string[] | null; active: boolean }>();

  if (!actor || !actor.active) return json({ error: 'forbidden' }, 403, origin);

  const isAdmin =
    actor.role === 'super_admin' || (Array.isArray(actor.roles) && actor.roles.includes('super_admin'));

  if (!isAdmin) {
    const { data: canEdit } = await uClient.rpc('is_course_faculty', { c: courseId });
    if (!canEdit) return json({ error: 'forbidden' }, 403, origin);
  }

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
  const updatePhone = parsed.data.phone !== undefined;
  const cleanPhone = updatePhone
    ? (parsed.data.phone ?? '').replace(/[^0-9+]/g, '').trim() || null
    : null;

  if (!fullName || !rollNo) {
    return json({ error: 'invalid_input' }, 400, origin);
  }

  const validation = validateInviteBatch(
    [{ email: newEmail, fullName, role: 'student' }],
    inst?.email_domain ?? null,
    isAdmin ? 'super_admin' : actor.role,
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
      .select('id, email, phone')
      .eq('id', enr.student_id)
      .maybeSingle<{ id: string; email: string; phone: string | null }>();

    if (!prof) return json({ error: 'not_found' }, 404, origin);

    const oldEmail = normalizeEmail(prof.email);
    const emailChanged = newEmail !== oldEmail;
    const oldPhoneClean = (prof.phone ?? '').replace(/[^0-9+]/g, '').trim() || null;
    const phoneChanged = updatePhone && cleanPhone !== oldPhoneClean;

    const { data: authUserRes, error: getUserErr } = await admin.auth.admin.getUserById(enr.student_id);
    if (getUserErr || !authUserRes?.user) {
      return json({ error: 'not_found' }, 404, origin);
    }

    const isActivated = Boolean(authUserRes.user.last_sign_in_at);
    const perm = validateStudentEditPermissions({
      isAdmin,
      isActivated,
      emailChanged,
      phoneChanged,
    });
    if (!perm.ok) {
      return json({ error: perm.code }, 403, origin);
    }

    if (emailChanged) {
      const { data: existingProf } = await admin
        .from('profiles')
        .select('id')
        .eq('email', newEmail)
        .neq('id', enr.student_id)
        .maybeSingle<{ id: string }>();

      if (existingProf) {
        return json({ error: 'already_exists' }, 409, origin);
      }

      // Do not auto-confirm email changes; Supabase sends verification to the new address
      const { error: authUpdateErr } = await admin.auth.admin.updateUserById(
        enr.student_id,
        { email: newEmail },
      );

      if (authUpdateErr) {
        const msg = authUpdateErr.message.toLowerCase();
        if (msg.includes('already') || msg.includes('exists') || msg.includes('duplicate')) {
          return json({ error: 'already_exists' }, 409, origin);
        }
        return json({ error: 'invalid_email' }, 400, origin);
      }
    }

    const { error: rpcErr } = await admin.rpc('update_course_student_records', {
      p_actor_id: actor.id,
      p_course_id: courseId,
      p_enrollment_id: enrollmentId,
      p_pending_id: null,
      p_full_name: fullName,
      p_roll_no: rollNo,
      p_new_email: newEmail,
      p_phone: cleanPhone,
      p_update_phone: updatePhone,
      p_is_activated: isActivated,
    });

    if (rpcErr) {
      if (emailChanged) {
        // Rollback auth email so auth.users and profiles stay in sync
        await admin.auth.admin.updateUserById(enr.student_id, { email: oldEmail });
      }
      const mapped = mapRpcError(rpcErr.message);
      return json({ error: mapped.code }, mapped.status, origin);
    }

    if (emailChanged) {
      await admin.rpc('revoke_user_sessions', { p_user_id: enr.student_id });
    }

    return json({ ok: true, emailChanged }, 200, origin);
  }

  // Pending enrollment (never signed in)
  const { error: pendRpcErr } = await admin.rpc('update_course_student_records', {
    p_actor_id: actor.id,
    p_course_id: courseId,
    p_enrollment_id: null,
    p_pending_id: pendingId,
    p_full_name: fullName,
    p_roll_no: rollNo,
    p_new_email: newEmail,
    p_phone: null,
    p_update_phone: false,
    p_is_activated: false,
  });

  if (pendRpcErr) {
    const mapped = mapRpcError(pendRpcErr.message);
    return json({ error: mapped.code }, mapped.status, origin);
  }

  return json({ ok: true, emailChanged: true }, 200, origin);
}));
