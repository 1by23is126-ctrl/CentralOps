import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { TextEncoder, TextDecoder } from 'util';

global.TextEncoder = TextEncoder;
global.TextDecoder = TextDecoder;

jest.mock('recharts', () => ({
  ResponsiveContainer: ({ children }) => <div data-testid="chart-container">{children}</div>,
  BarChart: ({ children }) => <div>{children}</div>,
  Bar: () => <div />,
  XAxis: () => <div />,
  YAxis: () => <div />,
  Tooltip: () => <div />,
  CartesianGrid: () => <div />
}));

jest.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    isAuthenticated: true,
    user: { id: '1', name: 'Arjun Rao', email: 'arjun.rao@nexoratech.in', role: 'admin' }
  })
}));

const mockApiGet = jest.fn();
const mockApiPost = jest.fn();
const mockApiDelete = jest.fn();

jest.mock('../services/api', () => ({
  __esModule: true,
  default: {
    get: (...args) => mockApiGet(...args),
    post: (...args) => mockApiPost(...args),
    delete: (...args) => mockApiDelete(...args)
  }
}));

import { AIAssistantProvider } from '../context/AIAssistantContext';
import AIAssistantWidget from '../components/AIAssistantWidget';
import { AIMessageRenderer } from '../components/AIMessageRenderer';
import AIHub from '../pages/AIHub';

global.IS_REACT_ACT_ENVIRONMENT = true;

if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = jest.fn();
}

function makeSseResponse(events) {
  const payload = events.map((e) => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`).join('');
  const encoder = new TextEncoder();
  const bytes = encoder.encode(payload);
  let consumed = false;
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'text/event-stream' },
    body: {
      getReader: () => ({
        read: async () => {
          if (consumed) return { done: true, value: undefined };
          consumed = true;
          return { done: false, value: bytes };
        }
      })
    }
  };
}

describe('CentralOps AI Frontend Components', () => {
  let container;
  let root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    localStorage.setItem('token', 'test-jwt');
    mockApiGet.mockReset();
    mockApiPost.mockReset();
    mockApiDelete.mockReset();
    global.fetch = jest.fn();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    localStorage.clear();
  });

  test('AIMessageRenderer displays timestamps, markdown, providerWarning, and pendingAction controls', async () => {
    const onConfirmAction = jest.fn();
    const message = {
      id: 'm1',
      role: 'assistant',
      content: '### Engineering Summary\n1. First item\n2. Second item',
      provider: 'local-engine',
      model: 'centralops-grounded-v2',
      providerWarning: 'External AI provider unavailable; answered using grounded local engine.',
      createdAt: '2026-12-08T10:30:00.000Z',
      citations: [{ title: 'Tasks', detail: '10 active', route: '/tasks' }],
      pendingAction: {
        confirmationId: 'conf-1',
        status: 'pending',
        actionLabel: 'Create New Task',
        summary: 'Create task "Audit OAuth" assigned to Ananya Menon.',
        warnings: []
      }
    };

    await act(async () => {
      root.render(
        <MemoryRouter>
          <AIMessageRenderer
            message={message}
            conversationId="conv-1"
            onConfirmAction={onConfirmAction}
            actionBusyId={null}
          />
        </MemoryRouter>
      );
    });

    expect(container.textContent).toContain('Engineering Summary');
    expect(container.textContent).toContain('External AI provider unavailable');
    expect(container.textContent).toContain('Create New Task');
    expect(container.querySelector('ol')).not.toBeNull();

    const confirmBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Confirm & Execute'));
    await act(async () => {
      confirmBtn.click();
    });
    expect(onConfirmAction).toHaveBeenCalledWith('conv-1', 'conf-1', 'confirm');
  });

  test('AIAssistantWidget handles SSE streaming, error display + Retry without duplicate requests', async () => {
    mockApiGet.mockImplementation((url) => {
      if (url === '/ai/config') return Promise.resolve({ data: { data: { config: { activeProvider: 'local-engine' } } } });
      if (url === '/ai/conversations') return Promise.resolve({ data: { data: { conversations: [] } } });
      return Promise.resolve({ data: { data: {} } });
    });

    // First fetch fails with 500 -> must NOT fall back to /ai/chat duplicate request
    global.fetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      headers: { get: () => 'application/json' },
      json: async () => ({ message: 'AI backend temporarily unavailable' })
    });

    await act(async () => {
      root.render(
        <MemoryRouter>
          <AIAssistantProvider>
            <AIAssistantWidget />
          </AIAssistantProvider>
        </MemoryRouter>
      );
    });

    const trigger = container.querySelector('[data-testid="ai-floating-trigger"]');
    await act(async () => {
      trigger.click();
    });

    const input = container.querySelector('input[placeholder*="Ask a question"]');
    const form = input.closest('form');
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'Show me all overdue tasks.');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(container.textContent).toContain('AI backend temporarily unavailable');
    expect(mockApiPost).not.toHaveBeenCalledWith('/ai/chat', expect.anything());

    // Now mock SSE success for Retry
    const convPayload = {
      id: 'c-new',
      title: 'Show me all overdue tasks.',
      messages: [
        { id: 'u1', role: 'user', content: 'Show me all overdue tasks.', createdAt: '2026-12-08T10:31:00.000Z' },
        { id: 'a1', role: 'assistant', content: '### Overdue Tasks (20 total)', createdAt: '2026-12-08T10:31:01.000Z' }
      ]
    };
    global.fetch.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'chunk', data: { delta: '### Overdue Tasks ' } },
        { event: 'done', data: { conversation: convPayload, message: convPayload.messages[1] } }
      ])
    );

    const retryBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Retry'));
    expect(retryBtn).toBeTruthy();
    await act(async () => {
      retryBtn.click();
    });

    expect(container.textContent).toContain('Overdue Tasks (20 total)');
  });

  test('AIHub Risk & Workload tab renders workloadInsights.members', async () => {
    mockApiGet.mockImplementation((url) => {
      if (url === '/ai/config') return Promise.resolve({ data: { data: { config: { activeProvider: 'local-engine' } } } });
      if (url === '/ai/conversations') return Promise.resolve({ data: { data: { conversations: [] } } });
      if (url === '/ai/overview') {
        return Promise.resolve({
          data: {
            data: {
              overview: {
                health: { overall: 74, healthLabel: 'Attention Needed', factors: [] },
                taskRiskAnalysis: { summary: { activeTotal: 2 }, flaggedTasks: [] },
                workloadInsights: {
                  members: [
                    { userId: '8', name: 'Aditya Pillai', department: 'Engineering', activeTasks: 17, estimatedHours: 240, loadStatus: 'overloaded' }
                  ]
                },
                recommendations: []
              }
            }
          }
        });
      }
      return Promise.resolve({ data: { data: {} } });
    });

    await act(async () => {
      root.render(
        <MemoryRouter>
          <AIAssistantProvider>
            <AIHub />
          </AIAssistantProvider>
        </MemoryRouter>
      );
    });

    const riskTab = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Risk & Workload'));
    await act(async () => {
      riskTab.click();
    });

    expect(container.textContent).toContain('Aditya Pillai');
    expect(container.textContent).toContain('overloaded');
  });

  test('AIHub Assistant tab renders welcome screen, suggested prompts, pinned composer, and insights toggle', async () => {
    mockApiGet.mockImplementation((url) => {
      if (url === '/ai/config') return Promise.resolve({ data: { data: { config: { activeProvider: 'local-engine' } } } });
      if (url === '/ai/conversations') return Promise.resolve({ data: { data: { conversations: [] } } });
      if (url === '/ai/overview') {
        return Promise.resolve({
          data: {
            data: {
              overview: {
                health: { overall: 86, healthLabel: 'Healthy', factors: [{ label: 'Tasks', score: 88 }] },
                taskRiskAnalysis: { summary: { activeTotal: 2 }, flaggedTasks: [] },
                workloadInsights: { members: [] },
                recommendations: [{ id: 'r1', title: 'Review SLA', description: 'Check pending tasks.', route: '/tasks' }]
              }
            }
          }
        });
      }
      return Promise.resolve({ data: { data: {} } });
    });

    await act(async () => {
      root.render(
        <MemoryRouter>
          <AIAssistantProvider>
            <AIHub />
          </AIAssistantProvider>
        </MemoryRouter>
      );
    });

    expect(container.textContent).toContain('How can I help with operations, Arjun?');
    expect(container.textContent).toContain('How many employees are currently active?');
    const queryInput = container.querySelector('[data-testid="ai-query-input"]');
    const querySubmit = container.querySelector('[data-testid="ai-query-submit"]');
    expect(queryInput).not.toBeNull();
    expect(querySubmit).not.toBeNull();

    const toggleHistoryBtn = container.querySelector('button[aria-label="Toggle conversation history"]');
    expect(toggleHistoryBtn).not.toBeNull();
    await act(async () => {
      toggleHistoryBtn.click();
    });
    expect(container.querySelector('aside[aria-label="Conversation history"]').className).toContain('w-0');

    const insightsBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Insights'));
    expect(insightsBtn).toBeTruthy();
    await act(async () => {
      insightsBtn.click();
    });
    expect(container.textContent).toContain('AI Recommendations');
    expect(container.textContent).toContain('Review SLA');
  });

  test('AIMessageRenderer spacious mode renders code block copy and regenerate action', async () => {
    const onRegenerate = jest.fn();
    const message = {
      id: 'm-spacious',
      role: 'assistant',
      content: '```sql\nSELECT * FROM tasks;\n```',
      provider: 'local-engine',
      model: 'centralops-grounded-v2',
      createdAt: '2026-12-08T10:30:00.000Z'
    };

    await act(async () => {
      root.render(
        <MemoryRouter>
          <AIMessageRenderer
            message={message}
            conversationId="conv-1"
            onRegenerate={onRegenerate}
            spacious
          />
        </MemoryRouter>
      );
    });

    const copyCodeBtn = container.querySelector('button[aria-label="Copy code block"]');
    expect(copyCodeBtn).not.toBeNull();

    const regenBtn = container.querySelector('button[aria-label="Regenerate response"]');
    expect(regenBtn).not.toBeNull();
    await act(async () => {
      regenBtn.click();
    });
    expect(onRegenerate).toHaveBeenCalledTimes(1);
  });
});
