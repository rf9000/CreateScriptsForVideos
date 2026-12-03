import { getBranchHead, getPullRequest, pullRequestIds } from '../sdk/azure-devops-client.ts';
import type { ProductProfile } from '../products/profile.ts';
import type { AppConfig, PullRequest, WorkItemRelation } from '../types/index.ts';

export interface PrSource {
  /** Absent for a build from the newest commit on main with no pull request. */
  prId?: number;
  sourceBranch: string;
  targetBranch: string;
  headCommit: string;
  /**
   * Set when the pull request is completed: the demo is built from the newest commit on the target
   * branch (`headCommit`), and this is the commit the pull request left there.
   */
  mergeCommit?: string;
}

/** 'PR 123' or 'main'. For log lines and failure texts. */
export function sourceLabel(source: PrSource): string {
  return source.prId === undefined ? 'main' : `PR ${source.prId}`;
}

export interface SourceSelection {
  /** Undefined = main, as today. */
  source?: PrSource;
  /** Lines for the comment about PRs that were not used. */
  notes: string[];
}

export class SourceError extends Error {
  override readonly name = 'SourceError';
}

const HEADS = 'refs/heads/';
const MAIN = `${HEADS}main`;

function stripHeads(ref: string): string {
  return ref.startsWith(HEADS) ? ref.slice(HEADS.length) : ref;
}

async function readOrThrow(
  config: AppConfig,
  id: number,
  readPr: (config: AppConfig, id: number) => Promise<PullRequest>,
): Promise<PullRequest> {
  try {
    return await readPr(config, id);
  } catch (error) {
    const status = (error as { status?: unknown }).status;
    if (status === 401 || status === 403) {
      throw new SourceError(
        `could not read PR ${id} (HTTP ${status}): AZURE_DEVOPS_PAT needs the Code (Read) scope`,
      );
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new SourceError(`could not read PR ${id}: ${message}`);
  }
}

/**
 * Picks what a demo is built from: the newest active pull request to main, else the newest commit
 * on main when a linked pull request is completed (merged, but not in a released app yet). No
 * source means the released apps.
 */
export async function selectSource(
  config: AppConfig,
  product: ProductProfile,
  relations: WorkItemRelation[] | undefined,
  readPr: (config: AppConfig, id: number) => Promise<PullRequest> = getPullRequest,
  readHead: (config: AppConfig, repository: string, branch: string) => Promise<string> = getBranchHead,
): Promise<SourceSelection> {
  if (!config.prBranchDemos || !product.adoRepository) return { notes: [] };
  const ids = pullRequestIds(relations);
  if (ids.length === 0) return { notes: [] };

  const repository = product.adoRepository.toLowerCase();
  const notes: string[] = [];
  const usable: PullRequest[] = [];
  const completed: PullRequest[] = [];
  for (const id of ids) {
    const pr = await readOrThrow(config, id, readPr);
    if (pr.repositoryName.toLowerCase() !== repository) continue;
    if (pr.status === 'completed' && pr.targetRefName === MAIN && pr.mergeCommit) completed.push(pr);
    if (pr.status !== 'active') continue;
    if (pr.targetRefName !== MAIN) {
      notes.push(`PR ${pr.id} targets ${stripHeads(pr.targetRefName)} and was not used.`);
      continue;
    }
    usable.push(pr);
  }
  if (usable.length === 0) {
    const merged = completed.sort((a, b) => b.id - a.id)[0];
    if (!merged) return { notes };
    const branch = stripHeads(MAIN);
    let headCommit: string;
    try {
      headCommit = await readHead(config, product.adoRepository, branch);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new SourceError(`could not read the newest commit on ${branch} for completed PR ${merged.id}: ${message}`);
    }
    return {
      source: { prId: merged.id, sourceBranch: branch, targetBranch: branch, headCommit, mergeCommit: merged.mergeCommit },
      notes,
    };
  }

  usable.sort((a, b) => b.id - a.id);
  const [chosen, ...others] = usable as [PullRequest, ...PullRequest[]];
  if (others.length > 0) {
    const list = others.map((pr) => pr.id).sort((a, b) => a - b).join(', ');
    notes.push(`Other open PRs on this item were not used: ${list}.`);
  }
  return {
    source: {
      prId: chosen.id,
      sourceBranch: stripHeads(chosen.sourceRefName),
      targetBranch: stripHeads(chosen.targetRefName),
      headCommit: chosen.headCommit,
    },
    notes,
  };
}

/** The newest commit on main as a source with no pull request. Throws SourceError. */
export async function mainSource(
  config: AppConfig,
  product: ProductProfile,
  readHead: (config: AppConfig, repository: string, branch: string) => Promise<string> = getBranchHead,
): Promise<PrSource> {
  if (!config.prBranchDemos) {
    throw new SourceError('the demo seam needs a build from source, and PR_BRANCH_DEMOS is false');
  }
  if (!product.adoRepository) {
    throw new SourceError(`the demo seam needs a build from source, and product "${product.key}" has no adoRepository`);
  }
  const branch = stripHeads(MAIN);
  let headCommit: string;
  try {
    headCommit = await readHead(config, product.adoRepository, branch);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new SourceError(`could not read the newest commit on ${branch}: ${message}`);
  }
  return { sourceBranch: branch, targetBranch: branch, headCommit };
}
