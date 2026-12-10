import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Banner, Card, Chip, ErrorNote, Loading, PageHead } from '../../../components/ui';
import { formatDateTimeIst } from '../../../lib/format';
import { useLoad } from '../../../lib/hooks';
import { useSession } from '../../../lib/session';
import { fetchAll, rpc, supabase } from '../../../lib/supabase';
import type {
  AiUsageReportRow,
  AuditFeedRow,
  Department,
  Institution,
  Invite,
  Plan,
  Profile,
  School,
  SubscriptionRequest,
} from '../../../lib/types';
import { ConsoleShell, type NavItem } from '../../components/ConsoleShell';
import { RolePortalToggle } from '../../components/RolePortalToggle';
import { AuditTab } from './AuditTab';
import { CertificationsTab } from './CertificationsTab';
import { CreditsTab } from './CreditsTab';
import { InstitutionsTab } from './InstitutionsTab';
import { SubscriptionsTab } from './SubscriptionsTab';
import { UsersTab } from './UsersTab';

type AdminTab = 'users' | 'institutions' | 'subs' | 'credits' | 'certs' | 'audit';

const TAB_META: Record<AdminTab, { title: string; lead: string }> = {
  users: {
    title: 'Users and roles',
    lead: 'Create logins and map emails for VC, CoE, deans, HODs and faculty',
  },
  institutions: {
    title: 'Institutions',
    lead: 'Institutions, schools, departments and active plans',
  },
  subs: {
    title: 'Subscriptions',
    lead: 'Plans and AI limits; requests approved manually with a duration',
  },
  credits: {
    title: 'AI credits',
    lead: 'Usage per faculty against their subscription caps',
  },
  certs: {
    title: 'Placements & FLYY4',
    lead: 'Industry certifications (flyy4.com) and hourly job sync',
  },
  audit: {
    title: 'Audit log',
    lead: 'Every change made in this console',
  },
};

type CourseProgrammeRow = {
  id: string;
  institution_id: string;
  department_id: string | null;
  programme: string;
};

type WhatsAppHealthRow = {
  provider: string;
  status: 'healthy' | 'degraded';
  consecutive_failures: number;
  last_ok_at: string | null;
  last_error_at: string | null;
  last_reason: string | null;
};

export function AdminConsole() {
  const { profile, signOut } = useSession();
  const [params, setParams] = useSearchParams();
  const rawTab = params.get('tab') as AdminTab | null;
  const tab: AdminTab = rawTab && rawTab in TAB_META ? rawTab : 'users';
  const [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null);

  const { data, loading, error, reload } = useLoad(async () => {
    const [institutions, schools, departments, profiles, invites, plans, requests, credits, audit, courses, whatsappHealth] =
      await Promise.all([
        fetchAll<Institution>((from, to) =>
          supabase.from('institutions').select('*').order('name').range(from, to),
        ),
        fetchAll<School>((from, to) =>
          supabase.from('schools').select('*').order('name').range(from, to),
        ),
        fetchAll<Department>((from, to) =>
          supabase.from('departments').select('*').order('name').range(from, to),
        ),
        fetchAll<Profile>((from, to) =>
          supabase
            .from('profiles')
            .select('id, institution_id, email, full_name, role, roles, school_id, department_id, hod_department_id, dean_school_id, roll_no, active, plan_override, calendar_token, created_at')
            .order('full_name')
            .range(from, to),
        ),
        fetchAll<Invite>((from, to) =>
          supabase.from('invites').select('*').order('created_at', { ascending: false }).range(from, to),
        ),
        supabase
          .from('plans')
          .select('*')
          .order('tier')
          .then((r) => {
            if (r.error) throw new Error(r.error.message);
            return (r.data ?? []) as Plan[];
          }),
        fetchAll<SubscriptionRequest>((from, to) =>
          supabase
            .from('subscription_requests')
            .select('*')
            .order('created_at', { ascending: false })
            .range(from, to),
        ),
        rpc<AiUsageReportRow[]>('ai_usage_report'),
        rpc<AuditFeedRow[]>('admin_audit_feed', { p_limit: 200 }),
        fetchAll<CourseProgrammeRow>((from, to) =>
          supabase.from('courses').select('id, institution_id, department_id, programme').range(from, to),
        ).catch(() => [] as CourseProgrammeRow[]),
        (async (): Promise<WhatsAppHealthRow[]> => {
          try {
            const r = await supabase
              .from('whatsapp_health')
              .select('provider, status, consecutive_failures, last_ok_at, last_error_at, last_reason')
              .order('provider');
            return r.error ? [] : ((r.data ?? []) as WhatsAppHealthRow[]);
          } catch {
            return [];
          }
        })(),
      ]);

    return {
      institutions,
      schools,
      departments,
      profiles,
      invites,
      plans,
      requests,
      credits: credits ?? [],
      audit: audit ?? [],
      courses,
      whatsappHealth,
    };
  }, []);

  const pendingSubs = data?.requests.filter((r) => r.status === 'sent').length ?? 0;
  const navItems: NavItem[] = [
    { id: 'users', label: 'Users and roles' },
    { id: 'institutions', label: 'Institutions' },
    { id: 'subs', label: 'Subscriptions', badge: pendingSubs },
    { id: 'credits', label: 'AI credits' },
    { id: 'certs', label: 'Placements & FLYY4' },
    { id: 'audit', label: 'Audit log' },
  ];

  function selectTab(next: string) {
    setNotice(null);
    setParams({ tab: next });
  }

  function notify(text: string, ok: boolean) {
    setNotice({ text, ok });
  }

  const meta = TAB_META[tab];

  return (
    <ConsoleShell
      roleTitle="Super admin"
      scopeText={`All rights · ${data?.institutions.length ?? 0} institutions`}
      navItems={navItems}
      activeTab={tab}
      onTabChange={selectTab}
      userEmail={profile?.email ?? ''}
      topbarExtra={<RolePortalToggle active="admin" />}
      onSignOut={() => void signOut()}
    >
      <PageHead title={meta.title} lead={meta.lead} />

      {notice ? <Banner tone={notice.ok ? 'ok' : 'err'}>{notice.text}</Banner> : null}
      {error ? <ErrorNote message={error} /> : null}
      {loading && !data ? <Loading /> : null}

      {data && data.whatsappHealth.length > 0 ? (
        <Card title="WhatsApp gateway health">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16 }}>
            {data.whatsappHealth.map((w) => (
              <div
                key={w.provider}
                style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13 }}
              >
                <strong className="mono">{w.provider}</strong>
                <Chip tone={w.status === 'healthy' ? 'good' : 'bad'}>{w.status}</Chip>
                <span style={{ color: 'var(--muted)' }}>
                  Last OK: {w.last_ok_at ? formatDateTimeIst(w.last_ok_at) : '—'}
                </span>
                {w.last_reason && w.last_reason !== 'ok' ? (
                  <span style={{ color: 'var(--muted)' }}>Last failure: {w.last_reason}</span>
                ) : null}
              </div>
            ))}
          </div>
        </Card>
      ) : null}

      {data && profile ? (
        <>
          {tab === 'users' ? (
            <UsersTab
              currentUserId={profile.id}
              currentUserEmail={profile.email}
              institutions={data.institutions}
              schools={data.schools}
              departments={data.departments}
              profiles={data.profiles}
              invites={data.invites}
              onNotify={notify}
              onRefresh={async () => {
                reload();
              }}
            />
          ) : null}

          {tab === 'institutions' ? (
            <InstitutionsTab
              institutions={data.institutions}
              schools={data.schools}
              departments={data.departments}
              courses={data.courses}
              onNotify={notify}
              onRefresh={async () => {
                reload();
              }}
            />
          ) : null}

          {tab === 'subs' ? (
            <SubscriptionsTab
              institutions={data.institutions}
              departments={data.departments}
              courses={data.courses}
              profiles={data.profiles}
              plans={data.plans}
              requests={data.requests}
              onNotify={notify}
              onRefresh={async () => {
                reload();
              }}
            />
          ) : null}

          {tab === 'credits' ? (
            <CreditsTab
              rows={data.credits}
              onNotify={notify}
              onRefresh={async () => {
                reload();
              }}
            />
          ) : null}

          {tab === 'certs' ? <CertificationsTab onNotify={notify} /> : null}

          {tab === 'audit' ? (
            <AuditTab rows={data.audit} institutions={data.institutions} />
          ) : null}
        </>
      ) : null}
    </ConsoleShell>
  );
}

export default AdminConsole;
