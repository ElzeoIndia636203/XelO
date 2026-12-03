export function maskStudentName(fullName: string | null | undefined): string {
  const parts = (fullName ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'Student';
  if (parts.length === 1) return parts[0]!;
  const first = parts[0]!;
  const lastInitial = parts[parts.length - 1]!.charAt(0).toUpperCase();
  return lastInitial ? `${first} ${lastInitial}.` : first;
}

export interface RawVerifyLabFileRow {
  found: boolean;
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

export function formatPublicVerifyResponse(raw: RawVerifyLabFileRow | null | undefined) {
  if (!raw || !raw.found) {
    return { found: false as const };
  }
  return {
    found: true as const,
    institution_name: raw.institution_name ?? '',
    course_code: raw.course_code ?? '',
    course_title: raw.course_title ?? '',
    academic_year: raw.academic_year ?? '',
    semester: raw.semester ?? '',
    student_name: maskStudentName(raw.student_name),
    internal_out_of_100: Number(raw.internal_out_of_100 ?? 0),
    final_status: raw.final_status ?? 'none',
    verification_code: raw.verification_code ?? '',
  };
}

export const GENERIC_PREFLIGHT_UNAVAILABLE = {
  status: 'unavailable' as const,
  message: 'Sign-in is not available for this email. Ask your faculty for an invite or your admin for an account.',
};

export function formatPreflightResponse(rpcResult: string | null | undefined) {
  if (rpcResult === 'ok') {
    return { status: 'ok' as const, message: 'ok' };
  }
  return GENERIC_PREFLIGHT_UNAVAILABLE;
}
