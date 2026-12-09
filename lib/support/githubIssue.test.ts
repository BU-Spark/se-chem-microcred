/** @jest-environment node */

import { courseCreationRequestMessage } from './ticketRules';
import {
  GITHUB_NOT_CONFIGURED,
  createSupportIssue,
  supportIssueBody,
  supportIssueLabels,
  supportIssueTitle,
  type SupportIssueInput,
} from './githubIssue';

const input: SupportIssueInput = {
  ticketId: 'tkt_1',
  category: 'CRASH',
  description: 'Page crashed for jane@bu.edu (U12345678) @octocat\n```\n![x](https://evil.example/track.png)',
  attachmentCount: 2,
  page: '/badges/abc',
  userAgent: 'Mozilla/5.0',
};

const mockFetch = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  global.fetch = mockFetch as unknown as typeof fetch;
  process.env.GITHUB_SUPPORT_TOKEN = 'github_pat_test';
  delete process.env.GITHUB_SUPPORT_REPO;
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('issue content', () => {
  it('labels by category and flags crashes as high priority', () => {
    expect(supportIssueLabels('CRASH')).toEqual(['support', 'needs-triage', 'type:crash', 'priority:high']);
    expect(supportIssueLabels('VISUAL')).toEqual(['support', 'needs-triage', 'type:visual']);
  });

  it('builds a scrubbed title', () => {
    expect(supportIssueTitle('CRASH', input.description)).toBe(
      '[Support][Crash] Page crashed for [email removed] ([BU ID removed]) @​octocat'
    );
  });

  it('keeps personal details and markdown out of the public body', () => {
    const body = supportIssueBody(input);
    expect(body).not.toContain('jane@bu.edu');
    expect(body).not.toContain('U12345678');
    expect(body).not.toContain('@octocat');
    expect(body).toContain('<!-- support-ticket: tkt_1 -->');
    expect(body).toContain('2 file(s)');
    // The description's own ``` cannot close the fence around it.
    expect(body).toContain('````text\n');
  });
});

describe('course creation request issues', () => {
  it('keep the requesting email out of the public issue', () => {
    const request = {
      ...input,
      category: 'COURSE_CREATION' as const,
      description: courseCreationRequestMessage('prof@bu.edu'),
    };
    expect(supportIssueLabels('COURSE_CREATION')).toEqual(['support', 'needs-triage', 'type:course_creation']);
    expect(supportIssueTitle('COURSE_CREATION', request.description)).toBe(
      '[Support][Course creation request] Course creation access request'
    );
    const body = supportIssueBody(request);
    expect(body).not.toContain('prof@bu.edu');
    expect(body).toContain('Account email: [email removed]');
  });
});

describe('createSupportIssue', () => {
  it('fails cleanly without a token and never calls GitHub', async () => {
    delete process.env.GITHUB_SUPPORT_TOKEN;
    expect(await createSupportIssue(input)).toEqual({ status: 'FAILED', error: GITHUB_NOT_CONFIGURED });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('creates the issue and returns its number, node id and url', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => ({ number: 42, node_id: 'I_42', html_url: 'https://github.com/BU-Spark/x/issues/42' }),
    });

    const result = await createSupportIssue(input);

    expect(result).toEqual({
      status: 'CREATED',
      number: 42,
      nodeId: 'I_42',
      url: 'https://github.com/BU-Spark/x/issues/42',
    });
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('https://api.github.com/repos/BU-Spark/se-chem-microcred/issues');
    expect(init.headers.Authorization).toBe('Bearer github_pat_test');
    expect(JSON.parse(init.body).labels).toContain('priority:high');
  });

  it('reports GitHub errors instead of throwing', async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 401,
      statusText: 'Unauthorized',
      json: async () => ({ message: 'Bad credentials' }),
    });
    expect(await createSupportIssue(input)).toEqual({ status: 'FAILED', error: 'GitHub 401: Bad credentials' });

    mockFetch.mockRejectedValue(new Error('network down'));
    expect(await createSupportIssue(input)).toEqual({ status: 'FAILED', error: 'network down' });
  });
});
