/**
 * SAMPLE DATA — NOT CONNECTED TO ANY BACKEND.
 * Titles, authors and DOIs below are fictional and exist only to demonstrate the UI.
 * Replace `client.ts` with real REST calls; the types in `@/types` are the contract.
 */
import type {
  Direction, Evidence, Gap, MatrixCell, MatrixFieldKey, Paper, PaperAnalysis,
  ProjectBundle, ProjectSummary, StageState,
} from '@/types'

const stages = (s: StageState['status'][]): StageState[] => {
  const ids = ['idea', 'clarify', 'literature', 'understand', 'gaps', 'validate', 'direction'] as const
  return ids.map((id, i) => ({ id, status: s[i] }))
}

export const papers: Paper[] = [
  {
    id: 'p1', title: 'LLM Tutors for Introductory Programming: A Controlled Classroom Study',
    authors: ['A. Marlowe', 'T. Nguyen', 'R. Okafor'], year: 2024, venue: 'Sample Journal of CS Education',
    doi: '10.0000/sample.001', url: 'https://example.org/sample/p1', citations: 41, relevance: 94,
    abstract: 'We evaluate a chat-based LLM tutor in a first-year Python course (n = 212) across one semester. Students with tutor access completed more exercises and scored higher on the final exam than a control group. Gains were concentrated among students with prior exposure to programming.',
    level: 'full_text', selection: 'selected', readStatus: 'read', tags: ['LLM tutor', 'undergraduate', 'RCT'],
  },
  {
    id: 'p2', title: 'Hint Generation with Large Language Models for Novice Debugging',
    authors: ['S. Haddad', 'L. Chen'], year: 2023, venue: 'Sample Proceedings on Learning at Scale',
    doi: '10.0000/sample.002', url: 'https://example.org/sample/p2', citations: 77, relevance: 91,
    abstract: 'We study automatically generated hints for compilation and logic errors. A think-aloud study with 24 novices shows hints reduce time-to-fix, but 18% of hints contained misleading suggestions.',
    level: 'full_text', selection: 'selected', readStatus: 'reading', tags: ['hints', 'debugging'],
  },
  {
    id: 'p3', title: 'Does AI Assistance Undermine Learning? Evidence from Programming Assignments',
    authors: ['P. Ivanova', 'M. Suarez', 'K. Tanaka'], year: 2024, venue: 'Sample Computing Education Review',
    doi: '10.0000/sample.003', url: 'https://example.org/sample/p3', citations: 58, relevance: 89,
    abstract: 'A quasi-experimental analysis (n = 340) comparing assignments completed with and without AI code assistants. Assisted students scored higher on assignments but showed no improvement, and in some cohorts lower scores, on unassisted follow-up quizzes.',
    level: 'full_text', selection: 'selected', readStatus: 'unread', tags: ['over-reliance', 'quasi-experiment'],
  },
  {
    id: 'p4', title: 'Guardrailed Code Assistants and Student Self-Regulation',
    authors: ['J. Whitfield', 'D. Osei'], year: 2025, venue: 'Sample Journal of Learning Technologies',
    doi: '10.0000/sample.004', url: 'https://example.org/sample/p4', citations: 12, relevance: 86,
    abstract: 'We deploy an assistant that withholds full solutions and asks guiding questions. Survey and log data from 96 students suggest higher self-reported planning behaviour; objective learning outcomes were not measured.',
    level: 'abstract_only', selection: 'selected', readStatus: 'unread', tags: ['guardrails', 'self-regulation'],
  },
  {
    id: 'p5', title: 'Perceptions of Generative AI Among Secondary School Coding Learners',
    authors: ['E. Rahman', 'C. Moreau'], year: 2024, venue: 'Sample Conference on Computing Education',
    doi: '10.0000/sample.005', url: 'https://example.org/sample/p5', citations: 9, relevance: 72,
    abstract: 'Interviews with 31 secondary-school students about generative AI in coding clubs. Students report high enthusiasm and uncertainty about when assistance is appropriate.',
    level: 'abstract_only', selection: 'selected', readStatus: 'unread', tags: ['secondary', 'qualitative'],
  },
  {
    id: 'p6', title: 'Automated Feedback on Programming Exercises: A Systematic Review (2015–2024)',
    authors: ['H. Lindqvist', 'N. Patel', 'B. Adeyemi'], year: 2024, venue: 'Sample Reviews in Educational Technology',
    doi: '10.0000/sample.006', url: 'https://example.org/sample/p6', citations: 133, relevance: 68,
    abstract: 'Reviews 118 studies of automated feedback. Most evaluate short-term task performance; few report delayed retention or transfer. Samples are dominated by university students in North America and Europe.',
    level: 'full_text', selection: 'selected', readStatus: 'read', tags: ['review', 'feedback'],
  },
  {
    id: 'p7', title: 'Replicating a Conversational Tutor Study in a Second Institution',
    authors: ['V. Koenig', 'Y. Abara'], year: 2025, venue: 'Sample Replication Letters',
    doi: '10.0000/sample.007', url: 'https://example.org/sample/p7', citations: 3, relevance: 64,
    abstract: 'A partial replication of a conversational tutor intervention with 88 students. Effects on exam scores were smaller than the original and not statistically significant.',
    level: 'metadata_only', selection: 'candidate', readStatus: 'unread', tags: ['replication'],
  },
  {
    id: 'p8', title: 'Large Language Model Tutors in Vietnamese Higher Education: A Pilot',
    authors: ['Q. Tran', 'M. Le'], year: 2025, venue: 'Sample Regional Education Symposium',
    doi: null, url: 'https://example.org/sample/p8', citations: 2, relevance: 61,
    abstract: 'A pilot (n = 45) using an LLM tutor in a Vietnamese university course. Reports engagement gains; no control group and no assessment of retention.',
    level: 'abstract_only', selection: 'candidate', readStatus: 'unread', tags: ['pilot', 'non-western'],
  },
  {
    id: 'p9', title: 'LLM Tutors for Introductory Programming (preprint)',
    authors: ['A. Marlowe', 'T. Nguyen', 'R. Okafor'], year: 2023, venue: 'Sample Preprint Server',
    doi: null, url: 'https://example.org/sample/p9', citations: 0, relevance: 94,
    abstract: 'Preprint version of the controlled classroom study.', level: 'metadata_only',
    selection: 'excluded', duplicateOf: 'p1', readStatus: 'unread', tags: [],
  },
]

const c = (value: string | null, evidenceId?: string): MatrixCell => ({ value, origin: 'extracted', evidenceId })
const analysis = (paperId: string, cells: Record<MatrixFieldKey, MatrixCell>): PaperAnalysis => ({
  paperId, cells, extractedAt: '2026-10-12T09:41:00Z',
})

export const analyses: PaperAnalysis[] = [
  analysis('p1', {
    problem: c('Whether an LLM tutor improves learning in intro programming'),
    objective: c('Compare exam performance with vs. without tutor access'),
    context: c('First-year Python course, one university, one semester'),
    sample: c('212 undergraduates', 'e1'),
    methodology: c('Randomised controlled trial', 'e1'),
    dataset: c('Course exercises and final exam (not public)'),
    metrics: c('Final exam score; exercises completed'),
    findings: c('Tutor group scored higher; gains concentrated in students with prior experience', 'e2'),
    limitations: c('Single institution; retention not measured', 'e3'),
    futureWork: c('Test whether gains persist', 'e3'),
  }),
  analysis('p2', {
    problem: c('Debugging support for novices'),
    objective: c('Assess LLM-generated hints for time-to-fix and hint quality'),
    context: c('Lab setting, think-aloud sessions'),
    sample: c('24 novice programmers'),
    methodology: c('Think-aloud user study'),
    dataset: c('Curated buggy programs'),
    metrics: c('Time-to-fix; hint correctness'),
    findings: c('Faster fixes; 18% of hints misleading', 'e4'),
    limitations: c('Small sample; curated tasks', 'e5'),
    futureWork: c(null),
  }),
  analysis('p3', {
    problem: c('Does AI assistance harm learning of programming'),
    objective: c('Compare assisted and unassisted follow-up performance'),
    context: c('Undergraduate programming assignments'),
    sample: c('340 students across 3 cohorts'),
    methodology: c('Quasi-experimental comparison', 'e6'),
    dataset: c('Assignment and quiz scores'),
    metrics: c('Assignment score; unassisted quiz score'),
    findings: c('Higher assignment scores; no gain or lower unassisted quiz scores', 'e6'),
    limitations: c('Non-random assignment; self-selected tool use', 'e7'),
    futureWork: c('Experimental designs with enforced conditions'),
  }),
  analysis('p4', {
    problem: c('Self-regulation when using AI assistants'),
    objective: c('Test whether guardrails promote planning behaviour'),
    context: c('University programming course'),
    sample: c('96 students'),
    methodology: c('Survey + interaction logs', 'e8'),
    dataset: c(null),
    metrics: c('Self-reported planning; log-based hint requests'),
    findings: c('Higher self-reported planning', 'e8'),
    limitations: c(null),
    futureWork: c(null),
  }),
  analysis('p5', {
    problem: c('Learner attitudes toward generative AI'),
    objective: c('Explore perceptions and appropriate-use beliefs'),
    context: c('Secondary-school coding clubs'),
    sample: c('31 secondary students'),
    methodology: c('Semi-structured interviews'),
    dataset: c(null),
    metrics: c(null),
    findings: c('High enthusiasm; uncertainty about appropriate use'),
    limitations: c(null),
    futureWork: c(null),
  }),
  analysis('p6', {
    problem: c('State of evidence on automated programming feedback'),
    objective: c('Synthesise outcomes, methods and populations'),
    context: c('118 studies, 2015–2024'),
    sample: c('Aggregate; mostly university students in N. America / Europe', 'e9'),
    methodology: c('Systematic review'),
    dataset: c(null),
    metrics: c('Task performance (most); retention (few)', 'e9'),
    findings: c('Short-term gains common; delayed retention rarely measured', 'e9'),
    limitations: c(null),
    futureWork: c('More retention and transfer studies; broader populations', 'e10'),
  }),
]

export const evidence: Evidence[] = [
  { id: 'e1', paperId: 'p1', quote: 'Participants were randomly assigned to a tutor or control condition (N = 212).', location: 'Methods §3.1', kind: 'method', verification: 'verified' },
  { id: 'e2', paperId: 'p1', quote: 'The benefit was largest for students who reported prior programming experience; novices showed a smaller, non-significant improvement.', location: 'Results §4.2', kind: 'finding', verification: 'verified' },
  { id: 'e3', paperId: 'p1', quote: 'We did not measure retention after the course ended, and all participants came from a single institution. Future work should test whether gains persist.', location: 'Limitations §6', kind: 'limitation', verification: 'verified' },
  { id: 'e4', paperId: 'p2', quote: 'Eighteen percent of generated hints contained a misleading or incorrect suggestion.', location: 'Results §5', kind: 'finding', verification: 'verified' },
  { id: 'e5', paperId: 'p2', quote: 'The sample is small and tasks were curated, which limits generalisability to real coursework.', location: 'Limitations §7', kind: 'limitation', verification: 'verified' },
  { id: 'e6', paperId: 'p3', quote: 'Students with access to AI assistants scored higher on assignments, but we found no improvement — and in two cohorts a decrease — on unassisted follow-up quizzes.', location: 'Results §4', kind: 'finding', verification: 'verified' },
  { id: 'e7', paperId: 'p3', quote: 'Because students chose whether to use the assistant, selection effects cannot be ruled out.', location: 'Threats to validity', kind: 'limitation', verification: 'verified' },
  { id: 'e8', paperId: 'p4', quote: 'Students using the guardrailed assistant reported more planning before coding. Objective learning outcomes were not measured.', kind: 'finding', verification: 'unverifiable' },
  { id: 'e9', paperId: 'p6', quote: 'Only 9 of 118 included studies assessed delayed retention, and 84% sampled university students in North America or Europe.', location: 'Results §4.3', kind: 'finding', verification: 'verified' },
  { id: 'e10', paperId: 'p6', quote: 'Future studies should examine retention, transfer, and learners outside Western higher education.', location: 'Discussion §6', kind: 'future_work', verification: 'verified' },
  { id: 'e11', paperId: 'p7', quote: 'Effects on exam scores were smaller than in the original study and did not reach significance.', kind: 'finding', verification: 'unchecked' },
  { id: 'e12', paperId: 'p8', quote: 'The pilot had no control group and did not assess retention.', kind: 'limitation', verification: 'unverifiable' },
]

export const gaps: Gap[] = [
  {
    id: 'g1', title: 'Delayed retention of learning with AI tutors is rarely measured',
    description: 'Studies of AI programming tutors mostly report short-term task or exam performance. Few measure whether benefits persist weeks after the intervention ends.',
    type: 'Evaluation / Outcome', status: 'evidence_supported',
    reasoning: 'Two independent sources (a controlled trial and a systematic review of 118 studies) state that retention is missing. A counter-search over 3 queries did not surface a study measuring delayed retention with an AI tutor in programming.',
    links: [
      { evidenceId: 'e3', relation: 'supporting', claimKind: 'explicit_limitation', explanation: 'Authors state retention was not measured.' },
      { evidenceId: 'e9', relation: 'supporting', claimKind: 'explicit_limitation', explanation: 'Only 9 of 118 studies assessed delayed retention.' },
      { evidenceId: 'e12', relation: 'supporting', claimKind: 'explicit_limitation', explanation: 'A regional pilot also lacks retention assessment.' },
      { evidenceId: 'e6', relation: 'contextual', claimKind: 'system_inference', explanation: 'Unassisted quizzes hint that assisted gains may not transfer; this is not a retention measure.' },
    ],
    relatedPaperIds: ['p1', 'p3', 'p6', 'p8'],
    checks: [
      { id: 'c1', label: 'Evidence addresses the claim', result: 'pass', detail: 'Quotes directly state retention was not measured.' },
      { id: 'c2', label: 'Sources identified', result: 'pass', detail: 'All 4 links resolve to stored quotes.' },
      { id: 'c3', label: 'No over-interpretation', result: 'pass', detail: 'Scoped to “AI tutors in programming”, not education broadly.' },
      { id: 'c4', label: 'Independent sources', result: 'warn', detail: 'The review (p6) may already include p1, so it is counted as fewer than 3 independent sources.' },
      { id: 'c5', label: 'Counter-evidence search', result: 'pass', detail: '3 queries, 41 results reviewed, none directly contradicting.' },
    ],
    counterSearches: [
      { query: 'AI tutor programming delayed retention follow-up test', source: 'OpenAlex', resultsReviewed: 18, relevantFound: 1, paperIds: ['p7'] },
      { query: 'LLM programming education long-term learning outcomes weeks after', source: 'OpenAlex', resultsReviewed: 14, relevantFound: 0, paperIds: [] },
      { query: 'ChatGPT novice programmers retention transfer unassisted', source: 'OpenAlex', resultsReviewed: 9, relevantFound: 0, paperIds: [] },
    ],
    knownLimitations: ['Only one scholarly source (OpenAlex) searched.', 'Full text unavailable for 3 of 8 papers.', 'Unpublished or non-English studies are not covered.'],
    questions: ['Do gains from an LLM tutor in an intro Python course persist 6 weeks after the tutor is removed?'],
    iterations: { used: 1, max: 3 }, updatedAt: '2026-10-12T10:22:00Z',
  },
  {
    id: 'g2', title: 'Tutor benefits for complete novices are unclear',
    description: 'One trial finds gains concentrated among students with prior experience, while a survey reports positive novice self-regulation. Results differ, and no study isolates true novices.',
    type: 'Population', status: 'needs_verification',
    reasoning: 'Findings differ across studies, but the studies also differ in design and measures. The system cannot yet tell a real subgroup effect from a measurement artifact.',
    links: [
      { evidenceId: 'e2', relation: 'supporting', claimKind: 'explicit_limitation', explanation: 'Novices showed a smaller, non-significant improvement.' },
      { evidenceId: 'e8', relation: 'contradicting', claimKind: 'system_inference', explanation: 'Positive self-regulation reported, but self-report only and with no novice breakdown.' },
      { evidenceId: 'e11', relation: 'contextual', claimKind: 'system_inference', explanation: 'Replication found smaller effects overall; subgroup unknown. Full text not read yet.' },
    ],
    relatedPaperIds: ['p1', 'p4', 'p7'],
    checks: [
      { id: 'c1', label: 'Evidence addresses the claim', result: 'warn', detail: 'Only one paper analyses novices separately.' },
      { id: 'c2', label: 'Sources identified', result: 'warn', detail: 'One link has no source location (abstract only).' },
      { id: 'c3', label: 'No over-interpretation', result: 'warn', detail: '“Novice” is defined differently by each study.' },
      { id: 'c4', label: 'Independent sources', result: 'fail', detail: 'Only 1 independent supporting source.' },
      { id: 'c5', label: 'Counter-evidence search', result: 'pending', detail: 'Run a targeted search for novice-only studies.' },
    ],
    counterSearches: [
      { query: 'LLM tutor novice vs experienced programmers differential effect', source: 'OpenAlex', resultsReviewed: 12, relevantFound: 1, paperIds: ['p7'] },
    ],
    knownLimitations: ['Definition of “novice” varies.', 'Evidence rests on a single trial.'],
    questions: ['Does the benefit of an LLM tutor differ between students with and without prior programming exposure?'],
    iterations: { used: 1, max: 3 }, updatedAt: '2026-10-12T10:31:00Z',
  },
  {
    id: 'g3', title: 'No controlled studies in Southeast Asian university settings',
    description: 'A review suggests most samples come from North America and Europe. One regional pilot exists, but it has no control group.',
    type: 'Context', status: 'needs_verification',
    verificationBrief: {
      claim: 'The retrieved papers do not identify a **controlled evaluation** of LLM programming tutors in Southeast Asian universities.',
      scope: {
        population: 'University students in Southeast Asia',
        context: 'Introductory programming courses',
        method: 'Controlled comparison of an LLM tutor with another form of instruction',
        outcome: 'Programming performance or retention',
      },
      assumptions: [
        { id: 'regional-coverage', statement: 'The **English-language search** may have missed locally published studies.' },
      ],
      refutationCriteria: [
        { questionId: 'c5', observation: 'A study in a Southeast Asian university includes a **control group** and reports **learning outcomes** for an LLM programming tutor.', effect: 'REFUTE', scopeMatch: 'Same population, intervention, and outcomes' },
      ],
    },
    reasoning: 'Most studies in the review are from North America or Europe. The Vietnamese pilot confirms that regional research exists, but it **has no control group**. The gap is limited to **controlled evaluations**.',
    links: [
      { evidenceId: 'e9', relation: 'supporting', claimKind: 'explicit_limitation', explanation: '84% of studies are from North America or Europe.' },
      { evidenceId: 'e10', relation: 'supporting', claimKind: 'explicit_limitation', explanation: 'Authors call for non-Western samples.' },
      { evidenceId: 'e12', relation: 'contradicting', claimKind: 'system_inference', explanation: 'A Vietnamese pilot exists, so a claim of **“no studies”** would be too strong.' },
    ],
    relatedPaperIds: ['p6', 'p8'],
    checks: [
      { id: 'c1', label: 'Check which **regional databases** and languages the review covered.', result: 'warn', detail: 'Support comes mostly from one review.' },
      { id: 'c5', label: 'Look for studies in **local-language venues** that report a **control group**.', result: 'warn', detail: 'Non-English literature not searched.' },
    ],
    counterSearches: [
      { query: 'LLM programming tutor Vietnam OR Thailand OR Indonesia university', source: 'OpenAlex', resultsReviewed: 11, relevantFound: 1, paperIds: ['p8'] },
    ],
    knownLimitations: ['The search used **English-language queries only**.', 'Search budget nearly used (2 of 3 rounds).'],
    questions: ['What do **controlled studies in Southeast Asian universities** report about the effects of LLM tutors on programming outcomes?'],
    iterations: { used: 2, max: 3 }, updatedAt: '2026-10-12T10:40:00Z',
  },
  {
    id: 'g4', title: 'No objective-outcome evaluation of guardrailed assistants',
    description: 'Guardrailed assistants were evaluated by self-report. A later search found work that appears to measure objective outcomes directly.',
    type: 'Evaluation / Outcome', status: 'refuted',
    reasoning: 'A counter-search found a replication-style study reporting exam outcomes for a conversational tutor with guardrail-like behaviour. This is only a partial match, but it is enough to withdraw the original claim as stated.',
    links: [
      { evidenceId: 'e8', relation: 'supporting', claimKind: 'explicit_limitation', explanation: 'Authors state objective outcomes were not measured.' },
      { evidenceId: 'e11', relation: 'contradicting', claimKind: 'system_inference', explanation: 'Reports exam-score effects for a comparable tutor (abstract-level match only).' },
    ],
    relatedPaperIds: ['p4', 'p7'],
    checks: [
      { id: 'c1', label: 'Evidence addresses the claim', result: 'pass', detail: 'Direct statement from the authors.' },
      { id: 'c2', label: 'Sources identified', result: 'pass', detail: 'Resolved.' },
      { id: 'c3', label: 'No over-interpretation', result: 'pass', detail: 'Claim matched the source wording.' },
      { id: 'c4', label: 'Independent sources', result: 'fail', detail: 'Single supporting source.' },
      { id: 'c5', label: 'Counter-evidence search', result: 'fail', detail: 'A partially matching study was found.' },
    ],
    counterSearches: [
      { query: 'guardrailed AI assistant programming objective learning outcomes quiz', source: 'OpenAlex', resultsReviewed: 16, relevantFound: 2, paperIds: ['p7'] },
    ],
    knownLimitations: ['The refuting study was matched on its abstract/metadata only.'],
    questions: [],
    iterations: { used: 1, max: 3 }, updatedAt: '2026-10-12T10:48:00Z',
  },
]

const sc = (value: number, rationale: string) => ({ value, rationale })

export const directions: Direction[] = [
  {
    id: 'd1', gapId: 'g1', rank: 1, selection: 'proposed',
    title: 'Does an LLM tutor’s benefit persist? A delayed-retention follow-up in intro Python',
    problemStatement: 'Short-term gains from AI tutors are documented; whether they persist after access is removed is largely unmeasured.',
    researchQuestion: 'Do learning gains from an LLM tutor in an introductory Python course persist six weeks after tutor access ends?',
    rationale: 'Backed by two explicit author statements and a review of 118 studies; the counter-search found no direct contradiction.',
    method: 'Two-arm controlled study with an unassisted retention test at 6 weeks, pre-registered.',
    resources: ['One course section (≥ 80 students)', 'Tutor access logs', 'Parallel-form retention quiz', 'Ethics approval'],
    contribution: 'Fills an evaluation gap on the persistence of AI-tutor benefits.',
    counterEvidence: ['A replication (p7) found smaller effects, so retention effects may also be small.'],
    uncertainties: ['Only one scholarly source searched.', 'Unpublished work may already address this.'],
    novelty: sc(4, 'No direct match in 41 reviewed results; scope limited to OpenAlex.'),
    feasibility: sc(4, 'Fits a single semester; needs course-instructor cooperation.'),
    impact: sc(4, 'Informs whether tutors build durable skill, a central policy question.'),
    feasibilityFactors: [
      { label: 'Data access', level: 'good', note: 'Own course data.' },
      { label: 'Method', level: 'good', note: 'Standard controlled design.' },
      { label: 'Time', level: 'ok', note: 'One semester + 6 weeks.' },
      { label: 'Cost', level: 'good', note: 'Low; API usage only.' },
      { label: 'Skills needed', level: 'ok', note: 'Experimental design, basic statistics.' },
      { label: 'Measurability', level: 'good', note: 'Quiz scores.' },
    ],
  },
  {
    id: 'd2', gapId: 'g2', rank: 2, selection: 'proposed',
    title: 'Who benefits? Prior-experience moderation of LLM tutor effects',
    problemStatement: 'Evidence on whether novices benefit as much as experienced students is conflicting and thin.',
    researchQuestion: 'Does prior programming exposure moderate the effect of an LLM tutor on exam performance?',
    rationale: 'Supported by one trial. Still “needs verification”: there is only one independent source.',
    method: 'Pre-registered moderation analysis using a baseline prior-experience measure.',
    resources: ['≥ 150 students for power', 'Validated prior-experience questionnaire'],
    contribution: 'Clarifies for whom tutors are effective.',
    counterEvidence: ['Survey data (p4) suggest novices also report benefits, though only through self-report.'],
    uncertainties: ['“Novice” definitions differ.', 'Evidence base is a single trial.'],
    novelty: sc(3, 'Related subgroup findings exist in p1.'),
    feasibility: sc(3, 'Needs a larger sample than a single section.'),
    impact: sc(4, 'Directly affects how tutors are deployed.'),
    feasibilityFactors: [
      { label: 'Data access', level: 'ok', note: 'Needs multiple sections.' },
      { label: 'Method', level: 'good', note: 'Moderation analysis.' },
      { label: 'Time', level: 'ok', note: 'One semester.' },
      { label: 'Cost', level: 'ok', note: 'Moderate.' },
      { label: 'Skills needed', level: 'risk', note: 'Needs a statistical power analysis.' },
      { label: 'Measurability', level: 'good', note: 'Exam scores.' },
    ],
  },
  {
    id: 'd3', gapId: 'g3', rank: 3, selection: 'proposed',
    title: 'Controlled evaluation of LLM tutors in Vietnamese university courses',
    problemStatement: 'Regional evidence is limited to a small pilot without a control group.',
    researchQuestion: 'Do controlled outcomes of an LLM tutor in a Vietnamese university course match those reported in Western samples?',
    rationale: 'Gap narrowed from “no studies” to “no controlled studies” after a contradicting pilot was found.',
    method: 'Quasi-experimental comparison across two course sections.',
    resources: ['Two sections', 'Vietnamese-language prompt evaluation', 'Ethics approval'],
    contribution: 'Extends findings to an under-represented context.',
    counterEvidence: ['A regional pilot (p8) already exists; only its design is limited.'],
    uncertainties: ['Non-English literature not searched.', 'Language effects may confound.'],
    novelty: sc(3, 'A pilot exists; the controlled design is the contribution.'),
    feasibility: sc(4, 'Local access to courses.'),
    impact: sc(3, 'Regional relevance; moderate generality.'),
    feasibilityFactors: [
      { label: 'Data access', level: 'good', note: 'Local institution.' },
      { label: 'Method', level: 'ok', note: 'Quasi-experimental.' },
      { label: 'Time', level: 'ok', note: 'One semester.' },
      { label: 'Cost', level: 'good', note: 'Low.' },
      { label: 'Skills needed', level: 'good', note: 'Standard.' },
      { label: 'Measurability', level: 'good', note: 'Exam scores.' },
    ],
  },
]

export const projectSummaries: ProjectSummary[] = [
  {
    id: 'demo', title: 'AI support for students learning programming',
    originalIdea: 'Explore how AI can help university students learn programming.',
    domain: 'Computing education', currentStage: 'validate', updatedAt: '2026-10-12T10:48:00Z',
    paperCount: 8, gapCount: 4,
    stages: stages(['completed', 'completed', 'completed', 'needs_review', 'completed', 'in_progress', 'not_started']),
  },
  {
    id: 'broad', title: 'AI in education',
    originalIdea: 'AI in education', domain: 'Education', currentStage: 'clarify',
    updatedAt: '2026-10-10T08:05:00Z', paperCount: 0, gapCount: 0,
    stages: stages(['completed', 'in_progress', 'not_started', 'not_started', 'not_started', 'not_started', 'not_started']),
  },
]

export const demoBundle: ProjectBundle = {
  project: projectSummaries[0],
  profileMeta: null,
  clarification: null,
  journey: null,
  profile: [
    { key: 'topic', label: 'Topic', hint: 'The general subject area.', value: 'AI assistance in programming education', status: 'confirmed', source: 'user' },
    { key: 'domain', label: 'Domain', hint: 'The research field this belongs to.', value: 'Computing education', status: 'inferred', source: 'ai' },
    { key: 'research_problem', label: 'Research problem', hint: 'The specific question or difficulty to study.', value: 'Whether AI assistants improve learning (not just task completion) in programming courses', status: 'tentative', source: 'ai' },
    { key: 'target', label: 'Target population', hint: 'Who is being studied.', value: 'University undergraduates in introductory programming', status: 'confirmed', source: 'user' },
    { key: 'context', label: 'Context', hint: 'Where or under what conditions.', value: 'Semester-long university courses', status: 'confirmed', source: 'user' },
    { key: 'intervention', label: 'Intervention / phenomenon', hint: 'The thing being tried or observed.', value: 'Chat-based LLM tutor', status: 'confirmed', source: 'user' },
    { key: 'outcome', label: 'Expected outcome', hint: 'What effect or result you want to understand.', value: 'Exam performance and knowledge retention', status: 'tentative', source: 'ai' },
    { key: 'constraints', label: 'Constraints', hint: 'Time, data, technology or resources.', value: '', status: 'missing', source: 'user' },
    { key: 'keywords', label: 'Search keywords', hint: 'Terms used to look for papers.', value: 'LLM tutor; programming education; novice programmers; learning outcomes; retention', status: 'inferred', source: 'ai' },
  ],
  messages: [
    { id: 'm1', role: 'user', text: 'Explore how AI can help university students learn programming.' },
    { id: 'm2', role: 'agent', text: 'Thanks, that is a good starting point. “Students” can mean very different groups. Which group are you most interested in?', options: ['University undergraduates', 'Secondary-school students', 'Self-taught adult learners', 'I don’t know yet'], explain: 'Why I ask: the population strongly changes which papers are relevant and which methods apply.' },
    { id: 'm3', role: 'user', text: 'University undergraduates in introductory courses.' },
    { id: 'm4', role: 'agent', text: 'Got it. How would the AI be used in your idea?', options: ['A chat tutor that answers questions', 'Automatic hints on errors', 'A code-generation assistant', 'I don’t know yet'], explain: 'Different forms of AI support have been evaluated in different ways.' },
    { id: 'm5', role: 'user', text: 'A chat tutor.' },
    { id: 'm6', role: 'agent', text: 'One more question: what would count as “working better” for you? You can say you are not sure and I will keep it open.', options: ['Exam scores', 'Retention over time', 'Student confidence', 'I don’t know yet'], explain: 'I will not assume a measure for you. Fields you leave open stay marked as unknown.' },
  ],
  papers, analyses, evidence, gaps, directions,
  history: [
    { id: 'h1', at: '2026-10-12T10:48:00Z', actor: 'system', stage: 'validate', title: 'Gap “No objective-outcome evaluation…” marked Refuted', detail: 'A counter-search found a partially matching study. Claim withdrawn.' },
    { id: 'h2', at: '2026-10-12T10:40:00Z', actor: 'ai', stage: 'validate', title: 'Second counter-search for the Southeast Asia gap', detail: 'Claim narrowed from “no studies” to “no controlled studies”.' },
    { id: 'h3', at: '2026-10-12T10:22:00Z', actor: 'ai', stage: 'validate', title: 'Retention gap verified', detail: '5 checks run; 1 warning.' },
    { id: 'h4', at: '2026-10-12T09:58:00Z', actor: 'ai', stage: 'gaps', title: '4 candidate gaps generated', detail: 'From 6 analysed papers.' },
    { id: 'h5', at: '2026-10-12T09:41:00Z', actor: 'ai', stage: 'understand', title: '6 papers analysed', detail: '3 full text, 3 abstract-only (marked in the matrix).' },
    { id: 'h6', at: '2026-10-12T09:20:00Z', actor: 'user', stage: 'literature', title: 'Selected 6 papers, excluded 1 duplicate' },
    { id: 'h7', at: '2026-10-12T09:05:00Z', actor: 'system', stage: 'literature', title: 'Searched OpenAlex', detail: '3 queries, 86 results, 9 shortlisted.' },
    { id: 'h8', at: '2026-10-12T08:50:00Z', actor: 'user', stage: 'clarify', title: 'Confirmed Problem Profile v1' },
    { id: 'h9', at: '2026-10-12T08:30:00Z', actor: 'user', stage: 'idea', title: 'Project created from initial idea' },
  ],
  searchScope: {
    sources: ['OpenAlex'],
    queries: [
      'large language model tutor introductory programming learning outcomes',
      'AI code assistant novice programmers retention',
      'generative AI programming education undergraduate controlled study',
    ],
    ranAt: '2026-10-12T09:05:00Z', totalRetrieved: 86,
  },
}
