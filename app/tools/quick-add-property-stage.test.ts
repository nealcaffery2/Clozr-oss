// Quick Add › Property goes in as a submission: New Submission by default, the
// picked stage otherwise, and always on a Submissions list.
// Run: npx tsx tools/quick-add-property-stage.test.ts
import { PODIO_SUBMISSION_STAGES, submissionInsert, submissionListMatch, submissionStageOf } from '../lib/stages';

function eq(name: string, got: unknown, want: unknown) {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    console.error('FAIL', name, '\n got ', got, '\n want', want);
    process.exitCode = 1;
  } else console.log('ok', name);
}

eq('blank picks New Submission', submissionStageOf(''), 'New Submission');
eq('missing picks New Submission', submissionStageOf(undefined), 'New Submission');
eq('picked stage kept', submissionStageOf(' Underwriting '), 'Underwriting');
eq('a non-submission stage falls back', submissionStageOf('Lead'), 'New Submission');

eq('default inserts with no move', submissionInsert(''), { insert: 'New Submission', move: null });
eq('Offer Accepted inserts then moves', submissionInsert('Offer Accepted'), { insert: 'New Submission', move: 'Offer Accepted' });

eq('default lands on New Submissions', submissionListMatch(submissionStageOf(''), 'New Submissions', 'Prospect'), true);
for (const st of PODIO_SUBMISSION_STAGES) {
  eq(st + ' lands on Total Submissions', submissionListMatch(submissionStageOf(st), 'Total Submissions', 'Prospect'), true);
}
