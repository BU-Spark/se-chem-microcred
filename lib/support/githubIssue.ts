import type { SupportCategory } from '@prisma/client';

import { CATEGORY_LABELS, issueSummary, neutralizeMentions, scrubPersonalDetails } from '@/lib/support/ticketRules';

const DEFAULT_REPO = 'BU-Spark/se-chem-microcred';
const GITHUB_TIMEOUT_MS = 10_000;

export const GITHUB_NOT_CONFIGURED = 'GitHub is not configured (GITHUB_SUPPORT_TOKEN is not set).';

export type SupportIssueInput = {
  ticketId: string;
  category: SupportCategory;
  description: string;
  attachmentCount: number;
  page?: string | null;
  userAgent?: string | null;
};

export type SupportIssueResult =
  | { status: 'CREATED'; number: number; nodeId: string; url: string }
  | { status: 'FAILED'; error: string };

export function supportIssueLabels(category: SupportCategory): string[] {
  const labels = ['support', 'needs-triage', `type:${category.toLowerCase()}`];
  if (category === 'CRASH') labels.push('priority:high');
  return labels;
}

export function supportIssueTitle(category: SupportCategory, description: string) {
  return `[Support][${CATEGORY_LABELS[category]}] ${issueSummary(description)}`;
}

// A code fence longer than any backtick run in the text, so the description
// renders verbatim: no markdown, links, images or mentions from user input.
function fenced(text: string) {
  const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(Math.max(3, longestRun + 1));
  return `${fence}text\n${text}\n${fence}`;
}

// The repo is public: the body carries the problem, never who reported it.
// The hidden marker ties the issue back to its SupportTicket row.
export function supportIssueBody(input: SupportIssueInput) {
  const description = neutralizeMentions(scrubPersonalDetails(input.description));
  const attachments =
    input.attachmentCount > 0
      ? `${input.attachmentCount} file(s): in the support inbox under ticket \`${input.ticketId}\`. Not posted here because the repo is public.`
      : 'None';
  const rows = [
    `| **Ticket** | \`${input.ticketId}\` |`,
    `| **Category** | ${CATEGORY_LABELS[input.category]} |`,
    input.page ? `| **Reported from** | \`${input.page.replace(/[`|]/g, '')}\` |` : null,
    input.userAgent ? `| **Browser** | \`${input.userAgent.replace(/[`|]/g, '').slice(0, 200)}\` |` : null,
    `| **Attachments** | ${attachments} |`,
  ].filter(Boolean);

  return [
    `<!-- support-ticket: ${input.ticketId} -->`,
    '| | |',
    '|---|---|',
    ...rows,
    '',
    '### Description',
    '',
    fenced(description),
    '',
    '_Created automatically from the in-app support form. Personal details were removed; the full ticket is in the support inbox._',
  ].join('\n');
}

function repoPath() {
  const repo = (process.env.GITHUB_SUPPORT_REPO || DEFAULT_REPO).trim();
  return /^[\w.-]+\/[\w.-]+$/.test(repo) ? repo : DEFAULT_REPO;
}

// Never throws: a failure is recorded on the ticket, which is already saved
// and emailed, so nothing the student sent is lost.
export async function createSupportIssue(input: SupportIssueInput): Promise<SupportIssueResult> {
  const token = process.env.GITHUB_SUPPORT_TOKEN;
  if (!token) {
    console.warn(`[support] GITHUB_SUPPORT_TOKEN not set; no issue for ticket ${input.ticketId}.`);
    return { status: 'FAILED', error: GITHUB_NOT_CONFIGURED };
  }

  try {
    const response = await fetch(`https://api.github.com/repos/${repoPath()}/issues`, {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'User-Agent': 'checkd-support-form',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: JSON.stringify({
        title: supportIssueTitle(input.category, input.description),
        body: supportIssueBody(input),
        labels: supportIssueLabels(input.category),
      }),
      signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
    });

    const payload = (await response.json().catch(() => null)) as {
      number?: number;
      node_id?: string;
      html_url?: string;
      message?: string;
    } | null;

    if (!response.ok || !payload?.number || !payload.html_url) {
      const error = `GitHub ${response.status}: ${payload?.message ?? response.statusText}`;
      console.error(`[support] issue for ticket ${input.ticketId} failed:`, error);
      return { status: 'FAILED', error };
    }
    return { status: 'CREATED', number: payload.number, nodeId: payload.node_id ?? '', url: payload.html_url };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown GitHub error';
    console.error(`[support] issue for ticket ${input.ticketId} threw:`, message);
    return { status: 'FAILED', error: message };
  }
}
