import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (file) => readFileSync(new URL('../../cindy-github/skills/pr/' + file, import.meta.url), 'utf8');

test('PR follow-up guidance separates readiness from authorization to pause', () => {
  const skill = read('SKILL.md').split('## Commit and PR attribution')[0];
  const round = read('references/background-round.md');
  const setup = read('references/follow-up-setup.md');
  const [watching, ending] = round.split('## Ending following');
  const pause = ending.split('\n').find(line => line.startsWith('- **Open PR:'));
  const schedule = JSON.parse(setup.split('```json\n')[1].split('\n```')[0]);

  assert.match(skill, /milestone, not the end of follow-up/);
  assert.match(watching, /notify once when the PR becomes ready/);
  assert.match(watching, /assignment, handoff, or saved follow-up prompt[^\n]+Do not call `schedule_pause`/);
  assert.match(watching, /active until the PR is merged or closed/);
  assert.match(pause, /user explicitly asks.*Lead relaying the user's explicit request/);
  assert.match(pause, /`draft-entered` \/ `comment-limit`/);
  assert.match(pause, /Lead's own assignment or prompt is not a user stop request/);
  assert.match(schedule.prompt, /SKILL\.md.*section 5/);
  assert.match(setup, /Do not add or forward[^\n]+as a schedule stop instruction/);
});
