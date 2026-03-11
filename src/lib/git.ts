import { execa } from 'execa';
import { existsSync } from 'fs';
import { join, basename } from 'path';
import simpleGit, { type SimpleGit } from 'simple-git';

export interface GitStatus {
  isGitRepo: boolean;
  hasRemote: boolean;
  remoteName?: string;
  remoteUrl?: string;
  branch?: string;
  isDirty: boolean;
  uncommittedCount: number;
}

function createGit(cwd: string): SimpleGit {
  return simpleGit({ baseDir: cwd, maxConcurrentProcesses: 6 });
}

/**
 * Check git status — cross-platform using simple-git.
 * This replaces both the old sync and async versions.
 */
export async function checkGitStatus(cwd: string = process.cwd()): Promise<GitStatus> {
  const status: GitStatus = {
    isGitRepo: false,
    hasRemote: false,
    isDirty: false,
    uncommittedCount: 0,
  };

  if (!existsSync(join(cwd, '.git'))) {
    return status;
  }

  status.isGitRepo = true;

  try {
    const git = createGit(cwd);

    const [branch, remotes, gitStatus] = await Promise.all([
      git.revparse(['--abbrev-ref', 'HEAD']).catch(() => ''),
      git.getRemotes(true).catch(() => []),
      git.status().catch(() => null),
    ]);

    status.branch = branch.trim() || undefined;

    if (remotes.length > 0) {
      status.hasRemote = true;
      status.remoteName = remotes[0].name;
      status.remoteUrl = remotes[0].refs.fetch || remotes[0].refs.push;
    }

    if (gitStatus) {
      const changedCount = gitStatus.files.length;
      if (changedCount > 0) {
        status.isDirty = true;
        status.uncommittedCount = changedCount;
      }
    }
  } catch {
    // Git commands failed, but we know it's a git repo
  }

  return status;
}

/**
 * @deprecated Use checkGitStatus instead (now async).
 * Kept as an alias for backwards compatibility.
 */
export const checkGitStatusAsync = checkGitStatus;

export async function initGitRepo(cwd: string = process.cwd()): Promise<boolean> {
  try {
    const git = createGit(cwd);
    await git.init();
    return true;
  } catch {
    return false;
  }
}

export function getRepoName(remoteUrl?: string): string | null {
  if (!remoteUrl) return null;

  // Handle various remote URL formats
  // git@github.com:user/repo.git
  // https://github.com/user/repo.git
  const match = remoteUrl.match(/[:/]([^/]+\/[^/]+?)(?:\.git)?$/);
  return match ? match[1] : null;
}

// Multi-repo git performance stats
export interface GitPerformanceStats {
  totalCommits: number;
  commitsByDay: Map<string, number>;  // date string -> count
  commitsByAuthor: Map<string, number>;
  commitsByRepo: Map<string, number>;
  activeDays: number;
  avgCommitsPerDay: number;
  peakDay: { date: string; count: number } | null;
  repos: RepoStats[];
  recentCommits: CommitInfo[];  // Most recent commits across all repos
}

export interface RepoStats {
  name: string;
  path: string;
  commits: number;
  lastCommit: string;
  authors: string[];
}

export interface CommitInfo {
  hash: string;
  author: string;
  date: string;
  message: string;
  repo: string;
}

const SQUAD_REPOS = ['hq', 'agents-squads-web', 'squads-cli', 'company', 'product', 'engineering', 'research', 'intelligence', 'customer', 'finance', 'marketing'];

// Squad to repo mapping for GitHub stats
const SQUAD_REPO_MAP: Record<string, string[]> = {
  website: ['agents-squads-web'],
  product: ['squads-cli'],
  engineering: ['hq', 'squads-cli'],
  research: ['research'],
  intelligence: ['intelligence'],
  customer: ['customer'],
  finance: ['finance'],
  company: ['company', 'hq'],
  marketing: ['marketing', 'agents-squads-web'],
};

// Label patterns that map to squads
const SQUAD_LABELS: Record<string, string[]> = {
  website: ['website', 'web', 'frontend', 'ui'],
  product: ['product', 'cli', 'feature'],
  engineering: ['engineering', 'infra', 'backend', 'bug'],
  research: ['research', 'analysis'],
  intelligence: ['intel', 'monitoring'],
  customer: ['customer', 'sales', 'lead'],
  finance: ['finance', 'cost', 'billing'],
  company: ['company', 'strategy'],
  marketing: ['marketing', 'content', 'seo'],
};

export interface GitHubStats {
  prsOpened: number;
  prsMerged: number;
  issuesClosed: number;
  issuesOpen: number;
  bySquad: Map<string, SquadGitHubStats>;
}

export interface SquadGitHubStats {
  prsOpened: number;
  prsMerged: number;
  issuesClosed: number;
  issuesOpen: number;
  commits: number;
  recentIssues: { title: string; number: number; state: string }[];
  recentPRs: { title: string; number: number; merged: boolean }[];
}

function initSquadStats(): Map<string, SquadGitHubStats> {
  const bySquad = new Map<string, SquadGitHubStats>();
  for (const squad of Object.keys(SQUAD_REPO_MAP)) {
    bySquad.set(squad, {
      prsOpened: 0,
      prsMerged: 0,
      issuesClosed: 0,
      issuesOpen: 0,
      commits: 0,
      recentIssues: [],
      recentPRs: [],
    });
  }
  return bySquad;
}

async function ghJson<T>(args: string[], cwd?: string): Promise<T> {
  const { stdout } = await execa('gh', args, {
    cwd,
    timeout: 8000,
    reject: false,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return JSON.parse(stdout || '[]');
}

export async function getGitHubStats(basePath: string, days: number = 30): Promise<GitHubStats> {
  const stats: GitHubStats = {
    prsOpened: 0,
    prsMerged: 0,
    issuesClosed: 0,
    issuesOpen: 0,
    bySquad: initSquadStats(),
  };

  const repos = ['hq', 'agents-squads-web'];
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

  const repoResults = await Promise.all(
    repos.map(async (repo) => {
      const repoPath = join(basePath, repo);
      if (!existsSync(repoPath)) return null;

      try {
        const [prs, issues] = await Promise.all([
          ghJson<{ createdAt: string; mergedAt?: string; title: string; number: number; labels: { name: string }[] }[]>(
            ['pr', 'list', '--state', 'all', '--json', 'number,title,createdAt,mergedAt,labels', '--limit', '100'],
            repoPath,
          ),
          ghJson<{ state: string; closedAt?: string; title: string; number: number; labels: { name: string }[] }[]>(
            ['issue', 'list', '--state', 'all', '--json', 'number,title,state,closedAt,labels', '--limit', '100'],
            repoPath,
          ),
        ]);
        return { repo, prs, issues };
      } catch {
        return null;
      }
    })
  );

  for (const result of repoResults) {
    if (!result) continue;
    const { repo, prs, issues } = result;

    for (const pr of prs) {
      const created = new Date(pr.createdAt);
      if (created < new Date(since)) continue;

      stats.prsOpened++;
      if (pr.mergedAt) stats.prsMerged++;

      const squad = detectSquadFromPR(pr, repo);
      const squadStats = stats.bySquad.get(squad);
      if (squadStats) {
        squadStats.prsOpened++;
        if (pr.mergedAt) squadStats.prsMerged++;
        if (squadStats.recentPRs.length < 3) {
          squadStats.recentPRs.push({
            title: pr.title,
            number: pr.number,
            merged: !!pr.mergedAt,
          });
        }
      }
    }

    for (const issue of issues) {
      const squad = detectSquadFromIssue(issue, repo);
      const squadStats = stats.bySquad.get(squad);

      if (issue.state === 'CLOSED') {
        const closed = new Date(issue.closedAt || 0);
        if (closed >= new Date(since)) {
          stats.issuesClosed++;
          if (squadStats) {
            squadStats.issuesClosed++;
          }
        }
      } else {
        stats.issuesOpen++;
        if (squadStats) {
          squadStats.issuesOpen++;
          if (squadStats.recentIssues.length < 3) {
            squadStats.recentIssues.push({
              title: issue.title,
              number: issue.number,
              state: issue.state,
            });
          }
        }
      }
    }
  }

  // Add commit counts per squad
  const gitStats = await getMultiRepoGitStats(basePath, days);
  for (const [repo, commits] of gitStats.commitsByRepo) {
    for (const [squad, squadRepos] of Object.entries(SQUAD_REPO_MAP)) {
      if (squadRepos.includes(repo)) {
        const squadStats = stats.bySquad.get(squad);
        if (squadStats) {
          squadStats.commits += commits;
        }
      }
    }
  }

  return stats;
}

/**
 * Optimized GitHub stats — fetches PRs and issues in parallel across repos.
 */
export async function getGitHubStatsOptimized(basePath: string, days: number = 30): Promise<GitHubStats> {
  const stats: GitHubStats = {
    prsOpened: 0,
    prsMerged: 0,
    issuesClosed: 0,
    issuesOpen: 0,
    bySquad: initSquadStats(),
  };

  const repos = ['hq', 'agents-squads-web'];
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

  const repoResults = await Promise.all(
    repos.map(async (repo) => {
      const repoPath = join(basePath, repo);
      if (!existsSync(repoPath)) return null;

      try {
        const [prs, issues] = await Promise.all([
          ghJson<{ createdAt: string; mergedAt?: string; title: string; number: number; labels: { name: string }[] }[]>(
            ['pr', 'list', '--state', 'all', '--json', 'number,title,createdAt,mergedAt,labels', '--limit', '50'],
            repoPath,
          ),
          ghJson<{ state: string; closedAt?: string; title: string; number: number; labels: { name: string }[] }[]>(
            ['issue', 'list', '--state', 'all', '--json', 'number,title,state,closedAt,labels', '--limit', '50'],
            repoPath,
          ),
        ]);
        return { repo, prs, issues };
      } catch {
        return null;
      }
    })
  );

  for (const result of repoResults) {
    if (!result) continue;
    const { repo, prs, issues } = result;

    for (const pr of prs) {
      const created = new Date(pr.createdAt);
      if (created < new Date(since)) continue;

      stats.prsOpened++;
      if (pr.mergedAt) stats.prsMerged++;

      const squad = detectSquadFromPR(pr, repo);
      const squadStats = stats.bySquad.get(squad);
      if (squadStats) {
        squadStats.prsOpened++;
        if (pr.mergedAt) squadStats.prsMerged++;
        if (squadStats.recentPRs.length < 3) {
          squadStats.recentPRs.push({
            title: pr.title,
            number: pr.number,
            merged: !!pr.mergedAt,
          });
        }
      }
    }

    for (const issue of issues) {
      const squad = detectSquadFromIssue(issue, repo);
      const squadStats = stats.bySquad.get(squad);

      if (issue.state === 'CLOSED') {
        const closed = new Date(issue.closedAt || 0);
        if (closed >= new Date(since)) {
          stats.issuesClosed++;
          if (squadStats) {
            squadStats.issuesClosed++;
          }
        }
      } else {
        stats.issuesOpen++;
        if (squadStats) {
          squadStats.issuesOpen++;
          if (squadStats.recentIssues.length < 3) {
            squadStats.recentIssues.push({
              title: issue.title,
              number: issue.number,
              state: issue.state,
            });
          }
        }
      }
    }
  }

  return stats;
}

function detectSquadFromPR(pr: { title: string; labels: { name: string }[] }, repo: string): string {
  // Check labels first
  for (const label of pr.labels || []) {
    const labelLower = label.name.toLowerCase();
    for (const [squad, patterns] of Object.entries(SQUAD_LABELS)) {
      if (patterns.some(p => labelLower.includes(p))) {
        return squad;
      }
    }
  }

  // Check title
  const titleLower = pr.title.toLowerCase();
  for (const [squad, patterns] of Object.entries(SQUAD_LABELS)) {
    if (patterns.some(p => titleLower.includes(p))) {
      return squad;
    }
  }

  // Default based on repo
  if (repo === 'agents-squads-web') return 'website';
  if (repo === 'squads-cli') return 'product';
  return 'engineering';
}

function detectSquadFromIssue(issue: { title: string; labels: { name: string }[] }, repo: string): string {
  // Check labels first
  for (const label of issue.labels || []) {
    const labelLower = label.name.toLowerCase();

    // Direct squad label match
    if (labelLower.startsWith('squad:')) {
      return labelLower.replace('squad:', '');
    }

    for (const [squad, patterns] of Object.entries(SQUAD_LABELS)) {
      if (patterns.some(p => labelLower.includes(p))) {
        return squad;
      }
    }
  }

  // Check title
  const titleLower = issue.title.toLowerCase();
  for (const [squad, patterns] of Object.entries(SQUAD_LABELS)) {
    if (patterns.some(p => titleLower.includes(p))) {
      return squad;
    }
  }

  // Default based on repo
  if (repo === 'agents-squads-web') return 'website';
  if (repo === 'squads-cli') return 'product';
  return 'engineering';
}

export async function getMultiRepoGitStats(basePath: string, days: number = 30): Promise<GitPerformanceStats> {
  const stats: GitPerformanceStats = {
    totalCommits: 0,
    commitsByDay: new Map(),
    commitsByAuthor: new Map(),
    commitsByRepo: new Map(),
    activeDays: 0,
    avgCommitsPerDay: 0,
    peakDay: null,
    repos: [],
    recentCommits: [],
  };

  const allCommits: CommitInfo[] = [];

  // Build list of valid repo sources
  const repoSources: Array<{ name: string; path: string }> = [];

  for (const repo of SQUAD_REPOS) {
    const repoPath = join(basePath, repo);
    if (existsSync(repoPath) && existsSync(join(repoPath, '.git'))) {
      repoSources.push({ name: repo, path: repoPath });
    }
  }

  if (existsSync(join(basePath, '.git')) && !repoSources.some(s => s.path === basePath)) {
    repoSources.push({ name: basename(basePath), path: basePath });
  }

  // Fetch git logs from all repos in parallel using simple-git
  const repoResults = await Promise.all(
    repoSources.map(async ({ name: repo, path: repoPath }) => {
      try {
        const git = createGit(repoPath);
        const log = await git.log({
          '--since': `${days} days ago`,
          format: { hash: '%H', author: '%aN', date: '%ad', message: '%s' },
          '--date': 'short',
        });
        return { repo, repoPath, entries: log.all };
      } catch {
        return { repo, repoPath, entries: [] as readonly { hash: string; author: string; date: string; message: string }[] };
      }
    })
  );

  for (const { repo, repoPath, entries } of repoResults) {
    if (entries.length === 0) continue;

    const authors = new Set<string>();
    let lastCommit = '';

    for (const entry of entries) {
      const { hash, author, date, message } = entry;
      if (!hash) continue;

      stats.totalCommits++;
      authors.add(author);
      if (!lastCommit) lastCommit = date;

      const dayCount = stats.commitsByDay.get(date) || 0;
      stats.commitsByDay.set(date, dayCount + 1);

      const authorCount = stats.commitsByAuthor.get(author) || 0;
      stats.commitsByAuthor.set(author, authorCount + 1);

      const repoCount = stats.commitsByRepo.get(repo) || 0;
      stats.commitsByRepo.set(repo, repoCount + 1);

      allCommits.push({ hash, author, date, message, repo });
    }

    stats.repos.push({
      name: repo,
      path: repoPath,
      commits: entries.length,
      lastCommit,
      authors: Array.from(authors),
    });
  }

  stats.activeDays = stats.commitsByDay.size;
  stats.avgCommitsPerDay = stats.activeDays > 0
    ? Math.round((stats.totalCommits / days) * 10) / 10
    : 0;

  let peakCount = 0;
  let peakDate = '';
  for (const [date, count] of stats.commitsByDay) {
    if (count > peakCount) {
      peakCount = count;
      peakDate = date;
    }
  }
  if (peakDate) {
    stats.peakDay = { date: peakDate, count: peakCount };
  }

  stats.recentCommits = allCommits
    .sort((a, b) => b.date.localeCompare(a.date) || b.hash.localeCompare(a.hash))
    .slice(0, 5);

  return stats;
}

export interface MilestoneInfo {
  repo: string;
  title: string;
  openIssues: number;
  closedIssues: number;
  totalIssues: number;
  percent: number;
  dueOn: string | null;
}

export interface OpenPR {
  repo: string;
  number: number;
  title: string;
  base: string;
}

export interface OperationalStatus {
  milestones: MilestoneInfo[];
  openPRs: OpenPR[];
  error: string | null;
}

/**
 * Fetch operational status: milestones + open PRs across repos.
 * Uses gh CLI via execa — gracefully returns empty if gh is unavailable.
 */
export async function fetchOperationalStatus(repos: string[]): Promise<OperationalStatus> {
  const result: OperationalStatus = { milestones: [], openPRs: [], error: null };

  if (repos.length === 0) {
    return result;
  }

  try {
    const authCheck = await execa('gh', ['auth', 'status'], {
      timeout: 3000,
      reject: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    if (authCheck.exitCode !== 0) {
      result.error = 'gh not authenticated';
      return result;
    }
  } catch {
    result.error = 'gh not authenticated';
    return result;
  }

  const repoResults = await Promise.all(
    repos.map(async (fullRepo) => {
      const repoShort = fullRepo.split('/').pop() || fullRepo;
      const milestones: OperationalStatus['milestones'] = [];
      const openPRs: OperationalStatus['openPRs'] = [];

      const [msResult, prResult] = await Promise.allSettled([
        execa('gh', [
          'api', `repos/${fullRepo}/milestones?state=open`,
          '--jq', '.[] | [.title, .open_issues, .closed_issues, .due_on] | @tsv',
        ], { timeout: 8000, reject: false, stdio: ['pipe', 'pipe', 'pipe'] }),
        execa('gh', [
          'pr', 'list', '--repo', fullRepo, '--state', 'open',
          '--json', 'number,title,baseRefName',
          '--jq', '.[] | [.number, .baseRefName, .title] | @tsv',
        ], { timeout: 8000, reject: false, stdio: ['pipe', 'pipe', 'pipe'] }),
      ]);

      if (msResult.status === 'fulfilled' && msResult.value.exitCode === 0) {
        for (const line of msResult.value.stdout.trim().split('\n').filter(l => l.trim())) {
          const [title, open, closed, dueOn] = line.split('\t');
          const openIssues = parseInt(open) || 0;
          const closedIssues = parseInt(closed) || 0;
          const totalIssues = openIssues + closedIssues;
          milestones.push({
            repo: repoShort,
            title,
            openIssues,
            closedIssues,
            totalIssues,
            percent: totalIssues > 0 ? Math.floor((closedIssues / totalIssues) * 100) : 0,
            dueOn: dueOn && dueOn !== 'null' ? dueOn : null,
          });
        }
      }

      if (prResult.status === 'fulfilled' && prResult.value.exitCode === 0) {
        for (const line of prResult.value.stdout.trim().split('\n').filter(l => l.trim())) {
          const [num, base, ...titleParts] = line.split('\t');
          openPRs.push({
            repo: repoShort,
            number: parseInt(num) || 0,
            title: titleParts.join('\t'),
            base,
          });
        }
      }

      return { milestones, openPRs };
    })
  );

  for (const { milestones, openPRs } of repoResults) {
    result.milestones.push(...milestones);
    result.openPRs.push(...openPRs);
  }

  return result;
}

// Get recent activity sparkline data (last 7 days)
export async function getActivitySparkline(basePath: string, days: number = 7): Promise<number[]> {
  const activity: number[] = [];
  const now = new Date();

  for (let i = days - 1; i >= 0; i--) {
    activity.push(0);
  }

  const sparklineRepos: Array<string> = [];
  for (const repo of SQUAD_REPOS) {
    const repoPath = join(basePath, repo);
    if (existsSync(repoPath) && existsSync(join(repoPath, '.git'))) {
      sparklineRepos.push(repoPath);
    }
  }
  if (existsSync(join(basePath, '.git')) && !sparklineRepos.includes(basePath)) {
    sparklineRepos.push(basePath);
  }

  const results = await Promise.all(
    sparklineRepos.map(async (repoPath) => {
      try {
        const git = createGit(repoPath);
        const log = await git.log({
          '--since': `${days} days ago`,
          format: { date: '%ad' },
          '--date': 'short',
        });
        return log.all.map(e => e.date);
      } catch {
        return [] as string[];
      }
    })
  );

  for (const dates of results) {
    for (const dateStr of dates) {
      const commitDate = new Date(dateStr);
      const daysAgo = Math.floor((now.getTime() - commitDate.getTime()) / (1000 * 60 * 60 * 24));
      const index = days - 1 - daysAgo;
      if (index >= 0 && index < days) {
        activity[index]++;
      }
    }
  }

  return activity;
}
