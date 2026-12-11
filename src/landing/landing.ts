import './landing.css';
import { supabase } from '../lib/supabase';

const THEME_KEY = 'xeio_site_theme';

function getInitialTheme(): 'light' | 'dark' {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // Ignore storage errors
  }
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';
}

const DEMOS = [
  {
    tab: 'Syllabus',
    prompt: 'Draft a syllabus for Data Structures, 4 credits, 5 units',
    status: 'Drafted from programme outcomes and credit hours',
    lines: [
      { k: 'Unit 1 · Arrays and linked lists', v: '9 h' },
      { k: 'Unit 2 · Stacks and queues', v: '8 h' },
      { k: 'Unit 3 · Trees', v: '10 h' },
      { k: 'Unit 4 · Graphs', v: '10 h' },
      { k: 'Unit 5 · Hashing and sorting', v: '8 h' },
    ],
  },
  {
    tab: 'COs',
    prompt: 'Write course outcomes for each unit',
    status: 'Levelled on Bloom’s taxonomy',
    lines: [
      { k: 'CO1 · Explain linear data structures', v: 'Understand' },
      { k: 'CO2 · Implement stacks and queues', v: 'Apply' },
      { k: 'CO3 · Analyse tree operations', v: 'Analyse' },
      { k: 'CO4 · Choose graph algorithms', v: 'Evaluate' },
      { k: 'CO5 · Design hashing solutions', v: 'Create' },
    ],
  },
  {
    tab: 'CO–PO',
    prompt: 'Map these COs to POs 1–6',
    status: 'Correlation levels, each with a justification',
    lines: [
      { k: 'CO1', v: 'PO1·3  PO2·2  PO5·1' },
      { k: 'CO2', v: 'PO1·3  PO3·2  PO5·2' },
      { k: 'CO3', v: 'PO2·3  PO4·2' },
      { k: 'CO4', v: 'PO2·3  PO3·3  PO6·1' },
      { k: 'CO5', v: 'PO3·3  PO5·2' },
    ],
  },
  {
    tab: 'Session plan',
    prompt: 'Plan sessions on the odd-semester calendar',
    status: 'Holidays and exam weeks skipped',
    lines: [
      { k: 'Week 1 · Unit 1 · lecture + lab', v: '3 sessions' },
      { k: 'Week 3 · Unit 2 · think-pair-share', v: '3 sessions' },
      { k: 'Week 5 · Unit 3 · coding lab', v: '3 sessions' },
      { k: 'Week 7 · mid-semester exam', v: 'Paperless' },
      { k: 'Week 9 · Unit 4 · case study', v: '3 sessions' },
    ],
  },
] as const;

const STAGES = [
  {
    title: 'Design the syllabus',
    who: 'Faculty · Course coordinator',
    body: 'Start from programme outcomes, prerequisites and credit structure. XeIO drafts a unit-wise syllabus with hours, topics and references.',
    ai: 'A complete, unit-wise draft with hours and references.',
    you: 'Edit, approve and version it before it goes live.',
  },
  {
    title: 'Write course outcomes',
    who: 'Faculty',
    body: 'Measurable COs for every unit, pitched at the right level of Bloom’s taxonomy so they can be assessed later.',
    ai: 'COs with action verbs and Bloom’s levels.',
    you: 'Reword, merge or add outcomes.',
  },
  {
    title: 'Map COs to POs',
    who: 'Faculty · HOD',
    body: 'CO–PO and CO–PSO correlation levels from 1 to 3, each with a short justification you can check.',
    ai: 'A filled mapping matrix with reasons for each level.',
    you: 'Accept or change any cell; the HOD signs off.',
  },
  {
    title: 'Plan sessions on the calendar',
    who: 'Faculty',
    body: 'Sessions laid onto your institution’s academic calendar, skipping holidays, events and exam weeks.',
    ai: 'A dated session plan, unit by unit.',
    you: 'Move sessions; the plan re-flows around the change.',
  },
  {
    title: 'Create engagement activities',
    who: 'Faculty',
    body: 'Active-learning activities for classroom and lab: live quizzes, flashcards, word clouds, coding challenges and assignments.',
    ai: 'Activities matched to each session and CO.',
    you: 'Pick, adapt and activate what suits your class.',
  },
  {
    title: 'Schedule and run exams',
    who: 'Faculty · CoE',
    body: 'Paperless exams and proctored lab tests, with every question mapped to a course outcome.',
    ai: 'Exam schedules and CO-tagged question sets.',
    you: 'Finalise papers; the CoE approves the schedule.',
  },
  {
    title: 'Share AI insights',
    who: 'HOD · Dean · CoE · VC',
    body: 'Attainment, progress and engagement reports, each scoped to the role that reads it.',
    ai: 'Role-wise reports and early alerts.',
    you: 'Act on the alerts and discuss them in review meetings.',
  },
  {
    title: 'Find gaps for the BoS',
    who: 'HOD · Board of Studies',
    body: 'XeIO compares your course with the institution’s outcomes and current practice, and suggests changes to bring to the Board of Studies.',
    ai: 'A gap report with suggested revisions.',
    you: 'The Board of Studies reviews and decides.',
  },
] as const;

const JOBS = [
  {
    title: 'Junior Data Analyst',
    meta: 'Analytics firm · Bengaluru · Full-time',
    match: 78,
    have: ['SQL', 'Excel', 'Python basics'],
    gaps: ['Power BI', 'A/B testing stats'],
    before: [
      'Complete the Power BI dashboard track suggested by XeIO.',
      'Analyse an A/B test on a public dataset and add it to your portfolio.',
      'Rewrite your resume headline around SQL and dashboards.',
    ],
    after: [
      'Practise SQL questions on joins and window functions.',
      'Prepare a three-minute walk-through of your dashboard project.',
      'Take an AI mock interview with a retention case question.',
    ],
  },
  {
    title: 'Graduate Software Engineer',
    meta: 'Product company · Pune · Full-time',
    match: 64,
    have: ['C', 'Data structures', 'Git'],
    gaps: ['Java', 'Spring Boot', 'System design basics'],
    before: [
      'Port two of your C lab programs to Java.',
      'Build and deploy a small REST API with Spring Boot.',
      'Learn the basics of designing a URL shortener and a chat app.',
    ],
    after: [
      'Solve timed DSA problems on trees and graphs in the XeIO lab.',
      'Rehearse explaining your API project’s design choices.',
      'Take an AI mock interview: one coding round, one HR round.',
    ],
  },
  {
    title: 'Cloud Support Associate',
    meta: 'IT services · Hyderabad · Full-time',
    match: 52,
    have: ['Linux', 'Networking basics'],
    gaps: ['AWS fundamentals', 'Shell scripting', 'Incident handling'],
    before: [
      'Work through AWS fundamentals: EC2, S3, IAM and VPC.',
      'Automate three routine Linux tasks with shell scripts.',
      'Read sample incident reports to learn the ticket workflow.',
    ],
    after: [
      'Practise troubleshooting scenarios in a sandbox lab.',
      'Prepare to explain the OSI model with real examples.',
      'Take an AI mock interview on customer-facing scenarios.',
    ],
  },
  {
    title: 'Machine Learning Intern',
    meta: 'Startup · Remote · Internship',
    match: 41,
    have: ['Python', 'Statistics'],
    gaps: ['pandas and NumPy', 'Model evaluation', 'An end-to-end ML project'],
    before: [
      'Clean and explore a real dataset with pandas and NumPy.',
      'Train, evaluate and compare two models on it.',
      'Publish the notebook and a short write-up on GitHub.',
    ],
    after: [
      'Revise bias–variance, overfitting and evaluation metrics.',
      'Be ready to defend every choice in your project.',
      'Take an AI mock interview with a take-home review.',
    ],
  },
] as const;

const ROLES = [
  {
    name: 'Faculty',
    headline: 'Spend your hours teaching, not formatting.',
    points: [
      'AI drafts syllabus, COs, mappings and session plans for your review.',
      'Ready-made lab and classroom activities for every session.',
      'Paperless evaluation with CO attainment worked out for you.',
    ],
  },
  {
    name: 'Students',
    headline: 'Learn by doing, from any device.',
    points: [
      'Code on the go and attend labs from anywhere.',
      'Real-time jobs matched to your skills, with a plan to close each gap.',
      'See which outcomes you have met and which need practice.',
    ],
  },
  {
    name: 'HOD',
    headline: 'See the whole department at a glance.',
    points: [
      'Track syllabus coverage and session plans across courses.',
      'Review CO–PO mappings before they are final.',
      'Gap reports to take to the Board of Studies.',
    ],
  },
  {
    name: 'Dean',
    headline: 'Compare programmes on the same measures.',
    points: [
      'Attainment and engagement trends across departments.',
      'Early alerts where courses fall behind.',
      'Documentation ready for accreditation.',
    ],
  },
  {
    name: 'CoE',
    headline: 'Exams without the paper chase.',
    points: [
      'Schedule exams across the institution.',
      'Paperless conduct and evaluation.',
      'Results stored with full audit trails.',
    ],
  },
  {
    name: 'VC',
    headline: 'An institution-wide view in one dashboard.',
    points: [
      'Outcome attainment across every programme.',
      'AI summaries of where attention is needed.',
      'Progress towards institutional goals.',
    ],
  },
  {
    name: 'BoS',
    headline: 'Curriculum decisions backed by evidence.',
    points: [
      'Gap analysis between courses and institutional outcomes.',
      'AI-suggested revisions with reasons.',
      'A record of every change and why it was made.',
    ],
  },
] as const;

const LIFECYCLE = [
  { n: '01', t: 'Creation', d: 'Syllabus, COs, CO–PO maps, session plans and question banks drafted by AI.' },
  { n: '02', t: 'Delivery', d: 'Activity-based classes in person, or live online on the built-in meet.' },
  { n: '03', t: 'Moderation', d: 'HODs and moderators review AI drafts and papers before release.' },
  { n: '04', t: 'Evaluation', d: 'Digital evaluation with rubric-based scoring and CO attainment.' },
  { n: '05', t: 'Documentation', d: 'Evidence and reports compiled automatically, ready for audits.' },
] as const;

const TOPICS = [
  { label: 'Book a demo', subject: 'XeIO demo request' },
  { label: 'Pricing and plans', subject: 'XeIO pricing and plans' },
  { label: 'Institution partnership', subject: 'XeIO institution partnership' },
  { label: 'Product support', subject: 'XeIO product support' },
  { label: 'Other query', subject: 'XeIO query' },
] as const;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string>,
  children?: Array<Node | string | null | undefined>,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, v);
    }
  }
  if (children) {
    for (const c of children) {
      if (c == null) continue;
      node.append(typeof c === 'string' ? document.createTextNode(c) : c);
    }
  }
  return node;
}

export function mountLanding(root: HTMLElement): void {
  // Redirect authenticated users cleanly straight to their portal
  void supabase.auth.getSession().then(({ data }) => {
    if (data.session) {
      window.location.replace('/app');
    }
  });

  let theme = getInitialTheme();
  let lcIdx = 0;
  let stageIdx = 0;
  let demoIdx = 0;
  let jobIdx = 0;
  let phaseIdx = 0;
  let roleIdx = 0;
  let mailOpen = false;
  let topicIdx = 0;
  let sendState: { busy: boolean; msg: string | null; ok: boolean; mailtoFallback?: string } = {
    busy: false,
    msg: null,
    ok: false,
  };

  const mailDraft: {
    subject: string;
    name: string;
    inst: string;
    email: string;
    msg: string;
  } = {
    subject: TOPICS[0].subject,
    name: '',
    inst: '',
    email: '',
    msg: '',
  };

  const shell = el('div', { class: 'xl', 'data-theme': theme });
  root.replaceChildren(shell);

  // Orbit references
  const orbitChipNodes: HTMLElement[] = [];
  let orbitBoxEl: HTMLElement | null = null;
  let rafId = 0;

  function renderAll(): void {
    shell.setAttribute('data-theme', theme);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', theme === 'dark' ? '#0e1422' : '#ffffff');

    const fragments: HTMLElement[] = [];

    // Top rainbow stripe
    fragments.push(el('div', { class: 'xl-stripe', 'aria-hidden': 'true' }));

    // Navbar
    const themeBtn = el('button', {
      type: 'button',
      class: 'xl-theme-btn',
      'aria-label': theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode',
    }, [theme === 'dark' ? '☀' : '☾']);
    themeBtn.addEventListener('click', () => {
      theme = theme === 'dark' ? 'light' : 'dark';
      try {
        window.localStorage.setItem(THEME_KEY, theme);
      } catch {
        // Ignore storage restrictions
      }
      renderAll();
    });

    const navDemoBtn = el('button', { type: 'button', class: 'xl-btn-primary xl-lift' }, ['Book a demo']);
    navDemoBtn.addEventListener('click', () => openMailModal(0));

    fragments.push(
      el('nav', { class: 'xl-nav', 'aria-label': 'Main navigation' }, [
        el('a', { href: '#top', class: 'xl-brand', 'aria-label': 'XeIO by Elzeo' }, [
          el('img', { class: 'lg-l xl-brand-logo', src: '/assets/img/elzeo-logo-light.webp', alt: 'Elzeo', height: '30' }),
          el('img', { class: 'lg-d xl-brand-logo', src: '/assets/img/elzeo-logo-dark.webp', alt: 'Elzeo', height: '30' }),
          el('span', { class: 'xl-brand-sep', 'aria-hidden': 'true' }),
          el('span', { class: 'xl-wordmark' }, ['Xe', el('span', {}, ['IO'])]),
        ]),
        el('div', { class: 'xl-nav-links' }, [
          el('a', { href: '#platform' }, ['Platform']),
          el('a', { href: '#workflow' }, ['Workflow']),
          el('a', { href: '#copilot' }, ['AI assistant']),
          el('a', { href: '/placements.html' }, ['Placements']),
          el('a', { href: '/pricing.html' }, ['Pricing']),
        ]),
        el('div', { class: 'xl-nav-actions' }, [
          themeBtn,
          el('a', { href: '/signin', class: 'xl-signin-link' }, ['Sign in']),
          navDemoBtn,
        ]),
      ]),
    );

    // Main content wrapper
    const main = el('main', { id: 'main' });

    // Hero Section
    const heroDemoBtn = el('button', { type: 'button', class: 'xl-btn-primary xl-btn-lg xl-lift' }, ['Yes, book a demo']);
    heroDemoBtn.addEventListener('click', () => openMailModal(0));

    const orbitBox = el('div', { class: 'xl-orbit-wrap', 'aria-hidden': 'true' });
    orbitBoxEl = orbitBox;
    orbitBox.innerHTML = [
      '<svg class="xl-orbit-svg" viewBox="0 0 560 540" preserveAspectRatio="xMidYMid meet">',
      '<defs><linearGradient id="xlArc" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#0a5ad4" stop-opacity="0"/><stop offset=".5" stop-color="#00aee8"/><stop offset="1" stop-color="#0a5ad4"/></linearGradient>',
      '<radialGradient id="xlHalo" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#00aee8" stop-opacity=".16"/><stop offset="1" stop-color="#00aee8" stop-opacity="0"/></radialGradient></defs>',
      '<ellipse cx="280" cy="270" rx="200" ry="200" fill="url(#xlHalo)"/>',
      '<g transform="rotate(-14 280 270)">',
      '<ellipse cx="280" cy="270" rx="250" ry="92" fill="none" stroke="var(--line)" stroke-width="1.2"/>',
      '<ellipse cx="280" cy="270" rx="250" ry="92" fill="none" stroke="url(#xlArc)" stroke-width="2.4" stroke-linecap="round" class="xl-orbit-arc1"/>',
      '<ellipse cx="280" cy="270" rx="168" ry="60" fill="none" stroke="var(--line)" stroke-width="1.2" stroke-dasharray="3 7"/>',
      '<ellipse cx="280" cy="270" rx="168" ry="60" fill="none" stroke="url(#xlArc)" stroke-width="2" stroke-linecap="round" class="xl-orbit-arc2"/>',
      '</g></svg>',
    ].join('');

    const core = el('div', { class: 'xl-orbit-core' }, [
      el('div', { class: 'xl-orbit-mark' }, [
        el('img', { class: 'lg-l', src: '/assets/img/elzeo-mark-light.webp', alt: '' }),
        el('img', { class: 'lg-d', src: '/assets/img/elzeo-mark-dark.webp', alt: '' }),
      ]),
      el('div', { class: 'xl-orbit-shadow' }),
    ]);
    orbitBox.append(core);

    const chipDefs = [
      ['Syllabus & COs', 'S', 'xl-chip-blue'],
      ['Lab IDE 24×7', '</>', 'xl-chip-night'],
      ['Placement portal', '↗', 'xl-chip-purple'],
      ['Digital evaluation', '✓', 'xl-chip-teal'],
      ['Live classes', '▶', 'xl-chip-sky'],
      ['Evidence & reports', '≡', 'xl-chip-blue'],
    ] as const;

    orbitChipNodes.length = 0;
    for (const [label, ico, cls] of chipDefs) {
      const chip = el('span', { class: 'xl-chip-orb' }, [
        el('span', { class: `xl-chip-ico ${cls}` }, [ico]),
        label,
      ]);
      orbitChipNodes.push(chip);
      orbitBox.append(chip);
    }

    orbitBox.append(
      el('div', { class: 'xl-float-card xl-float-top' }, [
        el('span', { class: 'xl-dot-ok' }),
        el('span', { class: 'xl-float-meta' }, [
          el('span', { class: 'xl-float-title' }, ['CO–PO map drafted']),
          el('span', { class: 'xl-float-sub' }, ['Waiting for HOD approval']),
        ]),
      ]),
      el('div', { class: 'xl-float-card xl-float-bot' }, [
        el('span', { class: 'xl-ai-badge' }, ['AI']),
        el('span', { class: 'xl-float-meta' }, [
          el('span', { class: 'xl-float-title' }, ['Lab IDE open 24×7']),
          el('span', { class: 'xl-float-sub' }, ['Attendance from engagement']),
        ]),
      ]),
    );

    main.append(
      el('header', { id: 'top', class: 'xl-hero' }, [
        el('div', { class: 'xl-hero-copy' }, [
          el('span', { class: 'xl-pill-badge' }, [
            el('span', { class: 'xl-pill-tag' }, ['XeIO']),
            'The AI-assisted LMS for institutions',
          ]),
          el('h1', { class: 'xl-h1' }, [
            'Are you ready to upgrade to an ',
            el('span', { class: 'xl-h1-mark' }, ['AI-enabled campus?']),
          ]),
          el('p', { class: 'xl-hero-lead' }, [
            'XeIO takes every course from syllabus to Board of Studies with AI at each step: creation, delivery, moderation, evaluation and documentation. Faculty approve. Students and teachers get back to learning.',
          ]),
          el('div', { class: 'xl-hero-ctas' }, [
            heroDemoBtn,
            el('a', { href: '#platform', class: 'xl-btn-ghost xl-ghost' }, ['Explore the platform']),
          ]),
        ]),
        orbitBox,
      ]),
    );

    // Marquee
    const mqWords = [
      'Syllabus design', 'Course outcomes', 'CO–PO mapping', 'Session planning',
      'Engagement activities', 'Paperless exams', 'Proctored labs', 'AI insights',
      'BoS gap analysis', 'Placement portal', 'Code on the go', 'Digital documentation',
    ];
    const mqTrack = el('div', { class: 'xl-marquee-track' });
    for (const w of [...mqWords, ...mqWords]) {
      mqTrack.append(
        el('span', { class: 'xl-marquee-item' }, [w, el('span', { class: 'xl-marquee-dot' })]),
      );
    }
    main.append(el('div', { class: 'xl-marquee-wrap', 'aria-hidden': 'true' }, [mqTrack]));

    // Platform Lifecycle + Bento + Product Screenshots
    const lcGrid = el('div', { class: 'xl-lifecycle' }, [el('span', { class: 'xl-lc-track', 'aria-hidden': 'true' })]);
    LIFECYCLE.forEach((item, idx) => {
      const btn = el('button', {
        type: 'button',
        class: 'xl-lc-btn',
        'aria-pressed': String(idx === lcIdx),
      }, [
        el('span', { class: 'xl-lc-dot' }, [item.n]),
        el('span', { class: 'xl-lc-title' }, [item.t]),
        el('span', { class: 'xl-lc-desc' }, [item.d]),
      ]);
      btn.addEventListener('click', () => {
        lcIdx = idx;
        renderAll();
      });
      lcGrid.append(btn);
    });

    const bento = el('div', { class: 'xl-bento' }, [
      el('article', { class: 'xl-tile xl-span-7 xl-tile-night' }, [
        el('span', { class: 'xl-kicker' }, ['24×7 lab IDEs']),
        el('h3', {}, ['Labs without lab rooms.']),
        el('p', {}, ['Browser-based IDEs replace physical lab infrastructure. Students practise any time, from anywhere, and faculty see every attempt.']),
        el('div', { class: 'xl-code-box' }, [
          '#include <stdio.h>\nint main() { printf("Hello, lab\\n"); return 0; }',
          el('div', {}, ['▶ Run · ✓ 3 of 3 tests passed']),
        ]),
      ]),
      el('article', { class: 'xl-tile xl-span-5 xl-tile-tint' }, [
        el('span', { class: 'xl-kicker' }, ['Go-on-Code']),
        el('h3', {}, ['Code on the go.']),
        el('p', {}, ['Write, run and submit from a phone, between classes or on the bus. Six languages: C, C++, Java, Python, Rust and Go.']),
      ]),
      el('article', { class: 'xl-tile xl-span-4' }, [
        el('span', { class: 'xl-kicker' }, ['Activity-based classroom']),
        el('h3', {}, ['Every session has something to do.']),
        el('p', {}, ['Live quizzes, flashcards, word clouds, coding challenges, case studies and class tests matched to each outcome.']),
      ]),
      el('article', { class: 'xl-tile xl-span-4' }, [
        el('span', { class: 'xl-kicker' }, ['Online script evaluator']),
        el('h3', {}, ['Annotate & grade on screen.']),
        el('p', {}, ['Evaluate PDF scripts with zoom, pen/highlighter annotations, AI plagiarism checks, and instant CO attainment updates.']),
      ]),
      el('article', { class: 'xl-tile xl-span-4' }, [
        el('span', { class: 'xl-kicker' }, ['Placement portal']),
        el('h3', {}, ['From skill gap to job offer.']),
        el('p', {}, ['Live jobs, company career feeds, skill matching, and an AI plan for before and after applying.']),
        el('a', { href: '/placements.html' }, ['Explore CareerSpot →']),
      ]),
      el('article', { class: 'xl-tile xl-span-12' }, [
        el('span', { class: 'xl-kicker' }, ['Paperless evidence and reports']),
        el('h3', {}, ['Every document an audit asks for, already compiled.']),
        el('p', {}, ['14-section NBA/NAAC course files, attendance registers, question papers, online evaluations and attainment reports are generated as teaching happens.']),
      ]),
    ]);

    const shots = el('div', { class: 'xl-shots-grid' }, [
      el('figure', { class: 'xl-shot-card' }, [
        el('img', { src: '/landing/faculty-live.webp', alt: 'Faculty workspace monitoring live student lab progress and attendance', loading: 'lazy', width: '1400', height: '875' }),
        el('figcaption', {}, ['Faculty workspace · Live lab progress & engagement']),
      ]),
      el('figure', { class: 'xl-shot-card' }, [
        el('img', { src: '/landing/student-ide.webp', alt: 'Student six-language browser IDE with visible and hidden tests', loading: 'lazy', width: '1400', height: '875' }),
        el('figcaption', {}, ['Student lab IDE · Visible & hidden automated test runner']),
      ]),
      el('figure', { class: 'xl-shot-card' }, [
        el('img', { src: '/landing/attainment.webp', alt: 'CO attainment bars, distribution curves, and learner analytics', loading: 'lazy', width: '1400', height: '875' }),
        el('figcaption', {}, ['NBA / NAAC course file · Attainment & learner analytics']),
      ]),
    ]);

    main.append(
      el('section', { id: 'platform', class: 'xl-section' }, [
        el('span', { class: 'xl-kicker' }, ['One platform, the whole course']),
        el('h2', { class: 'xl-h2' }, [
          'Complete AI-assisted course ',
          el('span', { class: 'xl-h2-accent' }, ['creation, delivery, moderation, evaluation and documentation.']),
        ]),
        lcGrid,
        bento,
        shots,
      ]),
    );

    // Workflow 8 Stages
    const stageList = el('div', { class: 'xl-stage-list', role: 'tablist', 'aria-label': 'Workflow stages' });
    STAGES.forEach((st, idx) => {
      const b = el('button', {
        type: 'button',
        role: 'tab',
        class: 'xl-stage-btn',
        'aria-selected': String(idx === stageIdx),
      }, [`0${idx + 1} · ${st.title}`]);
      b.addEventListener('click', () => {
        stageIdx = idx;
        renderAll();
      });
      stageList.append(b);
    });

    const curStage = STAGES[stageIdx] ?? STAGES[0];
    const prevStageBtn = el('button', { type: 'button', class: 'xl-role-pill', 'aria-label': 'Previous stage' }, ['← Previous']);
    prevStageBtn.addEventListener('click', () => {
      stageIdx = (stageIdx + STAGES.length - 1) % STAGES.length;
      renderAll();
    });
    const nextStageBtn = el('button', { type: 'button', class: 'xl-role-pill', 'aria-label': 'Next stage' }, ['Next →']);
    nextStageBtn.addEventListener('click', () => {
      stageIdx = (stageIdx + 1) % STAGES.length;
      renderAll();
    });

    const stagePanel = el('div', { class: 'xl-stage-panel' }, [
      el('div', {}, [
        el('span', { class: 'xl-pill-tag' }, [`Stage 0${stageIdx + 1} of 08`]),
        ' · ',
        el('span', { class: 'xl-float-sub' }, [curStage.who]),
      ]),
      el('h3', { class: 'xl-h2' }, [curStage.title]),
      el('p', { class: 'xl-hero-lead' }, [curStage.body]),
      el('div', { class: 'xl-stage-split' }, [
        el('div', { class: 'xl-box-ai' }, [
          el('div', { class: 'xl-kicker' }, ['AI prepares']),
          el('p', {}, [curStage.ai]),
        ]),
        el('div', { class: 'xl-box-you' }, [
          el('div', { class: 'xl-float-title' }, ['You decide']),
          el('p', {}, [curStage.you]),
        ]),
      ]),
      el('div', { class: 'xl-nav-actions' }, [prevStageBtn, nextStageBtn]),
    ]);

    main.append(
      el('section', { id: 'workflow', class: 'xl-section' }, [
        el('span', { class: 'xl-kicker' }, ['The academic workflow']),
        el('h2', { class: 'xl-h2' }, ['Eight stages. One assistant across all of them.']),
        el('div', { class: 'xl-workflow' }, [stageList, stagePanel]),
      ]),
    );

    // Interactive AI Assistant Demo
    const curDemo = DEMOS[demoIdx] ?? DEMOS[0];
    const demoTabs = el('div', { class: 'xl-demo-tabs', role: 'tablist', 'aria-label': 'Assist demo steps' });
    DEMOS.forEach((d, idx) => {
      const tb = el('button', {
        type: 'button',
        role: 'tab',
        class: 'xl-tab-btn',
        'aria-selected': String(idx === demoIdx),
      }, [d.tab]);
      tb.addEventListener('click', () => {
        demoIdx = idx;
        renderAll();
      });
      demoTabs.append(tb);
    });

    const demoLines = curDemo.lines.map((l) =>
      el('div', { class: 'xl-demo-line' }, [
        el('span', {}, [l.k]),
        el('strong', { class: 'xl-kicker' }, [l.v]),
      ]),
    );

    main.append(
      el('section', { id: 'copilot', class: 'xl-band' }, [
        el('div', { class: 'xl-section' }, [
          el('div', { class: 'xl-copilot-grid' }, [
            el('div', { class: 'xl-hero-copy' }, [
              el('span', { class: 'xl-kicker' }, ['The AI assistant at work']),
              el('h2', { class: 'xl-h2' }, ['Ask in plain words. Get a draft in seconds.']),
              el('p', { class: 'xl-hero-lead' }, ['Sample view · Every draft lands as a proposal. Nothing goes live until a faculty member edits and approves it.']),
            ]),
            el('div', { class: 'xl-demo-card' }, [
              demoTabs,
              el('div', { class: 'xl-demo-body' }, [
                el('div', {}, [el('strong', {}, ['You: ']), curDemo.prompt]),
                el('div', { class: 'xl-float-sub' }, [el('strong', { class: 'xl-kicker' }, ['XeIO: ']), curDemo.status]),
                ...demoLines,
                el('div', { class: 'xl-float-sub' }, ['Draft · waiting for faculty approval']),
              ]),
            ]),
          ]),
        ]),
      ]),
    );

    // Dark Placement Portal Interactive Showcase
    const curJob = JOBS[jobIdx] ?? JOBS[0];
    const jobsListEl = el('div', { class: 'xl-jobs-list', role: 'tablist', 'aria-label': 'Sample matched roles' });
    JOBS.forEach((jb, idx) => {
      const jbBtn = el('button', {
        type: 'button',
        role: 'tab',
        class: 'xl-job-btn',
        'aria-selected': String(idx === jobIdx),
      }, [
        el('span', {}, [
          el('strong', {}, [jb.title]),
          el('br'),
          el('span', { class: 'xl-float-sub' }, [jb.meta]),
        ]),
        el('strong', {}, [`${jb.match}%`]),
      ]);
      jbBtn.addEventListener('click', () => {
        jobIdx = idx;
        renderAll();
      });
      jobsListEl.append(jbBtn);
    });

    const beforeBtn = el('button', {
      type: 'button',
      role: 'tab',
      class: 'xl-tab-btn',
      'aria-selected': String(phaseIdx === 0),
    }, ['Before you apply']);
    beforeBtn.addEventListener('click', () => {
      phaseIdx = 0;
      renderAll();
    });

    const afterBtn = el('button', {
      type: 'button',
      role: 'tab',
      class: 'xl-tab-btn',
      'aria-selected': String(phaseIdx === 1),
    }, ['After you apply']);
    afterBtn.addEventListener('click', () => {
      phaseIdx = 1;
      renderAll();
    });

    const planOl = el('ol', {});
    for (const step of phaseIdx === 0 ? curJob.before : curJob.after) {
      planOl.append(el('li', {}, [step]));
    }

    const jobPanel = el('div', { class: 'xl-job-panel' }, [
      el('div', { class: 'xl-nav-actions' }, [
        el('h3', { class: 'xl-h2' }, [curJob.title]),
        el('span', { class: 'xl-pill-tag' }, [`${curJob.match}% match`]),
      ]),
      el('div', { class: 'xl-stage-split' }, [
        el('div', {}, [
          el('div', { class: 'xl-float-sub' }, ['Skills you have']),
          el('div', { class: 'xl-role-tabs' }, curJob.have.map((s) => el('span', { class: 'xl-skill-pill-ok' }, [`✓ ${s}`]))),
        ]),
        el('div', {}, [
          el('div', { class: 'xl-float-sub' }, ['Gaps XeIO found']),
          el('div', { class: 'xl-role-tabs' }, curJob.gaps.map((g) => el('span', { class: 'xl-skill-pill-gap' }, [`+ ${g}`]))),
        ]),
      ]),
      el('div', { class: 'xl-role-tabs', role: 'tablist' }, [beforeBtn, afterBtn]),
      planOl,
    ]);

    main.append(
      el('section', { id: 'placements', class: 'xl-section' }, [
        el('div', { class: 'xl-placements-card' }, [
          el('div', {}, [
            el('span', { class: 'xl-kicker' }, ['Placement portal · Sample view (final-year CSE student)']),
            el('h2', { class: 'xl-h2' }, ['Know exactly what stands between you and the job.']),
            el('p', { class: 'xl-hero-lead' }, ['Students see real-time openings matched to their skills, then follow tailored pre-apply and post-apply plans.']),
          ]),
          el('div', { class: 'xl-jobs-grid' }, [jobsListEl, jobPanel]),
          el('div', {}, [
            el('a', { href: '/placements.html', class: 'xl-btn-primary xl-lift' }, ['Explore full CareerSpot guide →']),
          ]),
        ]),
      ]),
    );

    // Roles Switcher
    const roleTabs = el('div', { class: 'xl-role-tabs', role: 'tablist', 'aria-label': 'Institutional roles' });
    ROLES.forEach((r, idx) => {
      const rb = el('button', {
        type: 'button',
        role: 'tab',
        class: 'xl-role-pill',
        'aria-selected': String(idx === roleIdx),
      }, [r.name]);
      rb.addEventListener('click', () => {
        roleIdx = idx;
        renderAll();
      });
      roleTabs.append(rb);
    });
    const curRole = ROLES[roleIdx] ?? ROLES[0];
    main.append(
      el('section', { id: 'roles', class: 'xl-section' }, [
        el('h2', { class: 'xl-h2' }, ['One sign-in. Each role sees only its own scope.']),
        el('div', { class: 'xl-stage-panel' }, [
          roleTabs,
          el('h3', {}, [curRole.headline]),
          el('ul', {}, curRole.points.map((pt) => el('li', {}, [pt]))),
        ]),
      ]),
    );

    // Closing Pilot CTA
    const pilotDemoBtn = el('button', { type: 'button', class: 'xl-btn-primary xl-btn-lg xl-lift' }, ['Book a demo']);
    pilotDemoBtn.addEventListener('click', () => openMailModal(0));
    const queryLinkBtn = el('button', { type: 'button', class: 'xl-role-pill' }, ['Write to connect@flyy4.com']);
    queryLinkBtn.addEventListener('click', () => openMailModal(4));

    main.append(
      el('section', { id: 'demo', class: 'xl-band' }, [
        el('div', { class: 'xl-section' }, [
          el('h2', { class: 'xl-h2' }, ['Bring XeIO to your institution.']),
          el('p', { class: 'xl-hero-lead' }, ['We set up a pilot with one department and walk your faculty through a full course cycle.']),
          el('div', { class: 'xl-hero-ctas' }, [
            pilotDemoBtn,
            el('a', { href: '/signin', class: 'xl-btn-ghost xl-ghost' }, ['Sign in to XeIO']),
            queryLinkBtn,
          ]),
        ]),
      ]),
    );

    fragments.push(main);

    // Footer
    fragments.push(
      el('footer', { class: 'xl-footer' }, [
        el('div', { class: 'xl-footer-in' }, [
          el('div', {}, [
            el('img', { class: 'lg-l', src: '/assets/img/elzeo-logo-tagline-light.webp', alt: 'Elzeo, Innovate | Transform', width: '200' }),
            el('img', { class: 'lg-d', src: '/assets/img/elzeo-logo-tagline-dark.webp', alt: 'Elzeo, Innovate | Transform', width: '200' }),
            el('p', { class: 'xl-float-sub' }, ['XeIO is a product of Elzeo Future Technologies Pvt Ltd, India.']),
          ]),
          el('div', {}, [
            el('div', { class: 'xl-footer-links' }, [
              el('a', { href: '/placements.html' }, ['Placements']),
              el('a', { href: '/pricing.html' }, ['Pricing']),
              el('a', { href: '/privacy.html' }, ['Privacy']),
              el('a', { href: '/terms.html' }, ['Terms']),
              el('a', { href: 'mailto:connect@flyy4.com' }, ['connect@flyy4.com']),
            ]),
            el('p', { class: 'xl-float-sub' }, ['© 2026 Elzeo Future Technologies Pvt Ltd · Copyrighted and patented design and workflow']),
          ]),
        ]),
      ]),
    );

    // Contact Modal (ZeptoMail /api/contact + Mailto fallback)
    if (mailOpen) {
      const bg = el('button', { type: 'button', class: 'xl-modal-bg', 'aria-label': 'Close contact dialog' });
      bg.addEventListener('click', closeMailModal);

      const closeBtn = el('button', { type: 'button', class: 'xl-theme-btn', 'aria-label': 'Close' }, ['×']);
      closeBtn.addEventListener('click', closeMailModal);

      const topicRow = el('div', { class: 'xl-role-tabs' });
      TOPICS.forEach((tp, idx) => {
        const tb = el('button', {
          type: 'button',
          class: 'xl-role-pill',
          'aria-selected': String(idx === topicIdx),
        }, [tp.label]);
        tb.addEventListener('click', () => {
          topicIdx = idx;
          mailDraft.subject = tp.subject;
          renderAll();
        });
        topicRow.append(tb);
      });

      const subjInput = el('input', { class: 'xl-input', id: 'mSubject', value: mailDraft.subject, placeholder: 'Subject' });
      subjInput.addEventListener('input', () => { mailDraft.subject = subjInput.value; });

      const nameInput = el('input', { class: 'xl-input', id: 'mName', value: mailDraft.name, placeholder: 'Your name', autocomplete: 'name' });
      nameInput.addEventListener('input', () => { mailDraft.name = nameInput.value; });

      const instInput = el('input', { class: 'xl-input', id: 'mInst', value: mailDraft.inst, placeholder: 'Institution', autocomplete: 'organization' });
      instInput.addEventListener('input', () => { mailDraft.inst = instInput.value; });

      const emailInput = el('input', { class: 'xl-input', id: 'mEmail', type: 'email', value: mailDraft.email, placeholder: 'you@institution.edu', autocomplete: 'email' });
      emailInput.addEventListener('input', () => { mailDraft.email = emailInput.value; });

      const msgInput = el('textarea', { class: 'xl-textarea', id: 'mMsg', rows: '4', placeholder: 'Tell us about your institution and what you would like to see.' });
      msgInput.value = mailDraft.msg;
      msgInput.addEventListener('input', () => { mailDraft.msg = msgInput.value; });

      const submitBtn = el('button', {
        type: 'button',
        class: 'xl-btn-primary xl-lift',
        ...(sendState.busy ? { disabled: 'true' } : {}),
      }, [sendState.busy ? 'Sending…' : 'Send inquiry']);
      submitBtn.addEventListener('click', () => void submitContactForm());

      const bodyChildren: Array<HTMLElement | string> = [
        el('div', { class: 'xl-nav-actions' }, [
          el('div', {}, [
            el('h2', { id: 'mailTitle' }, ['Write to the XeIO team']),
            el('p', { class: 'xl-float-sub' }, ['We reply within one working day.']),
          ]),
          closeBtn,
        ]),
        el('label', {}, ['Topic']),
        topicRow,
        el('label', { for: 'mSubject' }, ['Subject']),
        subjInput,
        el('div', { class: 'xl-stage-split' }, [
          el('div', {}, [el('label', { for: 'mName' }, ['Your name']), nameInput]),
          el('div', {}, [el('label', { for: 'mInst' }, ['Institution']), instInput]),
        ]),
        el('label', { for: 'mEmail' }, ['Reply email']),
        emailInput,
        el('label', { for: 'mMsg' }, ['Message']),
        msgInput,
      ];

      if (sendState.msg) {
        bodyChildren.push(
          el('div', { role: 'status' }, [
            sendState.msg,
            sendState.mailtoFallback
              ? el('a', { href: sendState.mailtoFallback }, [' Open mail app instead'])
              : null,
          ]),
        );
      }

      bodyChildren.push(
        el('div', { class: 'xl-nav-actions' }, [
          el('span', { class: 'xl-float-sub' }, ['Data is stored in India under DPDP 2023 and never sold.']),
          submitBtn,
        ]),
      );

      fragments.push(
        el('div', { class: 'xl-modal-wrap' }, [
          bg,
          el('div', { class: 'xl-modal-card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'mailTitle' }, [
            el('div', { class: 'xl-stripe' }),
            el('div', { class: 'xl-modal-body' }, bodyChildren),
          ]),
        ]),
      );
    }

    shell.replaceChildren(...fragments);
    if (orbitBoxEl) startOrbitAnimation(orbitBoxEl);
  }

  function openMailModal(ti: number): void {
    topicIdx = ti;
    mailDraft.subject = TOPICS[ti]?.subject ?? TOPICS[0].subject;
    sendState = { busy: false, msg: null, ok: false };
    mailOpen = true;
    renderAll();
  }

  function closeMailModal(): void {
    mailOpen = false;
    renderAll();
  }

  function buildMailtoHref(): string {
    const body = `${mailDraft.msg}\n\nName: ${mailDraft.name}\nInstitution: ${mailDraft.inst}\nEmail: ${mailDraft.email}`.trim();
    return `mailto:connect@flyy4.com?subject=${encodeURIComponent(mailDraft.subject || 'XeIO query')}&body=${encodeURIComponent(body)}`;
  }

  async function submitContactForm(): Promise<void> {
    if (!mailDraft.msg.trim() && !mailDraft.name.trim() && !mailDraft.inst.trim()) {
      sendState = { busy: false, msg: 'Please enter your name, institution, or message before sending.', ok: false };
      renderAll();
      return;
    }
    sendState = { busy: true, msg: null, ok: false };
    renderAll();

    const mailto = buildMailtoHref();
    try {
      const resp = await fetch('/api/contact', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          topic: TOPICS[topicIdx]?.label ?? 'General',
          subject: mailDraft.subject,
          name: mailDraft.name,
          inst: mailDraft.inst,
          email: mailDraft.email,
          msg: mailDraft.msg,
        }),
      });
      const data = (await resp.json().catch(() => null)) as { ok?: boolean; sent?: boolean; fallback?: string } | null;
      if (resp.ok && data?.sent) {
        sendState = {
          busy: false,
          msg: 'Sent to connect@flyy4.com — we reply within one working day.',
          ok: true,
        };
      } else {
        window.location.href = mailto;
        sendState = {
          busy: false,
          msg: 'Prepared in your mail app (connect@flyy4.com).',
          ok: true,
          mailtoFallback: mailto,
        };
      }
    } catch {
      window.location.href = mailto;
      sendState = {
        busy: false,
        msg: 'Prepared in your mail app (connect@flyy4.com).',
        ok: true,
        mailtoFallback: mailto,
      };
    }
    renderAll();
  }

  function startOrbitAnimation(box: HTMLElement): void {
    cancelAnimationFrame(rafId);
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const tilt = (-14 * Math.PI) / 180;
    const ct = Math.cos(tilt);
    const st = Math.sin(tilt);
    const spec = [
      { ring: 0, a: 0.2 },
      { ring: 0, a: 2.3 },
      { ring: 0, a: 4.4 },
      { ring: 1, a: 1.1 },
      { ring: 1, a: 3.2 },
      { ring: 1, a: 5.3 },
    ];
    const rings = [
      [250, 92, 0.16],
      [168, 60, -0.24],
    ] as const;

    let elapsed = 0;
    let last = 0;
    let w = box.clientWidth || 560;
    let h = box.clientHeight || 520;
    let frame = 0;

    const place = (sec: number) => {
      if (++frame % 30 === 1) {
        w = box.clientWidth || 560;
        h = box.clientHeight || 520;
      }
      const k = Math.min(w / 560, h / 520);
      const cx = w / 2;
      const cy = h / 2;
      spec.forEach((s, i) => {
        const node = orbitChipNodes.at(i);
        if (!node) return;
        const r = rings.at(s.ring);
        if (!r) return;
        const th = s.a + sec * r[2];
        const ex = r[0] * Math.cos(th);
        const ey = r[1] * Math.sin(th);
        const x = cx + (ex * ct - ey * st) * k;
        const y = cy + (ex * st + ey * ct) * k;
        const depth = Math.sin(th);
        const sc = 0.82 + (0.18 * (depth + 1)) / 2;
        node.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%) scale(${sc.toFixed(3)})`;
        node.style.opacity = (0.48 + (0.52 * (depth + 1)) / 2).toFixed(2);
        node.style.zIndex = depth > 0 ? '3' : '1';
      });
    };

    if (reduced) {
      place(0);
      return;
    }

    const step = (now: number) => {
      if (!last) last = now;
      elapsed += Math.min(0.05, (now - last) / 1000);
      last = now;
      place(elapsed);
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
  }

  renderAll();
}
