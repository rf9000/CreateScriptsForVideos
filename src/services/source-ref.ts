import { getPullRequest, pullRequestIds } from '../sdk/azure-devops-client.ts';
import type { ProductProfile } from '../products/profile.ts';
import type { AppConfig, PullRequest, WorkItemRelation } from '../types/index.ts';

export interface PrSource {
  prId: number;
  sourceBranch: string;
  targetBranch: string;
  headCommit: string;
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

/** Picks the pull request a demo is built from; no source means main. */
export async function selectSource(
  config: AppConfig,
  product: ProductProfile,
  relations: WorkItemRelation[] | undefined,
  readPr: (config: AppConfig, id: number) => Promise<PullRequest> = getPullRequest,
): Promise<SourceSelection> {
  if (!config.prBranchDemos || !product.adoRepository) return { notes: [] };
  const ids = pullRequestIds(relations);
  if (ids.length === 0) return { notes: [] };

  const repository = product.adoRepository.toLowerCase();
  const notes: string[] = [];
  const usable: PullRequest[] = [];
  for (const id of ids) {
    const pr = await readOrThrow(config, id, readPr);
    if (pr.status !== 'active') continue;
    if (pr.repositoryName.toLowerCase() !== repository) continue;
    if (pr.targetRefName !== MAIN) {
      notes.push(`PR ${pr.id} targets ${stripHeads(pr.targetRefName)} and was not used.`);
      continue;
    }
    usable.push(pr);
  }
  if (usable.length === 0) return { notes };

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
