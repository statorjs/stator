// The changelog line for each changeset: its text, then a link to the pull
// request that added it. This repo squash-merges, so the commit that added a
// changeset file is the PR's merge commit and its subject ends "(#123)". The
// number is read from there, with no GitHub API call and no token. A commit
// with no PR number (a direct push) falls back to the short hash.
const { execFileSync } = require('node:child_process')

function pullRequestOf(commit) {
  try {
    const subject = execFileSync('git', ['log', '-1', '--format=%s', commit], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    return subject.match(/\(#(\d+)\)\s*$/)?.[1]
  } catch {
    return undefined
  }
}

function source(commit, repo) {
  if (!commit) return ''
  const pr = pullRequestOf(commit)
  if (pr && repo) return ` ([#${pr}](https://github.com/${repo}/pull/${pr}))`
  return ` (${commit.slice(0, 7)})`
}

async function getReleaseLine(changeset, _type, options) {
  const [first, ...rest] = changeset.summary.split('\n').map((line) => line.trimEnd())
  const line = `- ${first}${rest.length === 0 ? source(changeset.commit, options?.repo) : ''}`
  if (rest.length === 0) return line
  // A summary with more than one line keeps its shape; the link follows it.
  const body = rest.map((l) => `  ${l}`).join('\n')
  return `${line}\n${body}${source(changeset.commit, options?.repo)}`
}

async function getDependencyReleaseLine(_changesets, dependenciesUpdated) {
  if (dependenciesUpdated.length === 0) return ''
  const list = dependenciesUpdated.map((d) => `  - ${d.name}@${d.newVersion}`)
  return ['- Updated dependencies', ...list].join('\n')
}

module.exports = { default: { getReleaseLine, getDependencyReleaseLine } }
