import { describe, expect, it } from 'vitest';
import {
  buildTailoredCvData,
  computeOverallCgpaFromSems,
  computeSkillMatch,
  computeSkillMatchRun,
  extractSkillsFromText,
  normalizeSkillList,
  parseEarnedCerts,
  recommendCertifications,
  serializeEarnedCert,
} from '../../src/lib/logic/placement';
import type { IndustryCertification, PlacementJob, Profile, StudentCvProfile } from '../../src/lib/types';

describe('placement logic', () => {
  it('normalizes and deduplicates skills', () => {
    expect(normalizeSkillList(['python', 'Python', 'k8s', 'reactjs', 'Node.js'])).toEqual([
      'Python',
      'Kubernetes',
      'React',
      'Node.js',
    ]);
  });

  it('extracts canonical skills from JD text', () => {
    const jd = 'Looking for a backend engineer with Python, PostgreSQL, Docker, and AWS experience.';
    expect(extractSkillsFromText(jd)).toEqual(
      expect.arrayContaining(['Python', 'PostgreSQL', 'Docker', 'AWS']),
    );
  });

  it('computes skill match score, gaps, and proceed steps', () => {
    const res = computeSkillMatch(['Python', 'SQL'], ['Python', 'SQL', 'Docker', 'AWS'], ['Git']);
    expect(res.scorePct).toBe(50);
    expect(res.matchedSkills).toEqual(['Python', 'SQL']);
    expect(res.missingSkills).toEqual(['Docker', 'AWS']);
    expect(res.band).toBe('moderate');
    expect(res.proceedSteps.length).toBeGreaterThan(0);
  });

  it('handles empty JD skills gracefully', () => {
    const res = computeSkillMatch(['Python'], []);
    expect(res.scorePct).toBe(70);
    expect(res.missingSkills).toEqual([]);
  });

  it('recommends FLYY4 certifications ordered by gap coverage', () => {
    const certs: IndustryCertification[] = [
      {
        id: '1',
        provider: 'AWS',
        title: 'AWS Developer',
        track: 'Cloud',
        level: 'associate',
        skills: ['AWS', 'Docker', 'Python'],
        flyy4_url: 'https://flyy4.com',
        duration_hint: '8 weeks',
        description: 'Cloud dev',
        active: true,
        created_at: '',
      },
      {
        id: '2',
        provider: 'Meta',
        title: 'Frontend Dev',
        track: 'Web',
        level: 'associate',
        skills: ['React', 'TypeScript'],
        flyy4_url: 'https://flyy4.com',
        duration_hint: '8 weeks',
        description: 'Web',
        active: true,
        created_at: '',
      },
    ];
    const recs = recommendCertifications(['AWS', 'Docker'], ['Python', 'AWS', 'Docker'], certs);
    expect(recs).toHaveLength(1);
    expect(recs[0]!.certification.id).toBe('1');
    expect(recs[0]!.coveredGaps).toEqual(['AWS', 'Docker']);
  });

  it('builds a tailored CV prioritizing matching skills and projects', () => {
    const profile: Profile = {
      id: 'u1',
      institution_id: 'i1',
      email: 'student@sanjivani.edu.in',
      full_name: 'Aarav Patil',
      role: 'student',
      school_id: null,
      department_id: null,
      roll_no: '21CS001',
      active: true,
      plan_override: null,
      calendar_token: 'tok',
      created_at: '',
    };
    const cv: StudentCvProfile = {
      student_id: 'u1',
      institution_id: 'i1',
      headline: 'CS Undergrad',
      summary: 'Builder',
      phone: '9999999999',
      location: 'Pune',
      linkedin_url: '',
      github_url: 'https://github.com/aarav',
      portfolio_url: '',
      degree: 'B.Tech',
      branch: 'CSE',
      graduation_year: 2027,
      cgpa: '8.7',
      skills: ['C', 'React', 'Python'],
      projects: [
        { title: 'Portfolio', tech_stack: ['HTML/CSS'], description: 'Static site' },
        { title: 'API Service', tech_stack: ['Python', 'Docker'], description: 'REST API' },
      ],
      experience: [],
      education: [],
      achievements: [],
      certifications_earned: [],
      preferred_roles: [],
      updated_at: '',
    };
    const job: PlacementJob = {
      id: 'j1',
      external_id: 'ext1',
      source: 'remotive',
      title: 'Backend Intern',
      company: 'Acme',
      location: 'Remote',
      remote_type: 'remote',
      job_type: 'internship',
      field: 'Backend Engineering',
      experience_level: 'entry',
      salary_text: '',
      description: 'Python and Docker',
      required_skills: ['Python', 'Docker'],
      apply_url: 'https://example.com',
      posted_at: '',
      synced_at: '',
      active: true,
    };

    const tailored = buildTailoredCvData({ profile, cvProfile: cv, job });
    expect(tailored.highlightedSkills).toEqual(['Python']);
    expect(tailored.projects[0]!.title).toBe('API Service');
    expect(tailored.matchScore).toBe(50);
  });

  it('computes overall CGPA from entered semesters 1-8', () => {
    expect(
      computeOverallCgpaFromSems([
        { semester: 1, cgpa: '8.5' },
        { semester: 2, cgpa: '9.0' },
        { semester: 3, cgpa: '' },
      ]),
    ).toBe('8.75');
    expect(computeOverallCgpaFromSems([])).toBe('');
  });

  it('serializes and parses verified certificates with metadata', () => {
    const raw = serializeEarnedCert({
      title: 'AWS Cloud Practitioner',
      issuer: 'AWS',
      url: 'https://www.credly.com/badges/123',
      issued_date: '2026-10-01',
      verified: true,
      verified_at: '2026-12-10T18:00:00Z',
    });
    const parsed = parseEarnedCerts([raw]);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.verified).toBe(true);
    expect(parsed[0]!.issued_date).toBe('2026-10-01');
  });

  it('computes skillmatch run likelihood and before/after apply suggestions', () => {
    const high = computeSkillMatchRun({
      studentSkills: ['Python', 'SQL', 'Docker'],
      jdSkills: ['Python', 'SQL', 'Docker'],
      projectCount: 2,
      verifiedCertCount: 1,
      roleTitle: 'Backend Engineer',
    });
    expect(high.scorePct).toBe(100);
    expect(high.likelihoodLabel).toBe('High');
    expect(high.likelihoodPct).toBeGreaterThanOrEqual(85);
    expect(high.beforeApplySuggestions.length).toBeGreaterThan(0);
    expect(high.afterApplySuggestions.length).toBeGreaterThan(0);

    const low = computeSkillMatchRun({
      studentSkills: ['C'],
      jdSkills: ['Kubernetes', 'Terraform', 'Go', 'AWS'],
      projectCount: 0,
      verifiedCertCount: 0,
      roleTitle: 'Platform Engineer',
    });
    expect(low.scorePct).toBe(0);
    expect(low.likelihoodLabel).toBe('Low');
    expect(low.beforeApplySuggestions.some((s) => s.includes('Kubernetes'))).toBe(true);
  });
});
