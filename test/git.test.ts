import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { checkGitStatus, checkGitStatusAsync, initGitRepo, getRepoName } from '../src/lib/git';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { execSync } from 'child_process';

// Clear git env vars set by pre-commit hook so that git commands
// in temp directories do not write to the hook's repository branch.
beforeAll(() => {
  delete process.env.GIT_DIR;
  delete process.env.GIT_WORK_TREE;
  delete process.env.GIT_INDEX_FILE;
});

describe('git utilities', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'squads-git-test-'));
    // Clear GIT_DIR/GIT_WORK_TREE so git commands in temp dirs don't
    // accidentally operate on the squads-cli repo (hook recursion bug)
    delete process.env.GIT_DIR;
    delete process.env.GIT_WORK_TREE;
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  describe('checkGitStatus', () => {
    it('returns isGitRepo: false for non-git directory', async () => {
      const result = await checkGitStatus(tempDir);
      expect(result.isGitRepo).toBe(false);
      expect(result.hasRemote).toBe(false);
      expect(result.isDirty).toBe(false);
    });

    it('returns isGitRepo: true for git directory', async () => {
      execSync('git init', { cwd: tempDir, stdio: 'pipe' });
      const result = await checkGitStatus(tempDir);
      expect(result.isGitRepo).toBe(true);
    });

    it('detects branch name', async () => {
      execSync('git init', { cwd: tempDir, stdio: 'pipe' });
      execSync('git config user.email "test@test.com"', { cwd: tempDir, stdio: 'pipe' });
      execSync('git config user.name "Test"', { cwd: tempDir, stdio: 'pipe' });
      writeFileSync(join(tempDir, 'test.txt'), 'hello');
      execSync('git add . && git commit -m "initial"', { cwd: tempDir, stdio: 'pipe' });

      const result = await checkGitStatus(tempDir);
      expect(result.branch).toMatch(/main|master/);
    });

    it('detects uncommitted changes', async () => {
      execSync('git init', { cwd: tempDir, stdio: 'pipe' });
      execSync('git config user.email "test@test.com"', { cwd: tempDir, stdio: 'pipe' });
      execSync('git config user.name "Test"', { cwd: tempDir, stdio: 'pipe' });
      writeFileSync(join(tempDir, 'test.txt'), 'hello');
      execSync('git add . && git commit -m "initial"', { cwd: tempDir, stdio: 'pipe' });

      // Create uncommitted change
      writeFileSync(join(tempDir, 'test.txt'), 'modified');

      const result = await checkGitStatus(tempDir);
      expect(result.isDirty).toBe(true);
      expect(result.uncommittedCount).toBeGreaterThan(0);
    });

    it('detects clean working tree', async () => {
      execSync('git init', { cwd: tempDir, stdio: 'pipe' });
      execSync('git config user.email "test@test.com"', { cwd: tempDir, stdio: 'pipe' });
      execSync('git config user.name "Test"', { cwd: tempDir, stdio: 'pipe' });
      writeFileSync(join(tempDir, 'test.txt'), 'hello');
      execSync('git add . && git commit -m "initial"', { cwd: tempDir, stdio: 'pipe' });

      const result = await checkGitStatus(tempDir);
      expect(result.isDirty).toBe(false);
      expect(result.uncommittedCount).toBe(0);
    });
  });

  describe('checkGitStatusAsync (alias)', () => {
    it('is the same function as checkGitStatus', () => {
      expect(checkGitStatusAsync).toBe(checkGitStatus);
    });

    it('returns isGitRepo: false for non-git directory', async () => {
      const result = await checkGitStatusAsync(tempDir);
      expect(result.isGitRepo).toBe(false);
      expect(result.hasRemote).toBe(false);
      expect(result.isDirty).toBe(false);
    });

    it('returns isGitRepo: true for git directory', async () => {
      execSync('git init', { cwd: tempDir, stdio: 'pipe' });
      const result = await checkGitStatusAsync(tempDir);
      expect(result.isGitRepo).toBe(true);
    });

    it('detects branch name', async () => {
      execSync('git init', { cwd: tempDir, stdio: 'pipe' });
      execSync('git config user.email "test@test.com"', { cwd: tempDir, stdio: 'pipe' });
      execSync('git config user.name "Test"', { cwd: tempDir, stdio: 'pipe' });
      writeFileSync(join(tempDir, 'test.txt'), 'hello');
      execSync('git add . && git commit -m "initial"', { cwd: tempDir, stdio: 'pipe' });

      const result = await checkGitStatusAsync(tempDir);
      expect(result.branch).toMatch(/main|master/);
    });

    it('detects uncommitted changes', async () => {
      execSync('git init', { cwd: tempDir, stdio: 'pipe' });
      execSync('git config user.email "test@test.com"', { cwd: tempDir, stdio: 'pipe' });
      execSync('git config user.name "Test"', { cwd: tempDir, stdio: 'pipe' });
      writeFileSync(join(tempDir, 'test.txt'), 'hello');
      execSync('git add . && git commit -m "initial"', { cwd: tempDir, stdio: 'pipe' });

      // Create uncommitted change
      writeFileSync(join(tempDir, 'test.txt'), 'modified');

      const result = await checkGitStatusAsync(tempDir);
      expect(result.isDirty).toBe(true);
      expect(result.uncommittedCount).toBeGreaterThan(0);
    });
  });

  describe('initGitRepo', () => {
    it('initializes a git repository in an empty directory', async () => {
      const result = await initGitRepo(tempDir);
      expect(result).toBe(true);
      expect(existsSync(join(tempDir, '.git'))).toBe(true);
    });

    it('returns true for already initialized repo', async () => {
      execSync('git init', { cwd: tempDir, stdio: 'pipe' });
      const result = await initGitRepo(tempDir);
      // Git reinit succeeds silently
      expect(result).toBe(true);
    });

    it('returns false for invalid directory', async () => {
      const result = await initGitRepo('/nonexistent/path/that/does/not/exist');
      expect(result).toBe(false);
    });
  });

  describe('getRepoName', () => {
    it('parses SSH URL format', () => {
      const result = getRepoName('git@github.com:user/repo.git');
      expect(result).toBe('user/repo');
    });

    it('parses HTTPS URL format', () => {
      const result = getRepoName('https://github.com/user/repo.git');
      expect(result).toBe('user/repo');
    });

    it('handles URL without .git suffix', () => {
      const result = getRepoName('https://github.com/user/repo');
      expect(result).toBe('user/repo');
    });

    it('handles SSH URL without .git suffix', () => {
      const result = getRepoName('git@github.com:user/repo');
      expect(result).toBe('user/repo');
    });

    it('returns null for undefined input', () => {
      const result = getRepoName(undefined);
      expect(result).toBeNull();
    });

    it('returns null for empty string', () => {
      const result = getRepoName('');
      expect(result).toBeNull();
    });

    it('handles repos with dashes and underscores', () => {
      const result = getRepoName('git@github.com:my-org/my_repo-name.git');
      expect(result).toBe('my-org/my_repo-name');
    });

    it('handles GitLab SSH URLs', () => {
      const result = getRepoName('git@gitlab.com:group/project.git');
      expect(result).toBe('group/project');
    });

    it('handles nested paths for GitLab subgroups', () => {
      // Note: This tests the current behavior - only captures last two segments
      const result = getRepoName('git@gitlab.com:group/subgroup/project.git');
      expect(result).toBe('subgroup/project');
    });
  });

  describe('performance', () => {
    it('checkGitStatus completes in reasonable time', async () => {
      execSync('git init', { cwd: tempDir, stdio: 'pipe' });
      execSync('git config user.email "test@test.com"', { cwd: tempDir, stdio: 'pipe' });
      execSync('git config user.name "Test"', { cwd: tempDir, stdio: 'pipe' });
      writeFileSync(join(tempDir, 'test.txt'), 'hello');
      execSync('git add . && git commit -m "initial"', { cwd: tempDir, stdio: 'pipe' });

      const start = Date.now();
      for (let i = 0; i < 10; i++) {
        await checkGitStatus(tempDir);
      }
      const elapsed = Date.now() - start;

      // 10 calls should complete in under 5 seconds
      expect(elapsed).toBeLessThan(5000);
    });

    it('parallel calls work correctly', async () => {
      execSync('git init', { cwd: tempDir, stdio: 'pipe' });
      execSync('git config user.email "test@test.com"', { cwd: tempDir, stdio: 'pipe' });
      execSync('git config user.name "Test"', { cwd: tempDir, stdio: 'pipe' });
      writeFileSync(join(tempDir, 'test.txt'), 'hello');
      execSync('git add . && git commit -m "initial"', { cwd: tempDir, stdio: 'pipe' });

      const start = Date.now();
      await Promise.all(
        Array(10).fill(null).map(() => checkGitStatus(tempDir))
      );
      const elapsed = Date.now() - start;

      expect(elapsed).toBeLessThan(5000);
    });
  });
});
