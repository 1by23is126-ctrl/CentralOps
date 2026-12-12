import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { TextEncoder, TextDecoder } from 'util';

global.TextEncoder = TextEncoder;
global.TextDecoder = TextDecoder;

jest.mock('recharts', () => ({
  ResponsiveContainer: ({ children }) => <div>{children}</div>,
  BarChart: ({ children }) => <div>{children}</div>,
  Bar: () => <div />,
  XAxis: () => <div />,
  YAxis: () => <div />,
  Tooltip: () => <div />,
  CartesianGrid: () => <div />
}));

let mockAuthUser = {
  id: '1',
  name: 'Arjun Rao',
  email: 'arjun.rao@nexoratech.in',
  role: 'admin'
};

jest.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    isAuthenticated: true,
    user: mockAuthUser
  })
}));

const mockApiGet = jest.fn();
const mockApiPost = jest.fn();
const mockApiPut = jest.fn();
const mockApiDelete = jest.fn();

jest.mock('../services/api', () => ({
  __esModule: true,
  default: {
    get: (...args) => mockApiGet(...args),
    post: (...args) => mockApiPost(...args),
    put: (...args) => mockApiPut(...args),
    delete: (...args) => mockApiDelete(...args)
  }
}));

import { AIAssistantProvider } from '../context/AIAssistantContext';
import AIHub from '../pages/AIHub';
import { AIMessageRenderer } from '../components/AIMessageRenderer';
import { resolveUnifiedCommandState } from '../components/ai/AcousticCommandBar';

global.IS_REACT_ACT_ENVIRONMENT = true;

if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = jest.fn();
}

function makeControlledSseResponse(chunks) {
  const encoders = new TextEncoder();
  let idx = 0;
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'text/event-stream' },
    body: {
      getReader: () => ({
        read: async () => {
          if (idx >= chunks.length) return { done: true, value: undefined };
          const chunk = chunks[idx++];
          const payload = chunk
            .map((e) => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`)
            .join('');
          return { done: false, value: encoders.encode(payload) };
        }
      })
    }
  };
}

describe('Phase 5 — Quiet Workbench AI Command Center', () => {
  let container;
  let root;
  let activeRecognitionInstance = null;

  class MockSpeechRecognition {
    constructor() {
      this.lang = 'en-US';
      this.continuous = false;
      this.interimResults = false;
      this.onstart = null;
      this.onresult = null;
      this.onerror = null;
      this.onend = null;
      activeRecognitionInstance = this;
    }
    start() {
      if (this.onstart) this.onstart();
    }
    stop() {
      if (this.onend) this.onend();
    }
    abort() {
      if (this.onend) this.onend();
    }
  }

  const flush = async (ticks = 4) => {
    for (let i = 0; i < ticks; i += 1) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
    }
  };

  beforeEach(() => {
    mockAuthUser = {
      id: '1',
      name: 'Arjun Rao',
      email: 'arjun.rao@nexoratech.in',
      role: 'admin'
    };
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    localStorage.setItem('token', 'test-jwt');
    activeRecognitionInstance = null;
    window.SpeechRecognition = MockSpeechRecognition;
    mockApiGet.mockReset();
    mockApiPost.mockReset();
    mockApiPut.mockReset();
    mockApiDelete.mockReset();
    global.fetch = jest.fn();

    mockApiGet.mockImplementation((url) => {
      if (url === '/ai/config') {
        return Promise.resolve({
          data: { data: { config: { activeProvider: 'openai', voiceInputSupported: true } } }
        });
      }
      if (url === '/ai/conversations') {
        return Promise.resolve({ data: { data: { conversations: [] } } });
      }
      if (url === '/ai/overview') {
        return Promise.resolve({
          data: {
            data: {
              overview: {
                health: {
                  overall: 84,
                  healthLabel: 'Healthy',
                  factors: [{ label: 'SLA Compliance', score: 91 }]
                },
                taskRiskAnalysis: { summary: { activeTotal: 4 }, flaggedTasks: [] },
                workloadInsights: { members: [] },
                recommendations: [
                  {
                    id: 'rec-1',
                    title: 'Escalate critical SLA',
                    description: 'INC-101 is within 20 minutes of response breach.',
                    route: '/incidents',
                    actionLabel: 'Inspect'
                  }
                ]
              }
            }
          }
        });
      }
      if (url === '/automations') {
        return Promise.resolve({
          data: {
            data: {
              rules: [
                {
                  id: 'rule-1',
                  name: 'Critical SLA Warning',
                  enabled: true,
                  triggerType: 'threshold',
                  scope: 'global',
                  lastStatus: 'succeeded'
                }
              ]
            }
          }
        });
      }
      if (url === '/automations/kill-switch') {
        return Promise.resolve({
          data: {
            data: {
              killSwitch: { automationEnabled: true }
            }
          }
        });
      }
      if (url === '/automations/runs') {
        return Promise.resolve({
          data: {
            data: {
              runs: [
                {
                  id: 'run-approve-1',
                  ruleId: 'rule-1',
                  ruleName: 'Critical SLA Warning',
                  status: 'awaiting_approval',
                  matchedTargets: [{ id: 'inc-1' }],
                  approvalRequest: { targetSummary: 'Notify Engineering Manager for INC-101' },
                  startedAt: '2026-12-12T08:00:00Z'
                },
                {
                  id: 'run-fail-1',
                  ruleId: 'rule-1',
                  ruleName: 'Overdue Task Digest',
                  status: 'failed',
                  error: 'SMTP relay unavailable',
                  startedAt: '2026-12-12T07:00:00Z'
                }
              ]
            }
          }
        });
      }
      return Promise.resolve({ data: { data: {} } });
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    localStorage.clear();
    delete window.SpeechRecognition;
  });

  test('resolves all 8 unified voice & execution states cleanly', () => {
    expect(resolveUnifiedCommandState({ isListening: false, isTranscribing: false, sending: false })).toBe('idle');
    expect(resolveUnifiedCommandState({ isListening: true, isTranscribing: false, sending: false })).toBe('listening');
    expect(resolveUnifiedCommandState({ isListening: true, isTranscribing: true, sending: false })).toBe('transcribing');
    expect(resolveUnifiedCommandState({ sending: true, executionPhase: 'processing' })).toBe('processing');
    expect(resolveUnifiedCommandState({ sending: true, executionPhase: 'executing' })).toBe('executing');
    expect(resolveUnifiedCommandState({ sending: false, executionPhase: 'awaiting_confirmation' })).toBe('awaiting_confirmation');
    expect(resolveUnifiedCommandState({ sending: false, executionPhase: 'completed' })).toBe('completed');
    expect(resolveUnifiedCommandState({ sending: false, executionPhase: 'failed', chatError: 'Timeout' })).toBe('failed');
  });

  test('tracks live voice states (Ready -> Listening -> Live Transcription -> Escape interrupt) with zero TTS', async () => {
    const speakSpy = jest.fn();
    window.speechSynthesis = { speak: speakSpy };

    await act(async () => {
      root.render(
        <MemoryRouter>
          <AIAssistantProvider>
            <AIHub />
          </AIAssistantProvider>
        </MemoryRouter>
      );
    });
    await flush();

    const badge = container.querySelector('[data-testid="ai-command-state-badge"]');
    expect(badge.textContent).toContain('Ready');

    const micBtn = container.querySelector('[data-testid="ai-voice-mic-btn"]');
    await act(async () => {
      micBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.querySelector('[data-testid="ai-command-state-badge"]').textContent).toContain('Listening');

    await act(async () => {
      activeRecognitionInstance.onresult({
        resultIndex: 0,
        results: {
          length: 1,
          0: { isFinal: false, 0: { transcript: 'show critical incidents' } }
        }
      });
    });

    expect(container.querySelector('[data-testid="ai-command-state-badge"]').textContent).toContain('Live Transcription');
    expect(container.querySelector('[data-testid="ai-voice-listening-indicator"]').textContent).toContain(
      'show critical incidents'
    );

    const textarea = container.querySelector('[data-testid="ai-query-input"]');
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[data-testid="ai-command-state-badge"]').textContent).toContain('Ready');
    expect(speakSpy).not.toHaveBeenCalled();
  });

  test('renders real SSE status progress in QuietWorkbenchSheet Live Plan and supports dismissing back to Focus Mode', async () => {
    mockApiPost.mockResolvedValue({
      data: { data: { conversation: { id: 'conv-sse-1', title: 'SLA Review', messages: [] } } }
    });

    global.fetch.mockResolvedValue(
      makeControlledSseResponse([
        [
          {
            event: 'status',
            data: {
              phase: 'executing',
              currentStep: 'get_incidents',
              label: 'Inspecting SLA deadlines',
              steps: [
                { toolName: 'get_incidents', label: 'Inspecting SLA deadlines', status: 'running' }
              ]
            }
          }
        ],
        [
          {
            event: 'done',
            data: {
              conversationId: 'conv-sse-1',
              conversation: {
                id: 'conv-sse-1',
                title: 'SLA Review',
                messages: [
                  { id: 'u1', role: 'user', content: 'Check critical incidents approaching SLA' },
                  {
                    id: 'a1',
                    role: 'assistant',
                    content: 'Found 1 critical incident approaching response SLA.',
                    actionResult: {
                      stepResults: [
                        {
                          toolName: 'get_incidents',
                          actionLabel: 'Inspect Incidents & SLAs',
                          status: 'succeeded',
                          message: 'Checked 1 active critical incident.'
                        }
                      ]
                    }
                  }
                ]
              },
              message: { id: 'a1', role: 'assistant', content: 'Found 1 critical incident approaching response SLA.' }
            }
          }
        ]
      ])
    );

    await act(async () => {
      root.render(
        <MemoryRouter>
          <AIAssistantProvider>
            <AIHub />
          </AIAssistantProvider>
        </MemoryRouter>
      );
    });
    await flush();

    // At rest, Context Sheet stays closed (Focus Mode)
    expect(container.querySelector('[data-testid="quiet-workbench-sheet"]')).toBeNull();

    const textarea = container.querySelector('[data-testid="ai-query-input"]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    await act(async () => {
      setter.call(textarea, 'Check critical incidents approaching SLA');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const submitBtn = container.querySelector('[data-testid="ai-query-submit"]');
    await act(async () => {
      submitBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush(6);

    // Live Plan auto-opened and populated from real backend stepResults
    const sheet = container.querySelector('[data-testid="quiet-workbench-sheet"]');
    expect(sheet).not.toBeNull();
    expect(sheet.textContent).toContain('Inspect Incidents & SLAs');
    expect(sheet.textContent).toContain('DONE');

    // Dismissing returns cleanly to Focus Mode
    const closeBtn = container.querySelector('button[aria-label="Close context sheet"]');
    await act(async () => {
      closeBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.querySelector('[data-testid="quiet-workbench-sheet"]')).toBeNull();
  });

  test('renders enhanced ApprovalCard and TelemetryStrip only when structured telemetry exists', async () => {
    const onConfirm = jest.fn();
    await act(async () => {
      root.render(
        <MemoryRouter>
          <div className="space-y-4">
            <AIMessageRenderer
              spacious
              conversationId="c1"
              onConfirmAction={onConfirm}
              message={{
                id: 'm1',
                role: 'assistant',
                content: 'Prepared bulk task escalation.',
                pendingAction: {
                  confirmationId: 'conf-bulk-1',
                  actionLabel: 'Bulk Task Escalation',
                  summary: 'Escalate 3 overdue tasks in Engineering.',
                  riskLevel: 'destructive',
                  isBulk: true,
                  affectedCount: 3,
                  affectedSummary: '3 tasks in Engineering',
                  warnings: ['Sends immediate manager alerts.'],
                  status: 'pending'
                }
              }}
            />
            <AIMessageRenderer
              spacious
              conversationId="c1"
              message={{
                id: 'm2',
                role: 'assistant',
                content: 'Month-over-month completion rose by 6%.',
                actionResult: {
                  record: {
                    monthOverMonth: {
                      currentPeriod: { completedTasks: 42, incidentsCreated: 3 },
                      deltas: { completionRateDeltaPct: 6, incidentDelta: -1 }
                    }
                  }
                }
              }}
            />
          </div>
        </MemoryRouter>
      );
    });

    const card = container.querySelector('[data-testid="ai-pending-action-card"]');
    expect(card.textContent).toContain('Destructive');
    expect(card.textContent).toContain('Bulk · 3');
    expect(card.textContent).toContain('3 tasks in Engineering');
    expect(card.textContent).toContain('Elevated RBAC & explicit confirmation required');

    const telemetry = container.querySelector('[data-testid="ai-telemetry-strip"]');
    expect(telemetry).not.toBeNull();
    expect(telemetry.textContent).toContain('42');
    expect(telemetry.textContent).toContain('+6%');
  });

  test('supports Automation Command Sheet actions for Admin and hides Automations for Employee role', async () => {
    mockApiPut.mockResolvedValue({ data: { data: { rule: { id: 'rule-1', enabled: false }, killSwitch: { automationEnabled: false } } } });
    mockApiPost.mockResolvedValue({ data: { data: { run: { id: 'run-approve-1', status: 'succeeded' } } } });

    await act(async () => {
      root.render(
        <MemoryRouter>
          <AIAssistantProvider>
            <AIHub />
          </AIAssistantProvider>
        </MemoryRouter>
      );
    });
    await flush();

    const autoBtn = container.querySelector('[data-testid="toggle-automations-sheet-btn"]');
    expect(autoBtn).not.toBeNull();
    expect(autoBtn.textContent).toContain('1');

    await act(async () => {
      autoBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    const sheet = container.querySelector('[data-testid="quiet-workbench-sheet"]');
    expect(sheet.textContent).toContain('Automation Kill Switch');
    expect(sheet.textContent).toContain('Critical SLA Warning');
    expect(sheet.textContent).toContain('Pending Approvals (1)');
    expect(sheet.textContent).toContain('SMTP relay unavailable');

    // Approve pending run
    const approveBtn = Array.from(sheet.querySelectorAll('button')).find((b) => b.textContent.includes('Approve'));
    await act(async () => {
      approveBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(mockApiPost).toHaveBeenCalledWith('/automations/runs/run-approve-1/approve', { notes: '' });

    // Unmount and re-mount as Employee — Automations governance tab must not be exposed
    await act(async () => {
      root.unmount();
    });
    mockAuthUser = {
      id: '3',
      name: 'Priya Nair',
      email: 'priya.nair@nexoratech.in',
      role: 'employee'
    };
    root = createRoot(container);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <AIAssistantProvider>
            <AIHub />
          </AIAssistantProvider>
        </MemoryRouter>
      );
    });
    await flush();

    expect(container.querySelector('[data-testid="toggle-automations-sheet-btn"]')).toBeNull();
  });
});
