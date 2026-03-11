/**
 * squads doctor - Check local environment readiness
 *
 * Detects what tools are installed, what's missing, and what capabilities
 * the user has. Helps new users understand what they can do right now
 * vs what needs setup.
 */

import { execSync } from 'child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { join, basename, sep } from 'path';
import {
  colors,
  RESET,
  gradient,
  writeLine,
  padEnd,
} from '../lib/terminal.js';
import { findProjectRoot } from '../lib/squad-parser.js';

// Tool categories — ordered by importance for new users
interface Tool {
  name: string;
  command: string;         // Command to check existence
  versionFlag: string;     // Flag to get version
  category: 'core' | 'recommended' | 'optional';
  purpose: string;
  installHint: string;
  unlocks: string;         // What capabilities this enables
}

const TOOLS: Tool[] = [
  // Core — squads won't work well without these
  {
    name: 'claude',
    command: 'claude',
    versionFlag: '--version',
    category: 'core',
    purpose: 'AI agent execution engine',
    installHint: 'npm install -g @anthropic-ai/claude-code',
    unlocks: 'Agent execution (required)',
  },
  {
    name: 'git',
    command: 'git',
    versionFlag: '--version',
    category: 'core',
    purpose: 'Version control and state management',
    installHint: 'xcode-select --install (macOS) or apt install git',
    unlocks: 'Squad memory, conversation transcripts, PR workflows',
  },
  {
    name: 'node',
    command: 'node',
    versionFlag: '--version',
    category: 'core',
    purpose: 'JavaScript runtime',
    installHint: 'https://nodejs.org or nvm install --lts',
    unlocks: 'CLI execution, build tools',
  },

  // Recommended — significantly better experience
  {
    name: 'gh',
    command: 'gh',
    versionFlag: '--version',
    category: 'recommended',
    purpose: 'GitHub CLI for issues, PRs, and repos',
    installHint: 'brew install gh && gh auth login',
    unlocks: 'Issue tracking, PR workflows, cross-repo coordination',
  },
  {
    name: 'python3',
    command: 'python3',
    versionFlag: '--version',
    category: 'recommended',
    purpose: 'Python runtime for data and API agents',
    installHint: 'brew install python3 or https://python.org',
    unlocks: 'Data analysis, API integrations, ML workflows',
  },
  {
    name: 'jq',
    command: 'jq',
    versionFlag: '--version',
    category: 'recommended',
    purpose: 'JSON processor for API responses',
    installHint: 'brew install jq or apt install jq',
    unlocks: 'API response parsing, data extraction',
  },

  // Optional — enhance specific agent capabilities
  {
    name: 'curl',
    command: 'curl',
    versionFlag: '--version',
    category: 'optional',
    purpose: 'HTTP requests for API integrations',
    installHint: 'Usually pre-installed on macOS/Linux',
    unlocks: 'Slack notifications, webhook integrations, API calls',
  },
];

interface ToolResult {
  tool: Tool;
  installed: boolean;
  version?: string;
  error?: string;
}

interface AuthResult {
  name: string;
  authenticated: boolean;
  detail?: string;
}

function checkTool(tool: Tool): ToolResult {
  try {
    const output = execSync(`${tool.command} ${tool.versionFlag} 2>&1`, {
      encoding: 'utf-8',
      timeout: 5000,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    // Extract version from first line
    const version = output.trim().split('\n')[0].replace(/^[^0-9]*/, '').trim();
    return { tool, installed: true, version: version.slice(0, 30) };
  } catch {
    return { tool, installed: false };
  }
}

function checkAuth(): AuthResult[] {
  const results: AuthResult[] = [];

  // Claude auth — detect method and account
  try {
    const hasApiKey = !!process.env.ANTHROPIC_API_KEY;
    if (hasApiKey) {
      results.push({ name: 'Claude', authenticated: true, detail: 'API key' });
    } else {
      // Check whoami for account info
      try {
        const whoami = execSync('claude whoami 2>&1', { encoding: 'utf-8', timeout: 5000 });
        const emailMatch = whoami.match(/[\w.+-]+@[\w.-]+/);
        const email = emailMatch ? emailMatch[0] : 'OAuth';
        results.push({ name: 'Claude', authenticated: true, detail: email });
      } catch {
        results.push({ name: 'Claude', authenticated: true, detail: 'OAuth' });
      }
    }
  } catch {
    results.push({ name: 'Claude', authenticated: false });
  }

  // GitHub auth
  try {
    execSync('gh auth status 2>&1', { encoding: 'utf-8', timeout: 5000 });
    results.push({ name: 'GitHub', authenticated: true });
  } catch (err) {
    const output = (err as { stdout?: string; stderr?: string }).stderr || '';
    if (output.includes('Logged in')) {
      results.push({ name: 'GitHub', authenticated: true });
    } else {
      results.push({ name: 'GitHub', authenticated: false, detail: 'Run: gh auth login' });
    }
  }

  // Google Cloud auth — show active account
  try {
    const output = execSync('gcloud config get-value account 2>&1', {
      encoding: 'utf-8',
      timeout: 5000,
    });
    const account = output.trim();
    if (account && account !== '(unset)') {
      results.push({ name: 'GCP', authenticated: true, detail: account });
    } else {
      results.push({ name: 'GCP', authenticated: false, detail: 'gcloud auth login' });
    }
  } catch {
    // gcloud not installed — skip
  }

  return results;
}

interface ExecutionCheckResult {
  canExecute: boolean;
  reason?: string;
  hint?: string;
}

function checkExecutionPath(): ExecutionCheckResult {
  // Verify claude CLI can actually run — not just that the binary exists
  try {
    execSync('claude --version 2>&1', { encoding: 'utf-8', timeout: 5000 });
  } catch {
    return {
      canExecute: false,
      reason: 'claude CLI found but failed to run',
      hint: 'Try: npm install -g @anthropic-ai/claude-code',
    };
  }

  // Verify squads-cli provider module loads without errors
  try {
    execSync('node -e "require(\'./dist/lib/providers.js\')" 2>&1', {
      encoding: 'utf-8',
      timeout: 5000,
      cwd: process.env.SQUADS_CLI_ROOT || process.cwd(),
    });
  } catch {
    // Non-fatal: only warn if this fails (run path may still work)
  }

  return { canExecute: true };
}

interface ProjectResult {
  hasProject: boolean;
  squadsDir?: string;
  squadCount?: number;
  agentCount?: number;
  hasMemory?: boolean;
  hasConversations?: boolean;
}

function checkProject(): ProjectResult {
  const root = findProjectRoot();
  if (!root) {
    return { hasProject: false };
  }

  const squadsDir = join(root, '.agents', 'squads');
  let squadCount = 0;
  let agentCount = 0;

  if (existsSync(squadsDir)) {
    try {
      const squadDirs = readdirSync(squadsDir, { withFileTypes: true })
        .filter(d => d.isDirectory() && existsSync(join(squadsDir, d.name, 'SQUAD.md')));
      squadCount = squadDirs.length;

      for (const dir of squadDirs) {
        const files = readdirSync(join(squadsDir, dir.name))
          .filter(f => f.endsWith('.md') && f !== 'SQUAD.md');
        agentCount += files.length;
      }
    } catch { /* ignore */ }
  }

  const memoryDir = join(root, '.agents', 'memory');
  const convDir = join(root, '.agents', 'conversations');

  return {
    hasProject: true,
    squadsDir: root,
    squadCount,
    agentCount,
    hasMemory: existsSync(memoryDir),
    hasConversations: existsSync(convDir),
  };
}

interface RunningSquad {
  squad: string;
  pid: string;
  elapsed?: string;
  task?: string;
}

function checkRunningSquads(): RunningSquad[] {
  try {
    const isWindows = process.platform === 'win32';
    let output: string;

    if (isWindows) {
      // On Windows, use wmic to get process command lines
      output = execSync('wmic process where "commandline like \'%squads run%\'" get processid,commandline /format:list 2>NUL', {
        encoding: 'utf-8',
        timeout: 3000,
      });
    } else {
      output = execSync('ps aux 2>/dev/null', { encoding: 'utf-8', timeout: 3000 });
    }

    const results: RunningSquad[] = [];

    if (isWindows) {
      // Parse wmic output (key=value pairs separated by blank lines)
      const blocks = output.split(/\r?\n\r?\n/).filter(b => b.trim());
      for (const block of blocks) {
        const cmdMatch = block.match(/CommandLine=(.+)/);
        const pidMatch = block.match(/ProcessId=(\d+)/);
        if (!cmdMatch || !pidMatch) continue;
        const fullCmd = cmdMatch[1];
        const pid = pidMatch[1];

        const squadMatch = fullCmd.match(/squads\s+run\s+(\S+)/);
        if (!squadMatch) continue;

        const squad = squadMatch[1];
        const taskMatch = fullCmd.match(/--task\s+(.+?)(?:\s+--|$)/);
        const task = taskMatch ? taskMatch[1].replace(/^["']|["']$/g, '') : undefined;

        results.push({ squad, pid, task });
      }
    } else {
      for (const line of output.split('\n')) {
        if (!line.includes('squads run') || line.includes('grep')) continue;

        const parts = line.trim().split(/\s+/);
        const pid = parts[1];
        const fullCmd = parts.slice(10).join(' ');

        const squadMatch = fullCmd.match(/squads\s+run\s+(\S+)/);
        if (!squadMatch) continue;

        const squad = squadMatch[1];
        const taskMatch = fullCmd.match(/--task\s+(.+?)(?:\s+--|$)/);
        const task = taskMatch ? taskMatch[1].replace(/^["']|["']$/g, '') : undefined;

        // Calculate elapsed from CPU time column
        const timeCol = parts[9];
        let elapsed: string | undefined;
        if (timeCol && timeCol.includes(':')) {
          const timeParts = timeCol.split(':').map(Number);
          if (timeParts.length === 2 && timeParts.every(n => !isNaN(n))) {
            const totalMins = timeParts[0];
            elapsed = totalMins < 60 ? `${totalMins}m` : `${Math.floor(totalMins / 60)}h${totalMins % 60}m`;
          }
        }

        results.push({ squad, pid, elapsed, task });
      }
    }

    return results;
  } catch {
    return [];
  }
}

function checkDaemon(): { running: boolean; pid?: string; routines?: number } {
  try {
    const isWindows = process.platform === 'win32';
    let output: string;

    if (isWindows) {
      output = execSync('wmic process where "commandline like \'%squads autonomous%\'" get processid,commandline /format:list 2>NUL', {
        encoding: 'utf-8',
        timeout: 3000,
      });
    } else {
      output = execSync('ps aux 2>/dev/null', { encoding: 'utf-8', timeout: 3000 });
    }

    let daemonPid: string | undefined;

    if (isWindows) {
      const pidMatch = output.match(/ProcessId=(\d+)/);
      const cmdMatch = output.match(/CommandLine=(.+)/);
      if (pidMatch && cmdMatch && cmdMatch[1].includes('squads autonomous')) {
        daemonPid = pidMatch[1];
      }
    } else {
      for (const line of output.split('\n')) {
        if (line.includes('squads autonomous') && !line.includes('grep')) {
          daemonPid = line.trim().split(/\s+/)[1];
          break;
        }
      }
    }

    if (!daemonPid) return { running: false };

    // Count routines by reading SQUAD.md files
    let routines = 0;
    try {
      const root = findProjectRoot();
      if (root) {
        const squadsDir = join(root, '.agents', 'squads');
        if (existsSync(squadsDir)) {
          const dirs = readdirSync(squadsDir, { withFileTypes: true }).filter(d => d.isDirectory());
          for (const dir of dirs) {
            const squadFile = join(squadsDir, dir.name, 'SQUAD.md');
            if (existsSync(squadFile)) {
              const content = readFileSync(squadFile, 'utf-8');
              if (content.includes('schedule:')) routines++;
            }
          }
        }
      }
    } catch { /* ignore */ }

    return { running: true, pid: daemonPid, routines };
  } catch {
    return { running: false };
  }
}

interface RecentTranscript {
  squad: string;
  file: string;
  ago: string;
  turns: string;
  cost: string;
}

function getRecentTranscripts(projectRoot: string): RecentTranscript[] {
  try {
    const convDir = join(projectRoot, '.agents', 'conversations');
    if (!existsSync(convDir)) return [];

    // Collect all .md files with their modification times
    const oneDayAgo = Date.now() - 24 * 60 * 60 * 1000;
    const files: { filePath: string; mtime: number }[] = [];

    const squadDirs = readdirSync(convDir, { withFileTypes: true }).filter(d => d.isDirectory());
    for (const dir of squadDirs) {
      const dirPath = join(convDir, dir.name);
      try {
        const mdFiles = readdirSync(dirPath).filter(f => f.endsWith('.md'));
        for (const f of mdFiles) {
          const filePath = join(dirPath, f);
          const stat = statSync(filePath);
          if (stat.mtimeMs >= oneDayAgo) {
            files.push({ filePath, mtime: stat.mtimeMs });
          }
        }
      } catch { /* ignore */ }
    }

    // Sort by mtime descending, take top 10
    files.sort((a, b) => b.mtime - a.mtime);
    const top = files.slice(0, 10);

    const results: RecentTranscript[] = [];
    for (const { filePath, mtime } of top) {
      const squad = basename(join(filePath, '..'));
      const file = basename(filePath);

      // Read first few lines for metadata
      let turns = '?';
      let cost = '?';
      try {
        const content = readFileSync(filePath, 'utf-8');
        const head = content.split('\n').slice(0, 5).join('\n');
        const turnsMatch = head.match(/Turns:\s*(\d+)/);
        const costMatch = head.match(/cost:\s*\$?([\d.]+)/);
        if (turnsMatch) turns = turnsMatch[1];
        if (costMatch) cost = costMatch[1];
      } catch { /* ignore */ }

      // Time ago
      const secs = Math.floor((Date.now() - mtime) / 1000);
      let ago: string;
      if (secs < 60) ago = 'just now';
      else if (secs < 3600) ago = `${Math.floor(secs / 60)}m ago`;
      else if (secs < 86400) ago = `${Math.floor(secs / 3600)}h ago`;
      else ago = `${Math.floor(secs / 86400)}d ago`;

      results.push({ squad, file, ago, turns, cost });
    }

    return results;
  } catch {
    return [];
  }
}

export interface DoctorOptions {
  verbose?: boolean;
}

export async function doctorCommand(options: DoctorOptions = {}): Promise<void> {
  writeLine();
  writeLine(`  ${gradient('squads')} ${colors.dim}doctor${RESET}`);
  writeLine();

  // Gather all data
  const toolResults = TOOLS.map(checkTool);
  const core = toolResults.filter(r => r.tool.category === 'core');
  const recommended = toolResults.filter(r => r.tool.category === 'recommended');
  const optional = toolResults.filter(r => r.tool.category === 'optional');
  const coreInstalled = core.filter(r => r.installed).length;
  const authResults = checkAuth();
  const executionCheck = checkExecutionPath();
  const project = checkProject();
  const running = checkRunningSquads();
  const daemon = checkDaemon();
  const recentTranscripts = project.hasProject ? getRecentTranscripts(project.squadsDir!) : [];

  // === TOOLS ===
  function printTools(label: string, items: ToolResult[]) {
    const count = items.filter(r => r.installed).length;
    writeLine(`  ${colors.dim}${label}${RESET} ${colors.dim}(${count}/${items.length})${RESET}`);
    for (const r of items) {
      const icon = r.installed ? `${colors.green}✓${RESET}` : `${colors.red}✗${RESET}`;
      const ver = r.installed && r.version ? ` ${colors.dim}${r.version.slice(0, 20)}${RESET}` : '';
      const hint = !r.installed ? `  ${colors.dim}→ ${r.tool.unlocks}${RESET}` : '';
      writeLine(`    ${icon} ${colors.cyan}${padEnd(r.tool.name, 10)}${RESET}${r.tool.purpose}${ver}${hint}`);
      if (!r.installed && options.verbose) {
        writeLine(`      ${colors.dim}$ ${r.tool.installHint}${RESET}`);
      }
    }
  }

  printTools('Core', core);
  printTools('Recommended', recommended);
  if (options.verbose || optional.some(r => r.installed)) {
    printTools('Optional', optional);
  }
  writeLine();

  // === AUTH ===
  const authLine = authResults.map(a => {
    const icon = a.authenticated ? `${colors.green}✓${RESET}` : `${colors.red}✗${RESET}`;
    const detail = a.detail ? ` ${colors.dim}(${a.detail})${RESET}` : '';
    return `${icon} ${a.name}${detail}`;
  }).join('  ');
  writeLine(`  ${authLine}`);
  writeLine();

  // === PROJECT ===
  if (project.hasProject) {
    writeLine(`  ${colors.cyan}${project.squadCount}${RESET} squads  ${colors.dim}│${RESET}  ${colors.cyan}${project.agentCount}${RESET} agents  ${colors.dim}│${RESET}  ${colors.dim}${project.squadsDir}${RESET}`);
  } else {
    writeLine(`  ${colors.yellow}○${RESET} No project found ${colors.dim}— squads init${RESET}`);
  }
  writeLine();

  // === LIVE ===
  const daemonStatus = daemon.running
    ? `${colors.green}✓${RESET} daemon`
    : `${colors.dim}○ daemon off${RESET}`;
  const runCount = running.length > 0
    ? `${colors.green}${running.length}${RESET} running`
    : `${colors.dim}0 running${RESET}`;
  writeLine(`  ${daemonStatus}  ${colors.dim}│${RESET}  ${runCount}`);

  for (const r of running) {
    const task = r.task ? `${colors.dim}${r.task.slice(0, 50)}${RESET}` : '';
    writeLine(`    ${colors.green}▸${RESET} ${colors.cyan}${r.squad}${RESET} ${task}`);
  }

  if (recentTranscripts.length > 0) {
    writeLine();
    for (const t of recentTranscripts.slice(0, 5)) {
      writeLine(`    ${colors.dim}${padEnd(t.ago, 9)}${RESET} ${colors.cyan}${padEnd(t.squad, 13)}${RESET} ${colors.dim}${t.turns} turns  ~$${t.cost}${RESET}`);
    }
  }
  writeLine();

  // === READINESS ===
  if (coreInstalled < core.length) {
    const missing = core.filter(r => !r.installed).map(r => r.tool.name);
    writeLine(`  ${colors.red}✗ Missing core tools: ${missing.join(', ')}${RESET}`);
  } else if (!executionCheck.canExecute) {
    writeLine(`  ${colors.red}✗ Cannot execute agents${RESET}`);
    writeLine(`  ${colors.dim}${executionCheck.reason}${RESET}`);
    if (executionCheck.hint) {
      writeLine(`  ${colors.dim}→ ${executionCheck.hint}${RESET}`);
    }
    writeLine(`  ${colors.dim}Run \`squads run <squad>\` to see the full error.${RESET}`);
  } else if (!project.hasProject) {
    writeLine(`  ${colors.yellow}○ Run: squads init${RESET}`);
  } else {
    writeLine(`  ${colors.green}✓ Ready${RESET}`);
  }
  writeLine();
}
