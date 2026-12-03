import { describe, it, expect } from 'vitest';
import { as, freshDb } from './harness';

const INST = '10000000-0000-0000-0000-000000000001';
const ADMIN_1 = '00000000-0000-0000-0000-000000000101';
const ADMIN_2 = '00000000-0000-0000-0000-000000000102';
const FAC_1 = '00000000-0000-0000-0000-000000000103';
const FAC_PROTECTED = '00000000-0000-0000-0000-000000000104';

describe('Phase 8 Protected super_admin & flag-based guard', () => {
  it('blocks removing or deactivating active super_admin or is_protected profiles without hardcoded emails', async () => {
    const db = await freshDb();
    await db.exec(`
      INSERT INTO institutions (id, name, email_domain, plan, plan_start, plan_end)
      VALUES ('${INST}', 'Sanjivani University', 'sanjivani.edu.in', 'pro', CURRENT_DATE, (CURRENT_DATE + interval '30 days')::date)
      ON CONFLICT (id) DO NOTHING;

      INSERT INTO invites (email, institution_id, role, full_name) VALUES
        ('admin1@elzeo.in', NULL, 'super_admin', 'Admin One'),
        ('admin2@elzeo.in', NULL, 'super_admin', 'Admin Two'),
        ('fac1@sanjivani.edu.in', '${INST}', 'faculty', 'Faculty One'),
        ('fac.protected@sanjivani.edu.in', '${INST}', 'faculty', 'Protected Faculty');

      INSERT INTO auth.users (id, email) VALUES
        ('${ADMIN_1}', 'admin1@elzeo.in'),
        ('${ADMIN_2}', 'admin2@elzeo.in'),
        ('${FAC_1}', 'fac1@sanjivani.edu.in'),
        ('${FAC_PROTECTED}', 'fac.protected@sanjivani.edu.in');

      UPDATE public.profiles SET is_protected = true WHERE id = '${FAC_PROTECTED}';
    `);

    // Cannot deactivate another active super_admin
    await expect(
      as(db, ADMIN_1, () => db.query(`SELECT public.admin_set_active($1, false)`, [ADMIN_2])),
    ).rejects.toThrow(/forbidden/);

    // Cannot remove another active super_admin
    await expect(
      as(db, ADMIN_1, () => db.query(`SELECT public.admin_remove_user($1, NULL)`, [ADMIN_2])),
    ).rejects.toThrow(/forbidden/);

    // Cannot deactivate a profile with is_protected = true
    await expect(
      as(db, ADMIN_1, () => db.query(`SELECT public.admin_set_active($1, false)`, [FAC_PROTECTED])),
    ).rejects.toThrow(/forbidden/);

    // Normal unprotected faculty can still be deactivated by super_admin
    await expect(
      as(db, ADMIN_1, () => db.query(`SELECT public.admin_set_active($1, false)`, [FAC_1])),
    ).resolves.toBeDefined();

    // API user cannot toggle is_protected directly
    await expect(
      as(db, FAC_1, () => db.query(`UPDATE public.profiles SET is_protected = true WHERE id = $1`, [FAC_1])),
    ).rejects.toThrow(/forbidden|permission denied/);
  });
});
